"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

function run(script, ...args) {
  return spawnSync(process.execPath, [path.join(__dirname, "..", script), ...args], { encoding: "utf8" });
}

test("both entry points describe their input and require an input and new output", () => {
  for (const script of ["apply.cjs", "build.cjs"]) {
    const help = run(script, "--help");
    assert.equal(help.status, 0);
    assert(help.stdout.includes(script));
    assert.equal(run(script).status, 1);
  }
});

test("source and executable CLI failures leave inputs and existing outputs intact", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "falcon-activity-cli-"));
  const input = path.join(dir, "input");
  const output = path.join(dir, "output");
  t.after(() => {
    for (const file of [input, output]) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  });
  fs.writeFileSync(input, "unrecognized input");

  for (const script of ["apply.cjs", "build.cjs"]) {
    assert.match(run(script, input, input).stderr, /separate output/);
    assert.match(run(script, input, output, "--cache-dir", dir).stderr, /requires --bms-root/);
    assert.equal(run(script, input, output).status, 1);
    assert.equal(fs.existsSync(output), false);
    fs.writeFileSync(output, "previous result");
    assert.equal(run(script, input, output).status, 1);
    assert.equal(fs.readFileSync(output, "utf8"), "previous result");
    fs.unlinkSync(output);
  }
  assert.match(run("apply.cjs", input, output, "--bms-root", dir).stderr, /also requires --cache-dir/);
  assert.equal(fs.existsSync(output), false);
  assert.equal(fs.readFileSync(input, "utf8"), "unrecognized input");
});
