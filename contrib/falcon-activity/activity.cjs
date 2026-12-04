const fs = require("node:fs");
const path = require("node:path");

function file(name) { return fs.readFileSync(path.join(__dirname, name), "utf8"); }

function useReferencePaths() {
  const br = window.bmsBridge;
  if (!br?.isNative()) return;
  const read = br.loadCachedReferenceFile;
  const classFiles = new Set(["ct", "vcd", "ucd", "acd", "ssd", "wcd", "fcd", "swd"]);
  const campaignFiles = {ppt:"ppt.ini", campobj:"campobjdata.xml", radiomap:"radiomap.dat", strings:"strings.txt", stationsils:"stations+ils.dat"};
  const invoke = window.__TAURI__.core.invoke;
  br.loadCachedReferenceFile = async function(name, fileName) {
    if (br.getActiveTheater()) return read.call(this, name, fileName);
    const root = br.getBmsPath();
    if (!root) return read.call(this, name, fileName);
    const base = window.tvTheaters?.list()?.find(t => t.isBase);
    const data = root.replace(/[\\/]+$/, "") + "\\Data";
    let dir, configured;
    if (classFiles.has(name) && fileName === "Falcon4_" + name.toUpperCase() + ".xml") {
      dir = data + "\\TerrData\\Objects";
      configured = base?.objectPath;
    } else if (Object.hasOwn(campaignFiles, name) && fileName.toLowerCase() === campaignFiles[name]) {
      dir = data + "\\Campaign";
      configured = base?.campaignPath;
    } else if (name === "weatherini" && fileName.toLowerCase() === "weather.ini") {
      dir = data + "\\TerrData\\Korea\\Weather";
      configured = base?.terrainPath && base.terrainPath.replace(/[\\/]+$/, "") + "\\Weather";
    } else {
      return read.call(this, name, fileName);
    }
    const normalize = p => p.replaceAll("/", "\\").replace(/[\\/]+$/, "").toLowerCase();
    if (configured && normalize(configured) !== normalize(dir)) return read.call(this, name, fileName);
    const path = dir + "\\" + fileName;
    try {
      const metadata = await invoke("cache_read_meta", { name });
      // Preserve the resolver's choice on an existing/custom installation.
      if (metadata && normalize(metadata.source_path || "") !== normalize(path)) return read.call(this, name, fileName);
      const modified = await invoke("file_mtime", {path});
      if (modified == null) return read.call(this, name, fileName);
      if (metadata && metadata.source_mtime === modified) {
        const cached = await invoke("cache_read_bytes", {name}).catch(() => null);
        if (cached) return new Uint8Array(cached);
      }
      const bytes = new Uint8Array(await invoke("read_file_bytes", {path}));
      // These indexed files use the install's native cache and backup format.
      // Defer each large byte-array conversion so five parallel source reads
      // can return without converting every file in the same renderer turn.
      setTimeout(() => {
        if (br.getBmsPath() !== root || br.getActiveTheater()) return;
        invoke("cache_write", {name, data:Array.from(bytes), sourcePath:path, sourceMtime:modified, sourceSize:bytes.length}).catch(() => {});
      }, 0);
      return bytes;
    } catch {
      return read.call(this, name, fileName);
    }
  };
}

function instrumentBridge() {
  const bridge = window.bmsBridge;
  if (!bridge || !bridge.isNative()) return;
  const operations = {
    validateBmsPath: "Checking Falcon folder", listTheaters: "Finding Falcon theaters",
    listTheaterCampObj: "Reading theater indexes", pilotList: "Finding pilots",
    pilotRead: "Reading pilot file", pilotLogbookRead: "Reading logbook", readBmsFile: "Reading Falcon file",
    backupCache: "Backing up reference cache", clearCache: "Clearing reference cache",
    restoreBackup: "Restoring reference cache", deleteBackup: "Removing cache backup",
    pilotRestore: "Restoring pilot file", pilotBackup: "Backing up pilot file",
    kbBackup: "Backing up kneeboards", kbRestore: "Restoring kneeboards",
    campaignFilesState: "Checking mission files"
  };
  for (const [name, title] of Object.entries(operations)) {
    const original = bridge[name];
    bridge[name] = async function(...args) {
      const job = window.tvActivity.start(title);
      if (typeof args[0] === "string") job.detail(args[0]);
      if (Array.isArray(args[0])) job.detail(args[0].length + " files");
      try {
        const result = await original.apply(this, args);
        job.finish("Complete");
        return result;
      } catch (error) {
        // Some Falcon files are optional. The caller presents its own fallback.
        if (["pilotLogbookRead", "readBmsFile"].includes(name)) job.cancel();
        else job.fail(String(error && error.message || error));
        throw error;
      }
    };
  }
}

function kbContext() {
  const br = window.bmsBridge, theater = br.getActiveTheater();
  const destination = [br.getBmsPath(), theater && theater.id, theater && theater.objectDir];
  const template = curTpl();
  return JSON.stringify([destination, template.id, kbOf(template)]);
}

async function kbDialog(title, bodyHtml, okLabel, onOk) {
  if (kbWritePending || S.kbBusy) return;
  const file = sessionMissionFile(), flight = curFlight(), context = kbContext();
  const body = document.createElement("div");
  body.innerHTML = bodyHtml; // Built by the existing review that escapes its paths.
  const origin = document.activeElement;
  if (!await window.tvActivity.confirm(title, body, okLabel, origin)) return;
  const stillCurrent = () => file === sessionMissionFile() && flight === curFlight() && context === kbContext();
  if (!stillCurrent()) {
    notify("warn", "Kneeboard selection changed", {detail:"Review the current selection before writing."});
    return;
  }
  if (kbWritePending || S.kbBusy) return;
  kbWritePending = true;
  try { await onOk(stillCurrent); }
  finally { kbWritePending = false; }
}

module.exports = function activity(html) {
  function replace(before, after) {
    const start = html.indexOf(before);
    if (start < 0 || html.indexOf(before, start + 1) !== -1) throw new Error("Ambiguous activity patch anchor: " + before.slice(0, 100));
    html = html.slice(0, start) + after + html.slice(start + before.length);
  }
  function range(from, until, content) {
    const start = html.indexOf(from), end = html.indexOf(until, start + from.length);
    if (start < 0 || end < 0) throw new Error("Missing activity patch section: " + from);
    replace(html.slice(start, end), content);
  }
  range("  #tv-loader{", "  .theater-thumb{", file("activity.css") + "\n");
  range('<div id="tv-loader" hidden', '</script>', `<aside id="tv-activity" aria-label="Falcon activity" hidden>
  <button class="activity-toggle" type="button" aria-controls="tv-activity-list" aria-expanded="true"><span>Falcon activity</span></button>
  <div id="tv-activity-list"></div>
  <span class="activity-accessible" role="status" aria-live="polite"></span>
</aside>
<script>\n` + file("activity-ui.js") + "\n");
  const bridge = '<script src="bmsBridge.js"></script>';
  replace(bridge, bridge + "\n<script>(" + instrumentBridge.toString() + ")();\n(" + useReferencePaths.toString() + ")();</script>");
  // The picker itself needs neither the terrain grid nor the class tables.
  // Keep the onboarding form and its transition; defer only data-dependent work.
  range("    function markLoadStep(key){", "    function leaveLanding(){", "");
  replace("      leaveWhenReady(1100);", "      leaveLanding();");
  replace("        leaveWhenReady(600);", "        leaveLanding();");
  replace(`.catch((e) => { console.warn('theater restore:', e); }).then(() => { if(window.tvLoader) window.tvLoader.done(); });`,
    `.then(() => window.tvLoader.done(), e => { console.warn('theater restore:', e); window.tvLoader.done(String(e)); });`);

  // Replace native confirm()/alert() calls at the individual Falcon handlers
  // so each original check remains in the same asynchronous control flow.
  const choices = [
    ['"Clear the local cache? The reference files will be re-read from your Falcon folder on next load."', "Clear reference cache", "Clear cache", "clearCacheBtn"],
    ['`Restore the backup "${name}"? The current cache will be replaced.`', "Restore reference cache", "Restore", "btn"],
    ['`Delete the backup "${name}"?`', "Delete backup", "Delete", "btn"]
  ];
  const pilotDialog = html.match(/if\(!confirm\((`WRITE INTO YOUR BMS FOLDER[^`]+`)\)\) return;/);
  if (!pilotDialog) throw new Error("Missing pilot restore confirmation");
  choices.push([pilotDialog[1], "Restore pilot file", "Restore", "btn"]);
  for (const [prompt, title, label, button] of choices) {
    replace("if(!confirm(" + prompt + ")) return;",
      `if(!await window.tvActivity.confirm(${JSON.stringify(title)}, ${prompt}, ${JSON.stringify(label)}, ${button})) return;`);
  }
  const results = [
    ['alert("Backup restored. The files will be re-read from the restored cache on next load.");', 'notify("ok", "Backup restored", { detail: "Reference files will be read from this backup on next load." });'],
    ['alert("Error during restore: " + e);', 'notify("err", "Restore failed", { detail: String(e) });'],
    ['alert("Error during deletion: " + e);', 'notify("err", "Could not delete backup", { detail: String(e) });'],
    ['alert("Error during backup: " + e);', 'notify("err", "Backup failed", { detail: String(e) });'],
    ['alert("Restored. The replaced file was saved here:\\n" + r.backup_path);', 'notify("ok", "Pilot file restored", { detail: "Previous file saved to " + r.backup_path });'],
    ['alert("Restore impossible (no change): " + e);', 'notify("err", "Pilot restore failed", { detail: String(e) });']
  ];
  for (const [before, after] of results) replace(before, after);

  replace('backBtn.addEventListener("click", () => {\n    if(!confirm(liveActive()',
    'backBtn.addEventListener("click", async () => {\n    const source = sessionMissionFile(), currentLive = live.s;\n    if(!await window.tvActivity.confirm("Load another mission", liveActive()');
  replace('The loaded files and map notes will be erased.")) return;',
    'The loaded files and map notes will be erased.", "Load another", backBtn) || source !== sessionMissionFile() || currentLive !== live.s) return;');
  replace('if(!confirm("Start over?\\nThe DMPIs, annotations, lines / PPTs and flight changes of this mission will be erased (the saved session too).")) return;\n    const key = sessionState.key;',
    'const key = sessionState.key;\n    if(!await window.tvActivity.confirm("Start over", "The changes to this mission and its saved session will be erased.", "Start over", document.activeElement) || key !== sessionState.key) return;');

  const totalAnchor = 'const total = plan.reduce((a, s) => a + (s.left ? 1 : 0) + (s.right ? 1 : 0), 0); let done = 0;';
  replace(totalAnchor, totalAnchor + '\n      const activity = window.tvActivity.start("Installing kneeboards", total, "pages");');
  replace("const pid = s[side]; if(!pid) continue; let rgba;", `const pid = s[side]; if(!pid) continue; let rgba;
            const placement = s.file + " · " + side;
            activity.detail("Preparing " + placement);`);
  replace("await br.kbInstallSlot(s.n, side, rgba); done++;",
    'activity.detail("Writing " + placement);\n            await br.kbInstallSlot(s.n, side, rgba); done++; activity.step(placement);');
  replace('notify("ok", done + " page" + (done === 1 ? "" : "s") + " installed in Falcon",',
    'activity.finish(done + " of " + total + " pages installed");\n        notify("ok", done + " page" + (done === 1 ? "" : "s") + " installed in Falcon",');
  replace('}catch(e){ notify("err", "Install stopped after " + done + " of " + total',
    '}catch(e){ activity.fail(String(e && e.message || e)); notify("err", "Install stopped after " + done + " of " + total');

  replace("const out = { parts: [], details: [], undo: [] };\n    let pilotDone = false;",
    'const out = { parts: [], details: [], undo: [] };\n    const activity = window.tvActivity.start("Saving DTC", Number(!!b) + Number(!!missionOn), "files");\n    let pilotDone = false;');
  replace("if(b){\n        const st = pilotIniState;", 'if(b){\n        const st = pilotIniState;\n        activity.detail(st.fileName);');
  replace('out.parts.push(st.fileName + " downloaded"); }\n      }\n      if(missionOn){',
    'out.parts.push(st.fileName + " downloaded"); }\n        activity.step(st.fileName);\n      }\n      if(missionOn){\n        activity.detail(dtcMissionFileName());');
  replace('out.undo.push({ kind: "mission", stem: built.fileBase, bytes, backupName: r.backup_path ? String(r.backup_path).split(/[\\\\/]/).pop() : null });\n        }\n      }',
    'out.undo.push({ kind: "mission", stem: built.fileBase, bytes, backupName: r.backup_path ? String(r.backup_path).split(/[\\\\/]/).pop() : null });\n        }\n        activity.step(dtcMissionFileName());\n      }\n      activity.finish(out.parts.join(", "));');
  replace('dtcWr.stale = /modified since it was read/.test(msg);', 'activity.fail(msg);\n      dtcWr.stale = /modified since it was read/.test(msg);');
  const pilotReview = 'if(!await window.tvActivity.confirm("Restore pilot file"';
  replace(pilotReview, 'const reviewedBase = window.bmsBridge.getBmsPath();\n        ' + pilotReview);
  replace('const r = await window.bmsBridge.pilotRestore(cs, btn.dataset.name);',
    'if (sel.value !== cs || reviewedBase !== window.bmsBridge.getBmsPath()) { notify("warn", "Pilot selection changed", {detail:"Review the current pilot before restoring."}); return; }\n          const r = await window.bmsBridge.pilotRestore(cs, btn.dataset.name);');

  range('    function kbDialog(title, bodyHtml, okLabel, onOk){', '    function kbInstallDialog(){',
    '    let kbWritePending = false;\n' + kbContext.toString() + '\n' + kbDialog.toString() + '\n');
  replace('() => doInstall(plan)', 'stillCurrent => doInstall(plan, stillCurrent)');
  replace('async function doInstall(plan){', 'async function doInstall(plan, stillCurrent){');
  replace('const p = pageById(t, pid); if(!p) continue; rgba =', 'const p = pageById(t, pid); if(!p) throw new Error("A selected page is missing from the template."); rgba =');
  const writeAnchor = 'activity.detail("Writing " + placement);';
  replace(writeAnchor, 'if (!stillCurrent()) throw new Error("The flight, kneeboard selection or destination changed.");\n            ' + writeAnchor);
  return html;
};

module.exports.useReferencePaths = useReferencePaths;
