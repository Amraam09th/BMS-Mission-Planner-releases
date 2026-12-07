"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { objectiveLookupScript } = require("../references.cjs");

function frame(chunks) {
  return Buffer.concat(chunks.flatMap(bytes => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(bytes.length);
    return [size, bytes];
  }));
}

const stamp = p => Math.floor(fs.statSync(p).mtimeMs / 1000);

function fixture(t) {
  const temp = path.resolve(os.tmpdir());
  const prefix = "tv-reference-test-";
  const dir = fs.mkdtempSync(path.join(temp, prefix));
  t.after(() => {
    assert.equal(path.dirname(dir), temp);
    assert.ok(path.basename(dir).startsWith(prefix));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const bmsRoot = path.join(dir, "sim");
  const root = path.join(bmsRoot, "Data", "TerrData", "Objects", "ObjectiveRelatedData");
  const cacheDir = path.join(dir, "cache");
  fs.mkdirSync(cacheDir);
  // Nonconsecutive folder names and unrelated XML IDs catch guessed ordering.
  const names = ["OCD_00002", "OCD_00017"];
  const chunks = names.map((name, index) => {
    const folder = path.join(root, name);
    fs.mkdirSync(folder, { recursive: true });
    const bytes = Buffer.from('<record id="' + (44 - index) + '">synthetic-test-data</record>');
    fs.writeFileSync(path.join(folder, name + ".XML"), bytes);
    return bytes;
  });
  const bundle = frame(chunks);
  const meta = { source_path: root, source_mtime: stamp(root), source_size: 0 };
  fs.writeFileSync(path.join(cacheDir, "ocdbundle.meta.json"), JSON.stringify(meta));
  fs.writeFileSync(path.join(cacheDir, "ocdbundle.bin"), bundle);
  return { bmsRoot, cacheDir, root, names, chunks, bundle, meta };
}

function renderer(f, { warm = false, changedDirectory = false } = {}) {
  const calls = [], writes = [], progress = [];
  const bridge = {
    isNative: () => true,
    getBmsPath: () => f.bmsRoot,
    getActiveTheater: () => null,
    loadCachedOcdBundle: async () => "native discovery",
  };
  async function invoke(cmd, args) {
    calls.push(cmd);
    switch (cmd) {
      case "cache_read_meta": return warm ? f.meta : null;
      case "cache_read_bytes": return f.bundle;
      case "stat_theater_ocd_bundle":
        assert.equal(args.objectDir, path.dirname(f.root));
        return { path: f.root, mtime: f.meta.source_mtime };
      case "file_mtime":
        if (changedDirectory && args.path === path.join(f.root, f.names[0])) return -1;
        return stamp(args.path);
      case "read_file_bytes": return fs.readFileSync(args.path);
      case "cache_write": writes.push(Buffer.from(args.data)); return;
      default: throw Error("Unexpected command " + cmd);
    }
  }
  const window = {
    bmsBridge: bridge, __TAURI__: { core: { invoke } }, tvActivity: {
      start(title, total, unit) {
        const job = { total, unit, completed: 0 };
        progress.push(job);
        return { advance(n) { job.completed += n; }, detail() {}, finish() { job.finished = true; }, cancel() { job.cancelled = true; } };
      },
    },
  };
  const script = objectiveLookupScript(f);
  assert.ok(script);
  assert.doesNotMatch(script, /synthetic-test-data/);
  vm.runInNewContext(script.trim().slice("<script>".length, -"</script>".length), { window, setTimeout });
  return { read: () => bridge.loadCachedOcdBundle(), calls, writes, progress };
}

test("both local paths are opt-in and the native bundle must match in its original order", t => {
  const f = fixture(t);
  assert.equal(objectiveLookupScript(), "");
  assert.equal(objectiveLookupScript({ cacheDir: f.cacheDir }), "");
  assert.equal(objectiveLookupScript({ bmsRoot: f.bmsRoot }), "");
  assert.ok(objectiveLookupScript(f));
  fs.writeFileSync(path.join(f.cacheDir, "ocdbundle.bin"), frame([...f.chunks].reverse()));
  assert.equal(objectiveLookupScript(f), "");
});

test("a cold lookup reads current file contents and writes the native bundle format", async t => {
  const f = fixture(t);
  const host = renderer(f);
  const edited = Buffer.from("<record>edited after build</record>");
  fs.writeFileSync(path.join(f.root, f.names[1], f.names[1] + ".XML"), edited);
  const expected = frame([f.chunks[0], edited]);
  assert.deepEqual(Buffer.from(await host.read()), expected);
  assert.deepEqual(host.writes, [expected]);
  assert.deepEqual(host.progress, [{ total: 2, unit: "files", completed: 2, finished: true }]);
});

test("a warm lookup skips source enumeration and a changed folder falls back without writing", async t => {
  const f = fixture(t);
  const warm = renderer(f, { warm: true });
  assert.deepEqual(Buffer.from(await warm.read()), f.bundle);
  assert.deepEqual(warm.calls, ["cache_read_meta", "file_mtime", "cache_read_bytes"]);
  assert.deepEqual(warm.progress, []);
  const changed = renderer(f, { changedDirectory: true });
  assert.equal(await changed.read(), "native discovery");
  assert.deepEqual(changed.writes, []);
  assert.equal(changed.progress[0].cancelled, true);
});
