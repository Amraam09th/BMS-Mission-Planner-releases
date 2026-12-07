"use strict";

function installAircraftReads() {
  const bridge = window.bmsBridge;
  if (!bridge?.isNative()) return;
  const invoke = (cmd, args) => window.__TAURI__.core.invoke(cmd, args);
  const original = bridge.loadCachedReferenceFile;
  const normalize = p => String(p || "").replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase();
  const pending = new Map(), misses = new Map(), recent = new Map();
  let writes = Promise.resolve();
  let epoch = 0;
  window.addEventListener("bms-path-changed", () => {
    epoch++;
    pending.clear();
    misses.clear();
    recent.clear();
  });

  async function load(name, fileName, root, key, generation) {
    const path = root.replace(/[\\/]+$/, "") + "\\Data\\Sim\\Acdata\\" + fileName;
    const current = () => generation === epoch && normalize(root) === normalize(bridge.getBmsPath());
    function remember(source, modified, bytes) {
      recent.delete(key);
      recent.set(key, { source_path: source, source_mtime: modified, bytes });
      if (recent.size > 8) recent.delete(recent.keys().next().value);
      return bytes;
    }
    async function readSource(source, modified) {
      const bytes = new Uint8Array(await invoke("read_file_bytes", { path: source }));
      if (!current()) return null;
      // Write in request order, including across folder changes. Native writes
      // share a cache key across installations and can complete asynchronously.
      writes = writes.then(() => {
        if (current()) return invoke("cache_write", { name, data: Array.from(bytes), sourcePath: source, sourceMtime: modified, sourceSize: bytes.length });
      }).catch(() => {});
      return remember(source, modified, bytes);
    }
    // Like the stock bridge, consult the selected install's last known
    // non-add-on source. A previous installation's cache is unrelated.
    let metadata = recent.get(key);
    if (!metadata) {
      // The native writer updates bytes and metadata separately. After a
      // folder switch, wait until any previously issued write has settled.
      await writes;
      if (!current()) return null;
      metadata = await invoke("cache_read_meta", { name }).catch(() => null);
    }
    if (!current()) return null;
    const metaPath = normalize(metadata?.source_path);
    const validSource = metaPath.startsWith(normalize(root) + "\\") && !/add-on/i.test(metaPath);
    const source = validSource ? metadata.source_path : path;
    const modified = await invoke("file_mtime", { path: source }).catch(() => null);
    if (!current()) return null;
    if (modified != null) {
      if (validSource && metadata.source_mtime === modified) {
        if (metadata.bytes) return metadata.bytes;
        const cached = await invoke("cache_read_bytes", { name }).catch(() => null);
        if (!current()) return null;
        if (cached) return remember(source, modified, new Uint8Array(cached));
      }
      if (normalize(source) === normalize(path)) {
        try { return await readSource(source, modified); }
        catch (_) { /* The source may have moved since the stat. */ }
      }
    }
    // Preserve the native resolver's search policy for nonstandard layouts
    // and genuine misses. Check the captured root before publishing any data.
    if (!current()) return null;
    try {
      const found = await invoke("stat_bms_file", { basePath: root, fileName });
      if (!current() || !found?.path) return null;
      return await readSource(found.path, found.mtime || 0);
    } catch (error) {
      if (!current()) return null;
      throw error;
    }
  }

  bridge.loadCachedReferenceFile = function(name, fileName) {
    const type = typeof name === "string" && name.startsWith("acdata:") && name.slice(7);
    const root = bridge.getBmsPath();
    if (!root || !type || fileName !== type + ".txtpb" || /[<>:"/\\|?*\x00-\x1f]/.test(type)) {
      return original.call(this, name, fileName);
    }
    const key = JSON.stringify([normalize(root), name.toLowerCase()]);
    const miss = misses.get(key);
    if (miss && miss.until > Date.now()) return miss.error ? Promise.reject(miss.error) : Promise.resolve(null);
    misses.delete(key);
    if (!pending.has(key)) {
      const generation = epoch;
      function rememberMiss(error) {
        if (generation !== epoch) return;
        misses.set(key, { error, until: Date.now() + 10000 });
        if (misses.size > 32) misses.delete(misses.keys().next().value);
      }
      const result = load(name, fileName, root, key, generation).then(bytes => {
        if (bytes == null) rememberMiss(null);
        return bytes;
      }, error => { rememberMiss(error); throw error; })
        .finally(() => { if (pending.get(key) === result) pending.delete(key); });
      pending.set(key, result);
    }
    return pending.get(key);
  };
}

module.exports = function nativeReads(html) {
  function replace(before, after) {
    const index = html.indexOf(before);
    if (index < 0 || html.indexOf(before, index + before.length) !== -1) throw Error("Unexpected aircraft data source near " + before);
    html = html.slice(0, index) + after + html.slice(index + before.length);
  }
  const units = '<script src="units.js"></script>';
  replace(units, "<script>(" + installAircraftReads + ")();</script>\n" + units);
  replace("  const acFuelDataPending = {};", "  const acFuelDataPending = {};\n  let aircraftDataGeneration = 0;");
  const fuel = '    acFuelDataPending[acType] = window.bmsBridge.loadCachedReferenceFile("acdata:" + acType, acType + ".txtpb").then(bytes => {';
  replace(fuel, "    const generation = aircraftDataGeneration;\n" + fuel + "\n      if (generation !== aircraftDataGeneration) return;");
  const colors = '      if(!bytes){ e.status = "error"; e.error = acType + ".txtpb not found in Data\\\\Sim\\\\Acdata"; }';
  replace(colors, "      if (colorsAcCache[acType] !== e) return;\n" + colors);
  const payloadCache = "  const plMemo = new Map();";
  replace(payloadCache, payloadCache + `
  window.addEventListener("bms-path-changed", () => {
    aircraftDataGeneration++;
    for(const cache of [acFuelDataNative, acFuelDataPending, acCmCache, colorsAcCache, plFm]){
      for(const key of Object.keys(cache)) delete cache[key];
    }
    plMemo.clear();
  });`);
  return html;
};

module.exports.installAircraftReads = installAircraftReads;
