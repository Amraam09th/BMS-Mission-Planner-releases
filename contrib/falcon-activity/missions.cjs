'use strict';

// This function's body runs in the same scope as the shipped mission loader.
function missionReads() {
  const missionDecoded = new WeakMap();
  let missionEpoch = 0;
  let missionReadsPending = 0;
  let missionQueue = Promise.resolve();
  let missionOpening = null;

  const isCampaignFile = name => ['tac', 'cam'].includes(fileExt(name));
  const missionTurn = () => new Promise(resolve => setTimeout(resolve, 0));

  async function decodeMissionFile(name, bytes, epoch) {
    const saved = missionDecoded.get(bytes);
    if (saved && saved.classes === CLASSDB) return saved.value;
    const tacName = name.replace(/\.[^.]+$/, '');
    const classes = CLASSDB;
    let job;
    let value = null;
    try {
      const uni = getUniBuffer(bytes);
      if (uni) {
        job = window.tvActivity.start(name, uni.numUnits, 'records');
        job.detail('Reading campaign records');
        await missionTurn();
        const result = await walkUniRecords(uni.buf, uni.numUnits, job, epoch);
        if (epoch !== missionEpoch) {
          job.cancel('Another mission was selected');
          return null;
        }
        job.detail('Reading teams and scenario details');
        await missionTurn();
        if (epoch !== missionEpoch) {
          job.cancel('Another mission was selected');
          return null;
        }
        if (classes !== CLASSDB) {
          job.cancel('Falcon reference data changed');
          return decodeMissionFile(name, bytes, epoch);
        }
        value = { tacName, teams: getTeamRoster(bytes), objectiveData: readObjectiveData(bytes),
          scenario: getCmpScenarioName(bytes), ...result };
        if (result.complete && result.records.length + result.resyncs === uni.numUnits) job.finish(name);
        else job.fail('Read ' + result.records.length + ' of ' + uni.numUnits + ' campaign records');
      } else {
        window.tvActivity.start(name, null, 'records').fail('This file has no campaign unit list');
      }
    } catch (error) {
      (job || window.tvActivity.start(name, null, 'records')).fail(String(error.message || error));
      value = { tacName, records: [], resyncs: 0, complete: false, error: true };
    }
    missionDecoded.set(bytes, { classes, value });
    return value;
  }

  function queueMissionFiles(replace, read) {
    if (missionOpening) return Promise.resolve(false);
    const epoch = replace ? ++missionEpoch : missionEpoch;
    missionReadsPending++;
    continueBtn.disabled = true;
    const next = missionQueue.then(async () => {
      if (missionEpoch !== epoch) return false;
      try {
        return await read(epoch);
      } catch (error) {
        if (epoch === missionEpoch) {
          // Sidecars queued for a rejected replacement belong to that selection.
          if (replace) missionEpoch++;
          uploadStatus.textContent = 'Could not read mission files: ' + (error.message || error);
          uploadStatus.className = 'upload-status';
        }
        return false;
      }
    });
    missionQueue = next.finally(() => {
      missionReadsPending--;
      updateMissionOpenButton();
    });
    return missionQueue;
  }

  function updateMissionOpenButton() {
    const hasTac = uploadedFiles.some(file => isCampaignFile(file.name));
    continueBtn.disabled = missionReadsPending > 0 || !!missionOpening ||
      (hasTac ? !introSelectedTacKey : !uploadedFiles.some(file => file.ext === 'ini'));
  }

  async function readMissionSelection(files, replace, epoch, association) {
    const job = window.tvActivity.start('Reading mission files', files.length, 'files');
    const ready = [];
    const unread = [];
    try {
      for (const file of files) {
        if (missionEpoch !== epoch) break;
        job.detail(file.name);
        try {
          const bytes = new Uint8Array(await file.read());
          ready.push({ name: file.name, bytes });
          job.step(file.name);
        } catch (error) {
          if (isCampaignFile(file.name)) throw error;
          unread.push(file.name);
          console.warn('Reading mission file', file.name, error);
        }
      }
      if (missionEpoch !== epoch) { job.cancel('Another mission was selected'); return false; }
      if (unread.length) job.fail('Could not read ' + unread.join(', '));
      else job.finish();
    } catch (error) {
      job.fail(String(error.message || error));
      throw error;
    }
    const campaigns = ready.filter(file => isCampaignFile(file.name));
    if (campaigns.length) {
      // A returning user can now choose a file during startup. A theater's
      // class table is needed for decoding units; the file picker is not.
      try { await withTimeout(ensureFalconReferenceDataLoaded(), 30000, 'Falcon reference data'); }
      catch (error) { console.warn('Using available Falcon reference data', error); }
      if (missionEpoch !== epoch) return false;
    }
    for (const file of campaigns) {
      const decoded = await decodeMissionFile(file.name, file.bytes, epoch);
      if (missionEpoch !== epoch) return false;
      if (!decoded || decoded.error || (!decoded.records.length && (!decoded.complete || decoded.resyncs))) {
        throw new Error(file.name + ' has no readable campaign unit data.');
      }
    }
    if (replace) resetMissionState(true);
    if (association) {
      const state = assocEnsure();
      state.dir = association.dir;
      state.stem = association.stem;
      tvLastMissionDir = association.dir;
      for (const file of association.files) state.found[file.key] = { name: file.name, path: file.path, size: file.size };
    }
    for (const file of ready) ingestUploaded(file.name, file.bytes.length, file.bytes);
    renderFileList();
    return !unread.length;
  }

  function handleFiles(files) {
    if (!files.length) return Promise.resolve(true);
    const replace = files.some(file => isCampaignFile(file.name));
    return queueMissionFiles(replace, epoch =>
      readMissionSelection(files.map(file => ({ name: file.name, read: () => file.arrayBuffer() })), replace, epoch));
  }
}

async function openMissionNative() {
  if (missionOpening) return true;
  let path;
  try { path = await tvInvoke('pick_mission_file', { dir: tvLastMissionDir }); }
  catch (error) { console.warn('pick_mission_file', error); return false; }
  if (!path) return true;
  await queueMissionFiles(true, async epoch => {
    const name = path.split(/[\\/]/).pop();
    const lookup = window.tvActivity.start('Finding associated files', null, 'files');
    lookup.detail(name);
    let scan = null;
    try { scan = await tvInvoke('find_mission_companions', { path }); lookup.finish(); }
    catch (error) { lookup.fail(String(error.message || error)); }
    if (epoch !== missionEpoch) return false;
    const files = [{ name, read: () => readPathBytes(path) }];
    for (const file of scan?.files || []) files.push({ name: file.name, read: () => readPathBytes(file.path) });
    return readMissionSelection(files, true, epoch, scan);
  });
  return true;
}

function processTacFilesEarly() {
  missionPackages = uploadedFiles.filter(file => isCampaignFile(file.name) && file.bytes)
    .map(file => missionDecoded.get(file.bytes)?.value).filter(Boolean);
  objmAtoTargetsReady = false;
  atoFilterReset();
}

// The release transform and isolated loader tests use the same injected code.
const loaderFunction = missionReads.toString();
const missionFileLoaderSource = loaderFunction.slice(loaderFunction.indexOf('{') + 1, -1);

module.exports = function patchMissions(html) {
  function at(mark) {
    const i = html.indexOf(mark);
    if (i < 0 || html.indexOf(mark, i + mark.length) !== -1) throw Error('Mission patch anchor: ' + mark);
    return i;
  }
  function change(from, to) {
    const pos = at(from);
    html = html.slice(0, pos) + to + html.slice(pos + from.length);
  }
  function range(start, end, to) {
    const i = at(start), j = at(end);
    if (j <= i) throw Error('Unexpected mission patch range: ' + start);
    html = html.slice(0, i) + to + '\n\n' + html.slice(j);
  }
  range('  function handleFiles(fileArr){', '  // ---- "Associated files"', missionFileLoaderSource);
  range('  async function openMissionNative(){', '  function assocRowsHtml(){', openMissionNative.toString());
  range('  // Parses whatever .tac/.cam files are present', '  // Combined {index, name, count}', processTacFilesEarly.toString());
  change('  function resetMissionState(){', '  function resetMissionState(keepRead){\n    if (!keepRead) missionEpoch++;');
  change('    continueBtn.disabled = hasTac ? !introSelectedTacKey : !hasIni;', '    updateMissionOpenButton();');
  change('      handleFiles(v.files.map(', '      await handleFiles(v.files.map(');
  change('      if(!v || !v.files || !v.files.length) return;',
    '      if(!v || !v.files || !v.files.length || missionEpoch || missionReadsPending || uploadedFiles.length) return;');
  range('      handleFiles(objs);', '      live.join = info; live.msg = "";',
    "      if (!await handleFiles(objs)) throw new Error('The mission files could not be read.');");
  change('    const tg = ev.target.closest("[data-assoc-toggle]");',
    '    if (missionReadsPending || missionOpening) return;\n    const selectionEpoch = missionEpoch;\n    const tg = ev.target.closest("[data-assoc-toggle]");');
  change('try{ ingestUploaded(a.found[key].name, a.found[key].size, await readPathBytes(a.found[key].path)); }',
    'try{ const bytes = await readPathBytes(a.found[key].path); if (selectionEpoch !== missionEpoch || missionOpening) return; ingestUploaded(a.found[key].name, a.found[key].size, bytes); }');
  change('    const picked = await assocPickFile(exts);',
    '    const picked = await assocPickFile(exts);\n    if (selectionEpoch !== missionEpoch || missionOpening) return;');

  change('  function walkUniRecords(buf, numUnits){',
    '  async function walkUniRecords(buf, numUnits, job, epoch){\n    let reported = 0, lastYield = performance.now();');
  change('    for(let i = 0; i < numUnits; i++){\n      if(pos + 2 > buf.length) break;',
    "    for(let i = 0; i < numUnits; i++){\n      if (i > reported && performance.now() - lastYield >= 12) {\n        job.advance(i - reported, 'Reading campaign records'); reported = i;\n        await missionTurn();\n        if (epoch !== missionEpoch) return null;\n        lastYield = performance.now();\n      }\n      if(pos + 2 > buf.length) break;");
  change('    return { records, resyncs, complete: true };\n  }\n\n  // HSD line raw points',
    "    const walked = records.length + resyncs;\n    if (walked > reported) job.advance(walked - reported, 'Read campaign records');\n    return { records, resyncs, complete: walked === numUnits };\n  }\n\n  // HSD line raw points");
  change('if(nxt === null) return { records, resyncs, complete: false };',
    "if(nxt === null) { job.advance(i + 1 - reported, 'Reached unreadable campaign data'); return { records, resyncs, complete: false }; }");

  // Selection and opening are independent phases. Opening gets a pristine copy
  // of the cached parse because mission editing mutates some package fields.
  range('    missionPackages = []; objmAtoTargetsReady = false; atoFilterReset();\n    uploadedFiles.filter',
    '      // The .cmp sub-file (CampaignClassDataType',
    "    missionPackages = []; objmAtoTargetsReady = false; atoFilterReset();\n" +
    "    for (const tacFile of uploadedFiles.filter(f => isCampaignFile(f.name) && f.bytes)) {\n" +
    "      const decoded = await decodeMissionFile(tacFile.name, tacFile.bytes, epoch);\n" +
    "      if (epoch !== missionEpoch) return false;\n" +
    "      if (decoded) missionPackages.push(structuredClone(decoded));");
  change('    });\n    missionBullseyeDefault = missionBullseye ?', '    }\n    missionBullseyeDefault = missionBullseye ?');
  range('  let loadStepName = "";', '  const nextPaint =',
    '  // The mission job belongs to this opening, including after a retry.');
  change('  const nextPaint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));',
    '  const nextPaint = missionTurn;');
  range('  continueBtn.addEventListener("click", async () => {\n    const sk', '    sessionState.ready = false;\n    loadStep("Reading the saved session");',
    "  continueBtn.addEventListener('click', async () => {\n" +
    "    if (missionOpening || missionReadsPending) return;\n" +
    "    if (await openMissionWork()) liveAfterOpen();\n" +
    "  });\n" +
    "  function openMissionWork(){\n" +
    "    if (missionOpening) return missionOpening;\n" +
    "    const job = window.tvActivity.start('Opening mission', 5, 'stages');\n" +
    "    const epoch = missionEpoch;\n" +
    "    missionOpening = openMissionStages(job, epoch).then(opened => {\n" +
    "      if (opened) job.finish(); else job.cancel('Mission opening stopped');\n" +
    "      return opened;\n" +
    "    }).catch(error => { job.fail(String(error.message || error)); console.warn('Opening mission', error); return false; })\n" +
    "      .finally(() => { missionOpening = null; updateMissionOpenButton(); });\n" +
    "    updateMissionOpenButton();\n" +
    "    return missionOpening;\n" +
    "  }\n" +
    "  async function openMissionStages(job, epoch){\n" +
    "    let previous = '';\n" +
    "    function loadStep(label){ if (previous) job.step(previous); previous = label; job.detail(label); }\n" +
    "    loadStep('Reading the Falcon BMS data');\n" +
    "    await withTimeout(ensureFalconReferenceDataLoaded(), 30000, 'Falcon BMS data');\n" +
    "    if (epoch !== missionEpoch) return false;");
  change('    pilotUseMissionSeq++;\n    pilotUse.once = null;\n    flights = [];',
    '    if (epoch !== missionEpoch) return false;\n    pilotUseMissionSeq++;\n    pilotUse.once = null;\n    flights = [];');
  change('    sessionState.ready = true;\n    if(flights.length === 0 && !introSelectedTacKey) return;',
    '    if (epoch !== missionEpoch) return false;\n    sessionState.ready = true;\n    if(flights.length === 0 && !introSelectedTacKey) return false;');
  change('    goToPlanScreen();\n  }\n\n  function goToPlanScreen(){',
    "    if (epoch !== missionEpoch || (!screenUpload.classList.contains('active') && !screenPlan.classList.contains('active'))) return false;\n    goToPlanScreen();\n    job.step(previous);\n    return true;\n  }\n\n  function goToPlanScreen(){");
  return html;
};

module.exports.missionFileLoaderSource = missionFileLoaderSource;
