"use strict";

// This optional local-build optimization is available only if an on-disk
// enumeration reproduces the stock native cache byte for byte (including
// order). Learned filenames are independent of the XML's internal IDs.
function verifiedObjectiveDirectory({ bmsRoot, cacheDir }) {
  if (typeof bmsRoot !== "string" || !bmsRoot.trim() || typeof cacheDir !== "string" || !cacheDir.trim()) return null;
  const fs = require("node:fs");
  const path = require("node:path");
  const base = path.resolve(bmsRoot);
  const root = path.join(base, "Data", "TerrData", "Objects", "ObjectiveRelatedData");
  const cache = path.resolve(cacheDir);
  const stamp = p => Math.floor(fs.statSync(p).mtimeMs / 1000);
  const directories = [];
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(cache, "ocdbundle.meta.json"), "utf8"));
    if (path.relative(root, path.resolve(meta.source_path)) !== "" || stamp(root) !== meta.source_mtime) return null;
    const bundle = fs.readFileSync(path.join(cache, "ocdbundle.bin"));
    const entries = fs.readdirSync(root, { withFileTypes: true });
    const byName = (a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    let offset = 0;
    for (const entry of entries.sort(byName)) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !/^OCD_[0-9]+$/.test(entry.name)) return null;
      const folder = path.join(root, entry.name);
      const files = fs.readdirSync(folder, { withFileTypes: true });
      if (files.some(f => !f.isFile() || f.isSymbolicLink())) return null;
      const xmls = files.filter(f => /^OCD_.*\.xml$/i.test(f.name));
      if (xmls.length !== 1 || xmls[0].name !== entry.name + ".XML") return null;
      const xml = fs.readFileSync(path.join(folder, xmls[0].name));
      if (offset + 4 > bundle.length || bundle.readUInt32LE(offset) !== xml.length
          || !xml.equals(bundle.subarray(offset + 4, offset + 4 + xml.length))) return null;
      offset += 4 + xml.length;
      directories.push([entry.name, stamp(folder)]);
    }
    if (!directories.length || offset !== bundle.length || stamp(root) !== meta.source_mtime) return null;
    return { base, root, stamp: meta.source_mtime, directories };
  } catch (_) {
    return null; // Other machines and incomplete caches use native discovery.
  }
}

function installObjectiveFileLookup(manifest) {
  const bridge = window.bmsBridge;
  if (!bridge?.isNative()) return;
  const original = bridge.loadCachedOcdBundle;
  const normalize = p => String(p || "").replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase();
  const invoke = (cmd, args) => window.__TAURI__.core.invoke(cmd, args);
  bridge.loadCachedOcdBundle = async function() {
    const sameTheater = () => !bridge.getActiveTheater() && normalize(bridge.getBmsPath()) === normalize(manifest.base);
    if (!sameTheater()) return original.call(this);
    const name = "ocdbundle";
    try {
      const meta = await invoke("cache_read_meta", { name });
      if (meta && !/add-on/i.test(meta.source_path)
          && await invoke("file_mtime", {path: meta.source_path}) === meta.source_mtime) {
        const bytes = await invoke("cache_read_bytes", { name });
        if (bytes) return new Uint8Array(bytes);
      }
    } catch (_) { /* Cold or incomplete native cache. */ }
    let reading;
    try {
      const separator = manifest.root.includes("\\") ? "\\" : "/";
      const objectDir = manifest.root.slice(0, manifest.root.lastIndexOf(separator));
      const found = await invoke("stat_theater_ocd_bundle", { objectDir });
      if (normalize(found?.path) !== normalize(manifest.root) || found.mtime !== manifest.stamp) return original.call(this);
      const directories = manifest.directories;
      const filePath = d => manifest.root + separator + d;
      async function checkDirectory([d, mtime]) {
        if (await invoke("file_mtime", { path: filePath(d) }) !== mtime) throw Error("Objective directory changed");
      }
      async function batches(work, complete) {
        for (let i = 0; i < directories.length; i += 16) {
          const group = directories.slice(i, i + 16);
          const values = await Promise.all(group.map(work));
          if (complete) complete(group, values);
          // Give the native host and renderer opportunities to dispatch input.
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
      reading = window.tvActivity.start("Reading Falcon objective files", directories.length, "files");
      const chunks = [];
      let size = 0;
      await batches(async entry => {
        await checkDirectory(entry);
        const d = entry[0];
        const xml = await invoke("read_file_bytes", { path: filePath(d) + separator + d + ".XML" });
        return new Uint8Array(xml);
      }, (group, values) => {
        for (const xml of values) { chunks.push(xml); size += 4 + xml.byteLength; }
        reading.advance(group.length, group[group.length - 1][0] + ".XML");
      });
      reading.detail("Verifying the objective folders");
      await batches(checkDirectory);
      if (!sameTheater() || await invoke("file_mtime", {path: manifest.root}) !== manifest.stamp) throw Error("Objective directory changed");
      const bundle = new Uint8Array(size);
      const lengths = new DataView(bundle.buffer);
      let pos = 0;
      for (const xml of chunks) {
        lengths.setUint32(pos, xml.length, true);
        bundle.set(xml, pos + 4);
        pos += 4 + xml.length;
      }
      // Preserve the native cache format and its best-effort write behavior.
      invoke("cache_write", {name, data: Array.from(bundle), sourcePath: found.path, sourceMtime: found.mtime, sourceSize: 0}).catch(() => {});
      reading.finish("Objective files ready");
      return bundle;
    } catch (_) {
      reading?.cancel();
      return original.call(this);
    }
  };
}

function installSharedTheaterLookups() {
  const bridge = window.bmsBridge;
  if (!bridge?.isNative()) return;
  for (const name of ["listTheaters", "listTheaterCampObj"]) {
    const inFlight = new Map();
    const original = bridge[name];
    bridge[name] = function() {
      // A change in BMS path or a single theater override is a new scan.
      // Keep no completed result: Falcon and add-on folders can change on disk.
      const overrides = Object.entries(bridge.getTheaterRoots()).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      const key = JSON.stringify([bridge.getBmsPath(), overrides]);
      if (!inFlight.has(key)) {
        const result = original.call(this).finally(() => inFlight.delete(key));
        inFlight.set(key, result);
      }
      return inFlight.get(key);
    };
  }
}

function installTemplateFileLookup() {
  const bridge = window.bmsBridge;
  if (!bridge?.isNative()) return;
  const nativeInvoke = (command, args) => window.__TAURI__.core.invoke(command, args);
  const asDirectory = p => p.replace(/[\\/]+$/, "");
  const validate = bridge.validateBmsPath;
  bridge.validateBmsPath = async function(root) {
    if (typeof root === "string" && root.length) {
      try {
        // The native validator's success condition is finding Falcon4_WCD.xml.
        // A successful binary read proves this precise path names a readable
        // file. Reading a directory with that name fails and takes the fallback.
        const path = asDirectory(root) + "\\Data\\TerrData\\Objects\\Falcon4_WCD.xml";
        const bytes = await nativeInvoke("read_file_bytes", { path });
        if (bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes)) return true;
      } catch (_) {
        // Other supported layouts still get the original discovery operation.
      }
    }
    return validate.call(this, root);
  };
  const original = bridge.readBmsFile;
  bridge.readBmsFile = async function(fileName) {
    // The caller uses a basename from the campaign header and tries .cam
    // before .tac. Keep that precedence, including the native miss fallback.
    if (typeof fileName === "string" && /^[A-Za-z0-9_ -]{1,39}\.(?:tac|cam)$/i.test(fileName)
        && window.tvTheaterBoot && window.tvTheaters) {
      try {
        // The saved theater may still be restoring when this early startup
        // read begins. Wait before deciding whether the stock location applies.
        await window.tvTheaterBoot();
        const root = bridge.getBmsPath();
        const base = (window.tvTheaters.list() || []).find(t => t.isBase && t.usable);
        const normalize = p => asDirectory(p.replaceAll("/", "\\")).toLowerCase();
        if (root && !bridge.getActiveTheater() && base?.campaignPath
            && normalize(base.campaignPath) === normalize(root) + "\\data\\campaign") {
          const path = asDirectory(base.campaignPath) + "\\" + fileName;
          const mtime = await nativeInvoke("file_mtime", { path });
          if (mtime != null) {
            const bytes = new Uint8Array(await nativeInvoke("read_file_bytes", { path }));
            return { path, mtime, bytes };
          }
        }
      } catch (_) {
        // An incomplete or unusual installation uses the original resolver.
      }
    }
    return original.call(this, fileName);
  };
}

// These functions are placed in the scope of the shipped XML parsers.
function referenceYield() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

async function* referenceRecords(bytes, tag, job) {
  const text = decodeUtf8(bytes);
  const root = /^(\s*(?:<\?xml\s+[^?]*\?>\s*)?<([\w.-]+)>)/.exec(text);
  const closing = root && "</" + root[2] + ">";
  const end = closing ? text.lastIndexOf(closing) : -1;
  const closeRecord = "</" + tag + ">";
  let groups = [];
  let total = 0;
  let sliceStart = performance.now(), lastDetail = -Infinity;
  async function breathe(message) {
    if (performance.now() - lastDetail >= 120) {
      job?.detail(message);
      lastDetail = performance.now();
    }
    await referenceYield();
    sliceStart = performance.now();
  }

  // Standard BMS exports consist of independent records beneath one plain
  // root. Parse bounded groups using the application's own XML parser.
  // Preserve whole-document semantics for declarations, CDATA, namespaces,
  // malformed XML or nonstandard hierarchy. Never hand partial data back
  // before deciding whether the optimization applies to the entire file.
  let chunkable = root && end >= root[0].length && /^\s*$/.test(text.slice(end + closing.length))
    && !text.includes("<!", root[0].length) && !text.includes("<?", root[0].length);
  if (chunkable) {
    for (let start = root[0].length; start < end;) {
      let stop = end;
      if (end - start > 32 * 1024) {
        const boundary = text.indexOf(closeRecord, start + 32 * 1024);
        if (boundary >= 0 && boundary + closeRecord.length < end) stop = boundary + closeRecord.length;
      }
      const doc = parseFalconXml(root[0] + text.slice(start, stop) + closing);
      if (doc.getElementsByTagName("parsererror").length) {
        chunkable = false;
        break;
      }
      const group = doc.getElementsByTagName(tag);
      groups.push(group);
      total += group.length;
      start = stop;
      if (performance.now() - sliceStart >= 8) {
        await breathe(tag + " XML · " + Math.floor(100 * (start - root[0].length) / (end - root[0].length)) + "% parsed");
      }
    }
  }
  if (!chunkable) {
    await referenceYield();
    const group = parseFalconXml(text).getElementsByTagName(tag);
    groups = [group];
    total = group.length;
  }
  let read = 0;
  for (const group of groups) {
    const length = group.length;
    for (let index = 0; index < length; index++) {
      if (performance.now() - sliceStart >= 8) {
        await breathe(tag + " · " + read.toLocaleString() + " / " + total.toLocaleString() + " records");
      }
      yield group[index];
      read++;
    }
  }
}

function replaceOne(text, anchor, replacement) {
  const pos = text.indexOf(anchor);
  if (pos < 0 || text.indexOf(anchor, pos + anchor.length) >= 0) {
    throw new Error("Unexpected reference-loader source near " + anchor.slice(0, 80));
  }
  return text.slice(0, pos) + replacement + text.slice(pos + anchor.length);
}

function objectiveLookupScript(options = {}) {
  const manifest = verifiedObjectiveDirectory(options);
  if (!manifest) return "";
  // A build input is a filesystem path, even when it contains HTML syntax.
  const data = JSON.stringify(manifest).replaceAll("<", "\\u003c");
  return "\n<script>(" + installObjectiveFileLookup + ")(" + data + ");</script>";
}

module.exports = function patchReferences(html, options = {}) {
  // The direct lookup runs inside the activity wrapper; discovery coalesces
  // before the wrapper so two callers share one visible job as well as one I/O.
  const bridgeScript = '<script src="bmsBridge.js"></script>';
  html = replaceOne(html, bridgeScript, bridgeScript + "\n<script>(" + installTemplateFileLookup + ")();</script>" + objectiveLookupScript(options));
  const unitsScript = '<script src="units.js"></script>';
  html = replaceOne(html, unitsScript, "<script>(" + installSharedTheaterLookups + ")();</script>\n" + unitsScript);

  function patchFunction(name, edit) {
    const declaration = new RegExp("^  (?:async )?function " + name + "\\(", "gm");
    const matches = [...html.matchAll(declaration)];
    if (matches.length !== 1) throw new Error("Expected one declaration of " + name);
    const start = matches[0].index;
    const end = html.indexOf("\n  }\n", start);
    if (end < 0) throw new Error("Missing end of " + name);
    html = html.slice(0, start) + edit(html.slice(start, end + 4)) + html.slice(end + 4);
  }

  const helpers = [referenceYield, referenceRecords].map(fn => fn.toString()).join("\n\n");
  const insertAt = "  async function loadWcdFromNative(){";
  html = replaceOne(html, insertAt, helpers + "\n\n" + insertAt);
  const parserSpecs = [
    ["loadWcdFromNative", "", '"WCD"'],
    ["parseCtXmlToArray", "bytes", '"CT"'],
    ["parseNameArrayXml", "bytes, tagName", "tagName"],
    ["parseUcdXml", "bytes", '"UCD"'],
    ["parseVcdMainWeapon", "bytes", '"VCD"'],
    ["loadCampObjFromNative", "", '"CampObj"'],
    ["loadSwdFromNative", "", '"SWD"'],
  ];
  for (const [name, args, tag] of parserSpecs) {
    patchFunction(name, source => {
      source = replaceOne(source, (args ? "function " : "async function ") + name + "(" + args + "){",
        "async function " + name + "(" + (args ? args + ", " : "") + "job){");
      const indent = args ? "    " : "      ";
      source = replaceOne(source, indent + "const doc = parseFalconXml(decodeUtf8(bytes));\n", "");
      const recordList = indent + "const records = doc.getElementsByTagName(" + tag + ");\n";
      if (name === "loadWcdFromNative") source = replaceOne(source, "      if(!records.length) return;\n", "");
      const direct = ["loadSwdFromNative", "parseVcdMainWeapon"].includes(name);
      if (!direct) source = replaceOne(source, recordList, "");
      const from = direct ? "doc.getElementsByTagName(" + tag + ")" : "records";
      return replaceOne(source, "for(const rec of " + from + "){", "for await(const rec of referenceRecords(bytes, " + tag + ", job)){");
    });
  }
  patchFunction("loadClassDbFromNative", source => {
    source = replaceOne(source, "loadClassDbFromNative(){", "loadClassDbFromNative(job){");
    for (const [name, args] of [
      ["parseCtXmlToArray", "ctBytes"], ["parseNameArrayXml", 'vcdBytes, "VCD"'],
      ["parseUcdXml", "ucdBytes"], ["parseNameArrayXml", 'acdBytes, "ACD"'],
      ["parseNameArrayXml", 'ssdBytes, "SSD"'], ["parseVcdMainWeapon", "vcdBytes"],
    ]) {
      source = replaceOne(source, name + "(" + args + ")", "await " + name + "(" + args + ", job)");
    }
    return source;
  });
  patchFunction("loadOcdClassesFromNative", source => {
    source = replaceOne(source, "loadOcdClassesFromNative(){", "loadOcdClassesFromNative(job){");
    const loop = "      while(pos + 4 <= bytes.length){";
    return replaceOne(source, loop, `      let lastYield = performance.now(), lastDetail = -Infinity;
${loop}
        if(performance.now() - lastYield >= 8){
          if(performance.now() - lastDetail >= 120){
            job?.detail("Objective categories · " + (pos / 1024).toFixed(0) + " / " + (bytes.length / 1024).toFixed(0) + " KiB");
            lastDetail = performance.now();
          }
          await referenceYield();
          lastYield = performance.now();
        }`);
  });
  patchFunction("ensureFalconReferenceDataLoaded", source => {
    const table = source.match(/        const loaders = \[\n[\s\S]*?\n        \];/g);
    if (!table || table.length !== 1) throw new Error("Expected the list of Falcon reference loaders");
    source = replaceOne(source, table[0] + "\n", "");
    const start = "        if(window.tvTheaterBoot) await window.tvTheaterBoot();";
    source = replaceOne(source, start, table[0] + `
        const job = window.tvActivity.start("Loading Falcon reference data", loaders.length, "sources");
        let fallbacks = 0;
        try {
        job.detail("Reading the active theater");
` + start);
    source = replaceOne(source, "          await yieldToUi();", `          const label = DATA_SOURCES[id].label;
          job.detail(label + " · " + DATA_SOURCES[id].file);
          await yieldToUi();`);
    source = replaceOne(source, "try{ await fn(); }", "try{ await fn(job); }");
    source = replaceOne(source, '          dsSet(id, probe() !== before ? "native" : "fallback");', `          const native = probe() !== before;
          dsSet(id, native ? "native" : "fallback");
          if(!native) fallbacks++;
          job.step(label + (native ? "" : " · fallback")); `);
    source = replaceOne(source, "        applyActiveTheaterAirbases();", '        job.detail("Applying theater settings");\n        applyActiveTheaterAirbases();');
    const last = "        try{ statusRender(); }catch(e){}";
    return replaceOne(source, last, last + `
        job.finish(fallbacks ? "Ready · " + fallbacks + (fallbacks === 1 ? " source used its fallback" : " sources used fallbacks") : "Falcon reference data ready");
        } catch (err) {
          job.fail(String(err?.message || err));
          throw err;
        }`);
  });
  return html;
};

module.exports.objectiveLookupScript = objectiveLookupScript;
