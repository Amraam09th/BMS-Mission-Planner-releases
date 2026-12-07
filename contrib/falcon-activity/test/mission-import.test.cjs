'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { missionFileLoaderSource } = require('../missions.cjs');

function file(name, arrayBuffer = async () => new Uint8Array([1]).buffer) {
  return { name, arrayBuffer };
}

function loader({
  // The loader stages the decoder's result before committing the selection.
  // Supply its outcomes independently of particular BMS versions or user saves.
  units = () => ({ numUnits: 1, buf: new Uint8Array(1) }),
  walk = async () => ({ complete: true, records: [{ index: 0 }], resyncs: 0 }),
} = {}) {
  const previous = { name: 'working.cam', ext: 'cam' };
  const uploadedFiles = [previous];
  const changes = { resets: 0, renders: 0 };
  const uploadStatus = {};
  const fileExt = name => name.split('.').at(-1).toLowerCase();
  const activity = { start: () => ({ detail() {}, step() {}, finish() {}, fail() {}, cancel() {} }) };
  const runtime = vm.createContext({
    console, setTimeout, CLASSDB: {}, uploadedFiles, uploadStatus, introSelectedTacKey: 'old-flight',
    window: { tvActivity: activity }, fileExt, continueBtn: { disabled: false },
    getUniBuffer: units, walkUniRecords: walk, getTeamRoster: () => [], readObjectiveData: () => ({}),
    getCmpScenarioName: () => null, withTimeout: promise => promise, ensureFalconReferenceDataLoaded: async () => {},
    resetMissionState() { changes.resets++; uploadedFiles.length = 0; },
    renderFileList() { changes.renders++; },
    ingestUploaded(name, size, bytes) { uploadedFiles.push({ name, size, ext: fileExt(name), bytes }); },
  });
  const open = vm.runInContext(missionFileLoaderSource + '\nhandleFiles;', runtime);
  return { open, uploadedFiles, uploadStatus, previous, changes, button: runtime.continueBtn };
}

for (const [description, parser] of [
  ['malformed container', { units() { throw new RangeError('Unexpected end of file'); } }],
  ['missing unit list', { units: () => null }],
  ['no recoverable records', { walk: async () => ({ complete: false, records: [], resyncs: 1 }) }],
  ['only skipped records', { walk: async () => ({ complete: true, records: [], resyncs: 1 }) }],
]) {
  test(description + ' keeps the previous mission and its selection', async () => {
    const state = loader(parser);
    assert.equal(await state.open([file('sidecar.iff'), file('bad.cam')]), false);
    assert.deepEqual(state.uploadedFiles, [state.previous]);
    assert.deepEqual(state.changes, { resets: 0, renders: 0 });
    assert.equal(state.button.disabled, false);
    assert.match(state.uploadStatus.textContent, /bad\.cam/);
  });
}

test('a recoverable partial decode remains available with its companion files', async () => {
  const state = loader({
    units: () => ({ numUnits: 3, buf: new Uint8Array(3) }),
    walk: async () => ({ complete: false, records: [{ index: 0 }], resyncs: 1 }),
  });
  assert.equal(await state.open([file('partial.cam'), file('partial.iff')]), true);
  assert.deepEqual(state.uploadedFiles.map(f => f.name), ['partial.cam', 'partial.iff']);
  assert.deepEqual(state.changes, { resets: 1, renders: 1 });
});

test('a valid empty unit list remains distinguishable from corruption', async () => {
  const state = loader({
    units: () => ({ numUnits: 0, buf: new Uint8Array(0) }),
    walk: async () => ({ complete: true, records: [], resyncs: 0 }),
  });
  assert.equal(await state.open([file('empty.tac')]), true);
  assert.deepEqual(state.uploadedFiles.map(f => f.name), ['empty.tac']);
});

test('a sidecar queued for a rejected replacement cannot attach to the old mission', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const state = loader({ units: () => null });
  const mission = state.open([file('unreadable.cam', () => pending)]);
  const sidecar = state.open([file('unreadable.iff')]);
  release(new ArrayBuffer(0));
  assert.deepEqual(await Promise.all([mission, sidecar]), [false, false]);
  assert.deepEqual(state.uploadedFiles, [state.previous]);
  assert.deepEqual(state.changes, { resets: 0, renders: 0 });
});

test('a newer primary file supersedes an in-flight decode and accepts its later sidecar', async () => {
  let started, resume;
  const decoding = new Promise(resolve => { started = resolve; });
  const paused = new Promise(resolve => { resume = resolve; });
  const state = loader({
    units: bytes => ({ numUnits: 1, buf: bytes }),
    async walk(bytes) {
      if (bytes[0] === 1) { started(); await paused; }
      return { complete: true, records: [{ index: 0 }], resyncs: 0 };
    },
  });
  const first = state.open([file('first.cam')]);
  await decoding;
  const second = state.open([file('second.tac', async () => new Uint8Array([2]).buffer)]);
  const sidecar = state.open([file('second.iff')]);
  resume();
  assert.deepEqual(await Promise.all([first, second, sidecar]), [false, true, true]);
  assert.deepEqual(state.uploadedFiles.map(f => f.name), ['second.tac', 'second.iff']);
  assert.deepEqual(state.changes, { resets: 1, renders: 2 });
});
