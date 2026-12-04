'use strict';

// Installed inside the planner alongside the existing pilot and mission state.
function reviewHelpers() {
  let reviewSerial = 0;
  let reviewWriting = false;
  let dtcReviewCurrent;
  let pendingLiveReview;
  function reviewDestination() {
    const bridge = window.bmsBridge;
    const theater = bridge?.getActiveTheater?.();
    return JSON.stringify([bridge?.getBmsPath?.(), theater?.id, theater?.campaignDir]);
  }
  function reviewContext() {
    const folder = reviewDestination(), mission = sessionMissionFile(), flight = activeFlightId;
    const pilot = pilotIniState, callsign = window.bmsBridge?.getPilotCallsign?.();
    const files = uploadedFiles.slice(), liveSession = live.s;
    return () => folder === reviewDestination() && mission === sessionMissionFile() && flight === activeFlightId &&
      pilot === pilotIniState && callsign === window.bmsBridge?.getPilotCallsign?.() && live.s === liveSession &&
      files.length === uploadedFiles.length && files.every((file, index) => uploadedFiles[index] === file);
  }
  function ensureReviewCurrent(current) {
    if (!current()) throw Error('The flight, pilot or Falcon folder changed. Open the file review again.');
  }
  function deferLiveReview(current) {
    pendingLiveReview?.disconnect();
    pendingLiveReview = new MutationObserver(() => {
      if (current() && (reviewWriting || document.querySelector('.tv-file-review'))) return;
      pendingLiveReview.disconnect();
      pendingLiveReview = undefined;
      if (current()) liveInstallOffer();
    });
    pendingLiveReview.observe(document.body, { childList: true });
  }
  function showFileReview(panel, title, current, close) {
    const other = document.querySelector('.tv-file-review');
    if (other && other !== panel) other.remove();
    reviewSerial++;
    panel.classList.add('tv-file-review');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', title);
    panel.setAttribute('aria-modal', 'false');
    function guard(event) {
      if (reviewWriting || !panel.isConnected || !current()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!reviewWriting && panel.isConnected) {
          close();
          notify('warn', 'File review closed', { detail: 'The flight, pilot or Falcon folder changed.' });
        }
      }
    }
    panel.addEventListener('click', guard, true);
    panel.addEventListener('change', guard, true);
    panel.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (!reviewWriting) close();
    }, true);
    const first = panel.querySelector('h3');
    if (first) { first.tabIndex = -1; first.focus({ preventScroll: true }); }
  }
}

module.exports = function patchFileReviews(html) {
  function replace(before, after) {
    const index = html.indexOf(before);
    if (index < 0 || html.indexOf(before, index + before.length) !== -1) throw Error('File review patch anchor: ' + before.slice(0, 120));
    html = html.slice(0, index) + after + html.slice(index + before.length);
  }
  const body = reviewHelpers.toString();
  replace('  function pilotUseCloseDialog(){', body.slice(body.indexOf('{') + 1, -1) + '\n  function pilotUseCloseDialog(){');
  const selector = ':is(#pilot-use-modal,#dtc-write-modal,#live-install-modal).tv-file-review';
  replace('  .pilot-use-modal{', [
    selector + '{position:fixed;inset:auto auto 14px 14px;display:block;width:min(510px,calc(100vw - 28px));background:none;z-index:10001;}',
    selector + ' .pu-box{box-sizing:border-box;width:100%!important;max-height:min(72vh,680px);overflow:auto;border-radius:9px;}',
    '@media (max-width:700px){' + selector + '{inset:60px auto auto 8px;width:calc(100vw - 16px);}' + selector + ' .pu-box{max-height:45vh;}}',
    '  .pilot-use-modal{',
  ].join('\n'));
  for (const [close, id, key] of [
    ['pilotUseCloseDialog','pilot-use-modal','pilotUseDialogKey'],
    ['dtcWriteCloseDialog','dtc-write-modal','dtcWriteDialogKey'],
    ['liveInstallClose','live-install-modal','liveInstallKey'],
  ]) {
    replace('if(m) m.remove(); document.removeEventListener("keydown", ' + key + ', true); }\n  function ' + key +
      '(e){ if(e.key === "Escape"){ e.stopPropagation(); ' + close + '(); } }', 'if(m) m.remove(); }');
  }
  replace('  function pilotUseOpenDialog(partial){', '  function pilotUseOpenDialog(partial){\n    if (reviewWriting) return;\n    const current = reviewContext();');
  replace('    document.addEventListener("keydown", pilotUseDialogKey, true);',
    "    showFileReview(m, 'Pilot file import', current, pilotUseCloseDialog);");
  replace('  function dtcWriteOpenDialog(keep){', [
    '  function dtcWriteOpenDialog(keep){',
    '    if (reviewWriting) return;',
    '    if (keep === true && dtcReviewCurrent && !dtcReviewCurrent()) { dtcWriteCloseDialog(); return; }',
    '    if (keep !== true || !dtcReviewCurrent) dtcReviewCurrent = reviewContext();',
  ].join('\n'));
  replace('    document.addEventListener("keydown", dtcWriteDialogKey, true);',
    "    showFileReview(m, 'Save DTC', dtcReviewCurrent, dtcWriteCloseDialog);");
  replace('  function dtcWriteWirePilot(m){',
    '  function dtcWriteWirePilot(m){\n    const current = dtcReviewCurrent, edits = JSON.stringify(dtcWriteSel().plan.edits);');
  replace('      dtcWr.busy = true; dtcWr.error = null; dtcWr.stale = false; dtcWriteOpenDialog(true);', [
    '      if (!m.isConnected || reviewWriting || !current()) return;',
    "      if (JSON.stringify(dtcWriteSel().plan.edits) !== edits) { dtcWr.error = 'The edits changed. Review the updated list before writing.'; dtcWriteOpenDialog(true); return; }",
    '      dtcWr.busy = true; dtcWr.error = null; dtcWr.stale = false; dtcWriteOpenDialog(true); reviewWriting = true;',
  ].join('\n'));
  replace('const out = await dtcWriteExecute(); dtcWr.busy = false; dtcWriteCloseDialog();', 'const out = await dtcWriteExecute(current); dtcWr.busy = false; dtcWriteCloseDialog();');
  replace('catch(e){ dtcWr.busy = false; dtcWr.error = String(e && e.message || e); dtcWriteOpenDialog(true); }',
    'catch(e){ reviewWriting = false; dtcWr.busy = false; dtcWr.error = String(e && e.message || e); dtcWriteOpenDialog(true); }\n      finally { reviewWriting = false; }');

  replace('  async function dtcWriteExecute(){', [
    '  async function dtcWriteExecute(current){',
    '    ensureReviewCurrent(current);',
    '    const destination = reviewDestination(), editedValues = JSON.stringify(pilotDtc.values);',
  ].join('\n'));
  replace('          const r = await window.bmsBridge.pilotWrite(st.callsign, bytes2, null);',
    '          ensureReviewCurrent(current);\n          const r = await window.bmsBridge.pilotWrite(st.callsign, bytes2, null);');
  replace('          pilotAfterWrite(bytes2, r.mtime_ms);',
    '          if (current() && editedValues === JSON.stringify(pilotDtc.values)) pilotAfterWrite(bytes2, r.mtime_ms);');
  replace('if(!dtcMissionNative()){ const msg = await exportMissionIni();',
    'ensureReviewCurrent(current);\n        if(!dtcMissionNative()){ const msg = await exportMissionIni(current);');
  replace('          const r = await window.bmsBridge.missionIniWrite(built.fileBase, bytes);',
    '          ensureReviewCurrent(current);\n          const r = await window.bmsBridge.missionIniWrite(built.fileBase, bytes);');
  replace('  async function exportMissionIni(){', '  async function exportMissionIni(current){');
  replace('    const built = await missionIniBuild();\n    const teName = built.teName, fileBase = built.fileBase;',
    '    const built = await missionIniBuild();\n    if (typeof current === "function") ensureReviewCurrent(current);\n    const teName = built.teName, fileBase = built.fileBase;');
  replace('    return out;\n  }\n  async function dtcWriteUndo(undo){',
    '    out.destination = destination;\n    return out;\n  }\n  async function dtcWriteUndo(undo, destination){');
  replace('    for(const u of undo.slice().reverse()){\n      try{',
    "    const verify = () => { if (destination !== reviewDestination()) throw Error('Select the original Falcon folder and theater before undoing this write.'); };\n    for(const u of undo.slice().reverse()){\n      try{\n        verify();");
  replace('          await window.bmsBridge.pilotRestore(u.callsign, u.backupName);',
    '          verify();\n          await window.bmsBridge.pilotRestore(u.callsign, u.backupName);');
  replace('fn: () => dtcWriteUndo(out.undo)', 'fn: () => dtcWriteUndo(out.undo, out.destination)');

  replace('    const br = window.bmsBridge, files = liveInstallFiles();', [
    '    const current = reviewContext(), serial = reviewSerial;',
    '    if (reviewWriting || document.querySelector(".tv-file-review")) { deferLiveReview(current); return; }',
    '    const br = window.bmsBridge, files = liveInstallFiles();',
  ].join('\n'));
  replace('    const rows = files.map(f => { const x = states.find',
    '    if (!current() || document.getElementById("live-install-modal")) return;\n    if (serial !== reviewSerial || reviewWriting) { if (document.querySelector(".tv-file-review")) deferLiveReview(current); else liveInstallOffer(); return; }\n    const rows = files.map(f => { const x = states.find');
  replace('        ui.busy = true; ui.errs = []; draw1();', '        if (reviewWriting || !current() || !m.isConnected) return;\n        reviewWriting = ui.busy = true; ui.errs = []; draw1();');
  replace('        try { res = await br.campaignFilesInstall(chosen.map(r => r.f)); }', [
    '        try {',
    '          const targets = chosen.map(r => r.f);',
    '          const checked = await br.campaignFilesState(targets);',
    '          ensureReviewCurrent(current);',
    "          if (chosen.some(r => checked.find(x => x.name === r.f.name)?.state !== r.st)) throw Error('The destination files changed. Reopen the file review.');",
    '          res = [];',
    '          const job = window.tvActivity.start("Installing session files", targets.length, "files");',
    '          try {',
    '            for (const file of targets) {',
    '              ensureReviewCurrent(current);',
    '              job.detail(file.name);',
    '              const [result] = await br.campaignFilesInstall([file]);',
    '              res.push(result || { name: file.name, error: "No result returned" });',
    '              if (result && !result.error) job.step(file.name);',
    '            }',
    '            const errors = res.filter(r => r.error);',
    '            if (errors.length) job.fail(errors.map(r => r.name + " · " + r.error).join(", ")); else job.finish();',
    '          } catch (error) { job.fail(String(error.message || error)); throw error; }',
    '        }',
  ].join('\n'));
  replace('catch(e){ res = null; ui.errs = [{ name: "Install", error: String((e && e.message) || e) }]; }',
    'catch(e){ ui.errs = [{ name: "Install", error: String((e && e.message) || e) }]; }');
  replace('        ui.busy = false;\n        if(res){', '        reviewWriting = ui.busy = false;\n        if(res){');
  replace('      p2.querySelector("#li-dtc").addEventListener("click", async () => {', [
    '      const edits = JSON.stringify(dtcWriteSel().plan.edits);',
    '      p2.querySelector("#li-dtc").addEventListener("click", async () => {',
    '        if (reviewWriting || !current() || !m.isConnected) return;',
    "        if (JSON.stringify(dtcWriteSel().plan.edits) !== edits) { dtcWr.error = 'The edits changed. Review the updated list before writing.'; draw2(); return; }",
    '        reviewWriting = true;',
  ].join('\n'));
  replace('const out = await dtcWriteExecute(); dtcWr.busy = false; liveInstallClose();', 'const out = await dtcWriteExecute(current); dtcWr.busy = false; liveInstallClose();');
  replace('catch(e){ dtcWr.busy = false; dtcWr.error = String(e && e.message || e); draw2(); }',
    'catch(e){ dtcWr.busy = false; dtcWr.error = String(e && e.message || e); draw2(); }\n        finally { reviewWriting = false; }');
  replace('    document.addEventListener("keydown", liveInstallKey, true);\n    draw1(); draw2(); head();',
    "    draw1(); draw2(); head();\n    showFileReview(m, 'Install mission files', current, liveInstallClose);");
  return html;
};
