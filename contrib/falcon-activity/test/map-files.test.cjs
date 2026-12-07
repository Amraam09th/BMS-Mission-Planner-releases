"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { installMapFileReads, readMapClass } = require("../map-files.cjs");

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function host(invoke) {
  const window = new EventTarget(), calls = [];
  const base = "/simulation", objects = base + "/Data/TerrData/Objects";
  let active = null, now = 0;
  const bridge = {
    isNative: () => true, getBmsPath: () => base,
    getActiveTheater: () => active, setActiveTheater: theater => { active = theater; },
  };
  Object.assign(window, {
    bmsBridge: bridge, tvTheaters: { list: () => [{ isBase: true, objectPath: objects }] },
    __TAURI__: { core: { invoke: async (cmd, args) => { calls.push({ cmd, args }); return invoke(cmd, args, objects); } } },
  });
  vm.runInNewContext("(" + installMapFileReads + ")()", { window, Event, setTimeout, Date: { now: () => now } });
  return { window, bridge, calls, advance: ms => { now += ms; } };
}

test("concurrent map reads share canonical directory discovery and limit native I/O", async () => {
  let active = 0, peak = 0;
  const h = host(async (cmd, args, objects) => {
    if (cmd === "stat_theater_ocd_bundle") {
      assert.equal(args.objectDir, objects);
      return { path: objects + "/ObjectiveRelatedData" };
    }
    assert.equal(cmd, "read_file_bytes");
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 1));
    active--;
    return Uint8Array.of(19);
  });
  const first = h.bridge.readObjectiveFile(12, "FED");
  assert.equal(first, h.bridge.readObjectiveFile(12, "FED"));
  const reads = [first, ...Array.from({ length: 11 }, (_, i) => h.bridge.readModelParent(i))];
  for (const bytes of await Promise.all(reads)) assert.deepEqual([...bytes], [19]);
  assert.equal(h.calls.filter(x => x.cmd === "stat_theater_ocd_bundle").length, 1);
  assert.equal(h.calls.filter(x => x.cmd === "read_file_bytes").length, reads.length);
  assert.equal(peak, 4);
  assert.ok(h.calls.some(x => x.args.path?.endsWith("/OCD_00012/FED_00012.XML")));
  assert.ok(h.calls.some(x => x.args.path?.endsWith("/Models/1/Parent.dat")));
});

test("unavailable stock dirs share a fallback and retry after the cooldown or a path change", async () => {
  const h = host(async cmd => {
    if (cmd === "stat_theater_ocd_bundle" || cmd === "stat_ocd_bundle") throw Error("unavailable");
    assert.fail(cmd);
  });
  const miss = () => h.bridge.readObjectiveFile(17, "OCD");
  assert.deepEqual(await Promise.all([miss(), h.bridge.readModelParent(1)]), [null, null]);
  assert.equal(await miss(), null);
  assert.deepEqual(h.calls.map(x => x.cmd), ["stat_theater_ocd_bundle", "stat_ocd_bundle"]);
  h.advance(11000);
  assert.equal(await miss(), null);
  h.window.dispatchEvent(new Event("bms-path-changed"));
  assert.equal(await miss(), null);
  assert.equal(h.calls.filter(x => x.cmd === "stat_ocd_bundle").length, 3);
  h.bridge.setActiveTheater({ id: "alternate", objectDir: "/alternate/Objects" });
  assert.equal(await miss(), null);
  assert.equal(h.calls.at(-1).cmd, "stat_theater_ocd_bundle");
  assert.equal(h.calls.at(-1).args.objectDir, "/alternate/Objects");
});

test("changing theater cancels queued and stale work and resolves files from the new theater", async () => {
  const started = deferred(), release = deferred();
  let oldReads = 0;
  const h = host(async (cmd, args) => {
    if (cmd === "stat_theater_ocd_bundle") return { path: args.objectDir + "/ObjectiveRelatedData" };
    assert.equal(cmd, "read_file_bytes");
    if (!args.path.startsWith("/alternate/")) {
      if (++oldReads === 4) started.resolve();
      await release.promise;
      return Uint8Array.of(1);
    }
    return Uint8Array.of(2);
  });
  const old = Promise.all(Array.from({ length: 12 }, (_, i) => h.bridge.readModelParent(i)));
  await started.promise;
  h.bridge.setActiveTheater({ id: "alternate", objectDir: "/alternate/Objects" });
  const next = h.bridge.readObjectiveFile(2, "PDX");
  release.resolve();
  assert.deepEqual(await old, Array(12).fill(null));
  assert.equal(oldReads, 4);
  assert.deepEqual([...(await next)], [2]);
});

test("late map or runway class reads cannot populate a different theater's cache", async () => {
  const finish = deferred();
  const env = { objdEpoch: 1, objdClassDone: new Map(), objdLoadClass: async (i, epoch) => {
    if (i === 4) await finish.promise;
    return { i, epoch };
  } };
  const read = vm.runInNewContext("(" + readMapClass + ")", env);
  assert.deepEqual(await read(3, 1), { i: 3, epoch: 1 });
  assert.deepEqual(env.objdClassDone.get(3), { i: 3, epoch: 1 });
  const stale = read(4, 1);
  env.objdEpoch++;
  finish.resolve();
  await stale;
  assert.equal(env.objdClassDone.has(4), false);
});
