"use strict";

// Install in the existing desktop WebView, after the shipped bmsBridge.
// The map already caches decoded geometry. Only share outstanding byte reads.
function installMapFileReads() {
  const bridge = window.bmsBridge;
  if (!bridge?.isNative()) return;
  const invoke = (command, args) => window.__TAURI__.core.invoke(command, args);
  const normalize = p => String(p || "").replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase();
  const queue = [];
  let active = 0, current;

  function invalidate() {
    current = undefined;
    for (const task of queue.splice(0)) task.resolve(null);
    window.dispatchEvent(new Event("tv-map-files-changed"));
  }
  function context() {
    const root = bridge.getBmsPath();
    const theater = bridge.getActiveTheater();
    const objectDir = theater ? theater.objectDir : window.tvTheaters?.list()?.find(t => t.isBase)?.objectPath;
    const key = JSON.stringify([normalize(root), theater?.id, normalize(objectDir)]);
    if (current && current.key !== key) invalidate();
    if (!current) current = { key, root, objectDir, addOn: !!theater, pending: new Map() };
    return current;
  }
  const selectTheater = bridge.setActiveTheater;
  bridge.setActiveTheater = function(theater) {
    const result = selectTheater.call(this, theater);
    if (current) context();
    return result;
  };
  window.addEventListener("bms-path-changed", invalidate);

  async function locate(state) {
    if (!state.root) return null;
    const standard = state.root.replace(/[\\/]+$/, "") + "\\Data\\TerrData\\Objects";
    let result;
    if (state.addOn) {
      if (!state.objectDir) return null;
      result = await invoke("stat_theater_ocd_bundle", { objectDir: state.objectDir });
    } else {
      // The scoped native lookup checks the configured Objects folder. The
      // original resolver also supports older/nonstandard base layouts.
      if (!state.objectDir || normalize(standard) === normalize(state.objectDir)) {
        const objectDir = state.objectDir || standard;
        result = await invoke("stat_theater_ocd_bundle", { objectDir }).catch(() => null);
        if (normalize(result?.path) !== normalize(objectDir) + "\\objectiverelateddata") result = null;
      }
      if (!result && state === current) result = await invoke("stat_ocd_bundle", { basePath: state.root });
    }
    if (!result?.path) return null;
    const ocd = result.path.replace(/[\\/]+$/, "");
    const slash = Math.max(ocd.lastIndexOf("/"), ocd.lastIndexOf("\\"));
    const sep = ocd[slash];
    if (!sep) return null;
    return { ocd, models: ocd.slice(0, slash) + sep + "Models", sep };
  }
  function directories(state) {
    if (state.retryAfter > Date.now()) return Promise.resolve(null);
    if (!state.lookup) {
      state.lookup = locate(state).catch(() => null).then(result => {
        if (!result) {
          state.lookup = undefined;
          state.retryAfter = Date.now() + 10000;
        }
        return result;
      });
    }
    return state.lookup;
  }
  function pump() {
    while (active < 4 && queue.length) {
      const task = queue.shift();
      if (task.state !== current) { task.resolve(null); continue; }
      active++;
      invoke("read_file_bytes", { path: task.path })
        .then(bytes => task.resolve(current === task.state ? new Uint8Array(bytes) : null), () => task.resolve(null))
        .finally(() => {
          active--;
          if (queue.length) setTimeout(pump, 0);
        });
    }
  }
  function read(group, parts) {
    const state = context();
    const key = group + "/" + parts.join("/");
    if (!state.pending.has(key)) {
      const result = directories(state).then(dirs => {
        if (!dirs || state !== current) return null;
        const path = [dirs[group], ...parts].join(dirs.sep);
        return new Promise(resolve => { queue.push({ state, path, resolve }); pump(); });
      }).finally(() => state.pending.delete(key));
      state.pending.set(key, result);
    }
    return state.pending.get(key);
  }
  bridge.readObjectiveFile = function(index, kind) {
    if (!/^\d+$/.test(String(index)) || !/^[A-Za-z][A-Za-z0-9_]*$/.test(kind)) return Promise.resolve(null);
    const number = String(index).padStart(5, "0");
    return read("ocd", ["OCD_" + number, kind + "_" + number + ".XML"]);
  };
  bridge.readModelParent = function(modelId) {
    if (!/^\d+$/.test(String(modelId))) return Promise.resolve(null);
    return read("models", [String(modelId), "Parent.dat"]);
  };
}

// Shared by the viewport queue and the independent runway file reader.
async function readMapClass(index, epoch) {
  const value = await objdLoadClass(index, epoch).catch(() => null);
  if (epoch === objdEpoch) objdClassDone.set(index, value);
  return value;
}

module.exports = function patchMapFiles(html) {
  function replace(before, after) {
    const at = html.indexOf(before);
    if (at < 0 || html.indexOf(before, at + before.length) !== -1) throw Error("Unexpected map source near " + before.slice(0, 90));
    html = html.slice(0, at) + after + html.slice(at + before.length);
  }
  const units = '<script src="units.js"></script>';
  replace(units, "<script>(" + installMapFileReads + ")();</script>\n" + units);
  replace('  async function objdEnsureRefs(ctIdxs){', '  let objdEpoch = 0;\n  async function objdEnsureRefs(ctIdxs){\n    const epoch = objdEpoch;');
  replace('          if(!ct || !fcd) throw new Error("CT/FCD unavailable");', '          if(epoch !== objdEpoch) return;\n          if(!ct || !fcd) throw new Error("CT/FCD unavailable");');
  replace("}).catch(e => { objdRefTextP = null; throw e; });", "}).catch(e => { if(epoch === objdEpoch) objdRefTextP = null; throw e; });");
  replace("    const { ct, fcd } = objdRefText;", "    if(epoch !== objdEpoch) return;\n    const { ct, fcd } = objdRefText;");
  replace("  async function objdLoadClass(ocdIndex){", "  async function objdLoadClass(ocdIndex, epoch = objdEpoch){");
  replace("    if(!fedBytes) return null;", "    if(!fedBytes || epoch !== objdEpoch) return null;");
  const ensure = "    await objdEnsureRefs([...new Set(raw.map(f => f.ctIdx))]);";
  replace(ensure, ensure + "\n    if(epoch !== objdEpoch) return null;");
  const models = "    const dimsList = await Promise.all(gfxIds.map(g => objdModelDims(g)));";
  replace(models, models + "\n    if(epoch !== objdEpoch) return null;");
  const ocdRead = '      const ob = await window.bmsBridge.readObjectiveFile(ocdIndex, "OCD");';
  replace(ocdRead, "      if(epoch !== objdEpoch) return null;\n" + ocdRead);
  replace('window.addEventListener("bms-path-changed", () => { objdClassDone.clear();',
    'window.addEventListener("tv-map-files-changed", () => { objdEpoch++; objdQueue.length = 0; objdPending.clear(); objdCardNeed.clear(); objdCardWait = false; objdLoadTotal = 0; objdClassDone.clear();');
  replace("  function objdPump(){", readMapClass.toString() + "\n  function objdPump(){");
  replace("      objdLoadClass(ocd).then(c => { objdClassDone.set(ocd, c); }, () => { objdClassDone.set(ocd, null); }).then(() => {",
    "      const epoch = objdEpoch;\n      readMapClass(ocd, epoch).then(() => {");
  replace("        objdPending.delete(ocd); objdLoads--; objdLoaderUpdate();", "        if(epoch === objdEpoch) objdPending.delete(ocd); objdLoads--; objdLoaderUpdate();");
  replace("  const plRwy = {};", '  const plRwy = {};\n  window.addEventListener("tv-map-files-changed", () => { for(const key of Object.keys(plRwy)) delete plRwy[key]; });');
  const directRead = "cls = await objdLoadClass(o.ocdIndex).catch(() => null); objdClassDone.set(o.ocdIndex, cls);";
  replace(directRead, "const epoch = objdEpoch; cls = await readMapClass(o.ocdIndex, epoch); if(epoch !== objdEpoch) return;");

  return html;
};

module.exports.installMapFileReads = installMapFileReads;
module.exports.readMapClass = readMapClass;
