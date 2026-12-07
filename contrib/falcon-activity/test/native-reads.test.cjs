"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { installAircraftReads } = require("../native-reads.cjs");
const { useReferencePaths } = require("../activity.cjs");

const name = "acdata:Trainer A", fileName = "Trainer A.txtpb";
const makePath = root => root + "\\Data\\Sim\\Acdata\\" + fileName;

function host({ command, fallback }) {
  const window = new EventTarget();
  const calls = [], fallbacks = [];
  let root = "/sim", now = 500;
  const bridge = {
    isNative: () => true,
    getBmsPath: () => root,
    loadCachedReferenceFile: async (...args) => { fallbacks.push(args); return fallback?.(...args); },
  };
  Object.assign(window, { bmsBridge: bridge, __TAURI__: { core: {
    invoke: async (cmd, args) => { calls.push([cmd, args]); return command(cmd, args); },
  } } });
  vm.runInNewContext("(" + installAircraftReads + ")()", { window, Date: { now: () => now } });
  return {
    calls, fallbacks, bridge,
    read: () => bridge.loadCachedReferenceFile(name, fileName),
    advance: ms => { now += ms; },
    switchRoot: path => { root = path; window.dispatchEvent(new Event("bms-path-changed")); },
  };
}

test("four views share one cold aircraft read; subsequent reads recheck source freshness", async () => {
  let modified = 10;
  const h = host({ command(cmd, args) {
    switch (cmd) {
      case "cache_read_meta": throw Error("cold cache");
      case "file_mtime": assert.equal(args.path, makePath("/sim")); return modified;
      case "read_file_bytes": return Uint8Array.of(modified);
      case "cache_write": assert.equal(args.sourceMtime, modified); return;
      default: assert.fail(cmd);
    }
  } });
  const first = h.read();
  for (let i = 0; i < 3; i++) assert.equal(h.read(), first);
  assert.deepEqual([...(await first)], [10]);
  assert.deepEqual([...(await h.read())], [10]);
  modified++;
  assert.deepEqual([...(await h.read())], [11]);
  assert.deepEqual(h.fallbacks, []);
  assert.deepEqual(h.calls.map(c => c[0]), [
    "cache_read_meta", "file_mtime", "read_file_bytes", "cache_write", "file_mtime",
    "file_mtime", "read_file_bytes", "cache_write",
  ]);
});

test("uses a warm cache and keeps a previous custom source with the original native resolver", async () => {
  let custom = false;
  const alternate = "/sim/custom/layout/Trainer A.txtpb";
  const h = host({ command(cmd, args) {
    if (cmd === "cache_read_meta") return { source_path: custom ? alternate : makePath("/sim").replaceAll("\\", "/"), source_mtime: 1 };
    if (cmd === "file_mtime") return custom ? 2 : 1;
    if (cmd === "cache_read_bytes") return Uint8Array.of(2);
    if (cmd === "stat_bms_file") { assert.equal(args.basePath, "/sim"); return { path: alternate, mtime: 2 }; }
    if (cmd === "read_file_bytes") { assert.equal(args.path, alternate); return Uint8Array.of(3); }
    if (cmd === "cache_write") return;
    assert.fail(cmd);
  } });
  assert.deepEqual([...(await h.read())], [2]);
  custom = true;
  h.switchRoot("/sim");
  assert.deepEqual([...(await h.read())], [3]);
  assert.deepEqual(h.fallbacks, []);
  assert.equal(h.calls.filter(x => x[0] === "stat_bms_file").length, 1);
});

test("a genuine miss shares the fallback, retries after a cooldown, and preserves errors", async () => {
  const error = Error("aircraft unavailable");
  const h = host({ command(cmd) { if (cmd === "stat_bms_file") throw error; return null; } });
  const first = h.read();
  assert.equal(h.read(), first);
  await assert.rejects(first, err => err === error);
  await assert.rejects(h.read(), err => err === error);
  assert.equal(h.calls.filter(x => x[0] === "stat_bms_file").length, 1);
  h.advance(10001);
  await assert.rejects(h.read(), err => err === error);
  h.switchRoot("/alternate");
  await assert.rejects(h.read(), err => err === error);
  assert.equal(h.calls.filter(x => x[0] === "stat_bms_file").length, 3);
});

test("late reads for a previous install cannot overwrite the new cache", async () => {
  let release;
  const started = Promise.withResolvers();
  const h = host({ command(cmd, args) {
    if (cmd === "cache_read_meta") return null;
    if (cmd === "file_mtime") return 7;
    if (cmd === "read_file_bytes") {
      if (args.path === makePath("/sim")) {
        started.resolve();
        return new Promise(done => { release = done; });
      }
      return Uint8Array.of(8);
    }
    if (cmd === "cache_write") return;
    assert.fail(cmd);
  } });
  const old = h.read();
  await started.promise;
  h.switchRoot("/alternate");
  assert.deepEqual([...(await h.read())], [8]);
  release(Uint8Array.of(7));
  assert.equal(await old, null);
  assert.deepEqual(h.calls.filter(x => x[0] === "cache_write").map(c => c[1].sourcePath), [makePath("/alternate")]);
});

test("foreign and unidentified metadata cannot authorize cached aircraft bytes", async () => {
  for (const source_path of [undefined, "/sim-other/Data/Sim/Acdata/Trainer A.txtpb"]) {
    const h = host({ command(cmd) {
      if (cmd === "cache_read_meta") return { source_path, source_mtime: 3 };
      if (cmd === "file_mtime") return 3;
      if (cmd === "read_file_bytes") return Uint8Array.of(4);
      if (cmd === "cache_write") return;
      assert.fail(cmd);
    } });
    assert.deepEqual([...(await h.read())], [4]);
    assert.ok(!h.calls.some(x => x[0] === "cache_read_bytes"));
  }
});

test("late custom discovery cannot read or populate a previous install's cache", async () => {
  const started = Promise.withResolvers(), response = Promise.withResolvers();
  const h = host({ command(cmd) {
    if (cmd === "cache_read_meta" || cmd === "file_mtime") return null;
    if (cmd === "stat_bms_file") { started.resolve(); return response.promise; }
    assert.fail(cmd);
  } });
  const old = h.read();
  await started.promise;
  h.switchRoot("/alternate");
  response.resolve({ path: "/sim/custom/Trainer A.txtpb", mtime: 4 });
  assert.equal(await old, null);
  assert.deepEqual(h.calls.map(c => c[0]), ["cache_read_meta", "file_mtime", "stat_bms_file"]);
});

test("returning to an earlier root waits for an in-flight native cache write", async () => {
  let meta = null, diskBytes;
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const h = host({ async command(cmd, args) {
    if (cmd === "cache_read_meta") return meta;
    if (cmd === "file_mtime") return 10;
    if (cmd === "read_file_bytes") return Uint8Array.of(args.path === makePath("/sim") ? 1 : 2);
    if (cmd === "cache_read_bytes") return diskBytes;
    if (cmd === "cache_write") {
      diskBytes = Uint8Array.from(args.data);
      if (args.sourcePath === makePath("/alternate")) {
        started.resolve();
        await release.promise; // native metadata still describes the first root
      }
      meta = { source_path: args.sourcePath, source_mtime: args.sourceMtime };
      return;
    }
    assert.fail(cmd);
  } });
  assert.deepEqual([...(await h.read())], [1]);
  h.switchRoot("/alternate");
  assert.deepEqual([...(await h.read())], [2]);
  await started.promise;
  h.switchRoot("/sim");
  const metadataReads = () => h.calls.filter(c => c[0] === "cache_read_meta").length;
  const before = metadataReads(), returning = h.read();
  await new Promise(done => setImmediate(done));
  assert.equal(metadataReads(), before);
  release.resolve();
  assert.deepEqual([...(await returning)], [1]);
});

test("a changed reference file uses its direct source with mixed Windows path separators", async () => {
  const seen = [];
  const window = {
    bmsBridge: { isNative: () => true, getActiveTheater: () => null, getBmsPath: () => "X:/example",
      loadCachedReferenceFile() { assert.fail("full installation search"); } },
    __TAURI__: { core: { invoke: async (cmd, args) => {
      seen.push(cmd);
      if (cmd === "cache_read_meta") return { source_path: "X:\\example\\Data\\TerrData\\Objects\\Falcon4_CT.xml", source_mtime: 1 };
      if (cmd === "file_mtime") return 2;
      if (cmd === "read_file_bytes") return Uint8Array.of(5);
      if (cmd === "cache_write") { assert.equal(args.sourceMtime, 2); return; }
      assert.fail(cmd);
    } } },
  };
  vm.runInNewContext("(" + useReferencePaths + ")()", { window, setTimeout: fn => fn() });
  assert.deepEqual([...(await window.bmsBridge.loadCachedReferenceFile("ct", "Falcon4_CT.xml"))], [5]);
  assert.deepEqual(seen, ["cache_read_meta", "file_mtime", "read_file_bytes", "cache_write"]);
});
