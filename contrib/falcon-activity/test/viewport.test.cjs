'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { chartObjectiveClasses, reconcileObjectiveQueue } = require('../viewport.cjs');

function candidates(objects, x, width, limit = 40) {
  const bounds = { getWest: () => x - width, getEast: () => x + width, getSouth: () => -width, getNorth: () => width };
  return chartObjectiveClasses(objects, { lng: x, lat: 0 }, bounds, 100, 1, limit);
}
function object(id, x, y = 0) {
  return { ocdIndex: id, east: 100 * x, north: 100 * y };
}

test('repeated chart zoom events keep the same bounded cohort as work completes', () => {
  const objects = Array.from({ length: 100 }, (_, i) => object(i, i));
  const done = new Map(), pending = new Set(), queue = [], requested = [];
  for (let event = 0; event < 150; event++) {
    const view = candidates(objects, 25, 40);
    assert.ok(view.length <= 40);
    reconcileObjectiveQueue(view, [], done, pending, queue);
    if (queue.length) {
      const next = queue.shift();
      requested.push(next);
      pending.delete(next);
      done.set(next, {});
    }
  }
  assert.deepEqual(requested, candidates(objects, 25, 40));
  assert.equal(new Set(requested).size, 40);
  assert.equal(queue.length, 0);
});

test('viewport margin and nearest-instance cap apply before class deduplication', () => {
  const objects = [object(1, 10), object(1, 10.2), object(2, 10.5), object(3, 12), object(4, 12.01), object(5, 10, 9)];
  const all = candidates(objects, 10, 1);
  assert.deepEqual(all, [1, 1, 2, 3]);
  const pending = new Set(), queue = [];
  assert.equal(reconcileObjectiveQueue(candidates(objects, 10, 1, 2), [], new Map(), pending, queue), 1);
  assert.deepEqual(queue, [1]);
});

test('moving to a different viewport drops stale waits while preserving active and datacard reads', () => {
  const objects = [object(1, 0), object(2, 1), object(3, 2), object(4, 50), object(5, 51)];
  const completed = new Map(), pending = new Set(), queue = [];
  const update = (view, cards = []) => reconcileObjectiveQueue(view, cards, completed, pending, queue);
  assert.equal(update(candidates(objects, 0, 1)), 3);
  assert.equal(queue.shift(), 1); // Already in the native reader.
  assert.equal(update(candidates(objects, 50, 1), [3, 8]), 2); // Withdraw 2, add 4, 5, 8.
  assert.deepEqual(queue, [3, 8, 4, 5]);
  assert.equal(pending.has(1), true);
  assert.equal(pending.has(2), false);
  assert.equal(update(candidates(objects, 50, 1), [3, 8]), 0);
  assert.equal(update([], [3, 8]), -2); // Zooming out withdraws chart demand only.
  assert.deepEqual(queue, [3, 8]);
  assert.deepEqual([...pending].sort(), [1, 3, 8]);
});

test('completed or in-flight classes shared by the satellite and datacards never get a second read', () => {
  const done = new Map([[10, {}], [11, null]]);
  const pending = new Set([12, 13]), queue = [13];
  assert.equal(reconcileObjectiveQueue([10, 11, 12, 15, 15], [12, 13, 14], done, pending, queue), 2);
  assert.deepEqual(queue, [13, 14, 15]);
});

test('a foreground card arriving during prefetch is promoted without restarting an in-flight class', () => {
  const pending = new Set([1, 2, 3, 4]), queue = [2, 3, 4];
  assert.equal(reconcileObjectiveQueue(queue, [1, 4, 5], new Map(), pending, queue), 1);
  assert.deepEqual(queue, [4, 5, 2, 3]);
});
