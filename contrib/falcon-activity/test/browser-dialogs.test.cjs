'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const { tvReviewInput, tvOneUiAction } = require('../browser-dialogs.cjs');

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { resolve, promise };
}

function fixture() {
  let current, context = 1, screen = {}, origin = { isConnected: true };
  const messages = [];
  const document = {
    querySelector() { return screen; },
    createElement() {
      return {
        appendChild(child) { this.child = child; }, focus() { this.focused = true; }, select() { this.selected = true; },
        addEventListener(type, callback) { this[type] = callback; },
        closest() { return { querySelector: () => ({ click: () => current.resolve(true) }) }; }
      };
    }
  };
  const sandbox = {
    document, reviewContext() { const captured = context; return () => captured === context; },
    notify(...parts) { messages.push(parts); },
    window: { tvActivity: { confirm(title, message, label, origin) {
      current?.resolve(false);
      current = Object.assign(deferred(), { title, message, label, origin });
      return current.promise;
    } } }
  };
  const api = vm.runInNewContext('const tvPendingUiActions = new Map(); (' +
    ' {review:' + tvReviewInput.toString() + ', one:' + tvOneUiAction.toString() + '})', sandbox);
  return {
    ...api, origin, messages, get pending() { return current; },
    changeContext() { context++; }, changeScreen() { screen = {}; }
  };
}

test('text reviews preserve defaults, empty strings and cancellation', async () => {
  const f = fixture(), rename = f.review('Rename', 'Save', () => 1, f.origin);
  const first = rename('Name', 'Old name');
  const input = f.pending.message.child;
  assert.equal(input.value, 'Old name');
  assert.ok(input.focused && input.selected);
  input.value = '';
  input.keydown({ key: 'Enter', isComposing: true });
  input.keydown({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  assert.equal(await first, '');
  const second = rename('Name', 'Old name');
  f.pending.resolve(false);
  assert.equal(await second, null);
});

test('replaced decisions, disconnected controls, screen/context switches and in-place edits cannot proceed', async () => {
  const f = fixture(), model = { rev: 1 };
  const remove = f.review('Remove', 'Remove', () => model, f.origin);
  const old = remove('Remove?'), newer = remove('Remove?');
  f.pending.resolve(true);
  assert.equal(await old, false);
  assert.equal(await newer, true);
  for (const change of [() => model.rev++, () => f.changeScreen(), () => f.changeContext(), () => f.origin.isConnected = false]) {
    const decision = remove('Remove?');
    change();
    f.pending.resolve(true);
    assert.equal(await decision, false);
  }
});

test('revalidates the saved record after approval even while its control remains connected', async () => {
  const f = fixture();
  const selected = () => ['example', 4], remote = deferred();
  const decision = f.review('Delete', 'Delete', selected, f.origin, () => remote.promise)('Delete?');
  f.pending.resolve(true);
  await Promise.resolve();
  remote.resolve(['example', 5]);
  assert.equal(await decision, false);
  assert.equal(f.messages.at(-1)[1], 'Selection changed');
  const same = f.review('Delete', 'Delete', selected, f.origin, async () => selected())('Delete?');
  f.pending.resolve(true);
  assert.equal(await same, true);
});

test('context is checked again after a pending verification and a failed read keeps the record', async () => {
  const f = fixture(), remote = deferred(), started = deferred();
  const decision = f.review('Remove', 'Remove', () => 1, f.origin, () => {
    started.resolve(); return remote.promise;
  })('Remove?');
  f.pending.resolve(true);
  await started.promise;
  f.changeContext();
  remote.resolve(1);
  assert.equal(await decision, false);
  const failed = f.review('Remove', 'Remove', () => 1, f.origin, async () => { throw Error('offline'); })('Remove?');
  f.pending.resolve(true);
  assert.equal(await failed, false);
  assert.equal(f.messages.at(-1)[1], 'Could not verify selection');
});

test('double clicks share a lock across rebuilt controls and failures release the lock', async () => {
  const f = fixture(), wait = deferred(), starts = [];
  const wrap = () => f.one('delete handler', async event => {
    starts.push(event.id); await wait.promise;
    if (event.fail) throw Error('write failed');
    return event.id;
  });
  const event = (id, fail) => ({ id, fail, target: { closest: () => ({ tagName: 'BUTTON', id: '', dataset: { key: id } }) } });
  const a = wrap()(event('a', true)), duplicate = wrap()(event('a')), b = wrap()(event('b'));
  assert.deepEqual(starts, ['a', 'b']);
  wait.resolve();
  await assert.rejects(a, /write failed/);
  assert.equal(await duplicate, undefined);
  assert.equal(await b, 'b');
  assert.equal(await wrap()(event('a')), 'a');
});
