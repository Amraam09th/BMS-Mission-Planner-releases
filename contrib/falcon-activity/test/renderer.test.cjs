"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { datacardContexts, renderDtcOnRedraw, briefingRenderQueue } = require("../renderer.cjs");

test("page, thumbnail and inspector share tables only during a single datacard paint", () => {
  let count = 0;
  const scope = datacardContexts(flight => ({ flight, revision: ++count }));
  const flight = {}, other = {};
  const first = scope.run(() => {
    const page = scope.get(flight);
    assert.strictEqual(scope.get(flight), page);
    assert.notStrictEqual(scope.get(other), page);
    return page;
  });
  assert.equal(count, 2);
  assert.notStrictEqual(scope.run(() => scope.get(flight)), first);
  assert.notStrictEqual(scope.get(flight), scope.get(flight));
});

test("errors and nested paints release their contexts", () => {
  const scope = datacardContexts(() => ({}));
  const flight = {};
  scope.run(() => {
    const outer = scope.get(flight);
    assert.throws(() => scope.run(() => {
      assert.notStrictEqual(scope.get(flight), outer);
      throw Error("failed");
    }));
    assert.strictEqual(scope.get(flight), outer);
  });
  assert.notStrictEqual(scope.get(flight), scope.get(flight));
});

test("hidden DTC updates its model while visible and separately hosted editors redraw", () => {
  const render = vm.runInNewContext("(" + renderDtcOnRedraw + ")", fixture());
  function fixture(options = {}) {
    return {
      document: { getElementById: () => ({ classList: { contains: () => !!options.active } }) },
      ewsLibUi: options, ewsSqWork: options.work,
      renderDtcAll() { rendered++; }, preparePilotDtc() { prepared++; }
    };
  }
  let rendered = 0, prepared = 0;
  render();
  for (const options of [{ active: true }, { manage: true }, { from: "library" }, { global: true }, { work: {} }]) {
    vm.runInNewContext("(" + renderDtcOnRedraw + ")()", fixture(options));
  }
  assert.equal(prepared, 1);
  assert.equal(rendered, 5);
});

function briefingFixture() {
  const rows = [1, 2, 3], output = [], steps = [];
  const flight = {};
  const state = { flight };
  const queue = briefingRenderQueue({
    items: () => rows, prime: row => output.push(row), current: f => f === state.flight,
    redraw: () => output.push("render"), start: () => ({
      step() {}, cancel: () => output.push("cancelled"), finish: () => output.push("done"),
      fail: error => assert.fail(error)
    }),
    yieldTask: () => new Promise(resolve => steps.push(resolve))
  });
  async function next() { steps.shift()(); await Promise.resolve(); }
  return { queue, output, state, flight, next };
}

test("screen briefing yields between existing rows, reuses pending work and leaves exports synchronous", async () => {
  const { queue, output, flight, next } = briefingFixture();
  assert.equal(queue.wait(flight), false);
  assert.equal(queue.draw(() => queue.wait(flight)), true);
  assert.equal(queue.draw(() => queue.wait(flight)), true);
  assert.deepEqual(output, []);
  await next();
  assert.deepEqual(output, [1]);
  assert.equal(queue.wait(flight), false);
  await next();
  await next();
  assert.deepEqual(output, [1, 2, 3, "render", "done"]);
  assert.equal(queue.draw(() => queue.wait(flight)), false);
});

test("leaving the selected briefing cancels its remaining rows and its final redraw", async () => {
  const { queue, output, state, flight, next } = briefingFixture();
  queue.draw(() => queue.wait(flight));
  await next();
  state.flight = null;
  await next();
  assert.deepEqual(output, [1, "cancelled"]);
});
