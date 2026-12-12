import { test } from 'node:test';
import assert from 'node:assert/strict';
import { busyKey, blockedBy, isBusy } from '../../src/web/js/fetching.js';
import { state } from '../../src/web/js/state.js';

test('busy key formats', () => {
  assert.equal(busyKey.title(12), 'title:12');
  assert.equal(busyKey.season(12, 1), 'season:12:1');
  assert.equal(busyKey.file(99), 'file:99');
});

test('a title fetch blocks its seasons and files', () => {
  state.busy.clear();
  assert.equal(blockedBy('file:9', 12), false);
  state.busy.add('title:12');
  assert.equal(blockedBy('file:9', 12), true);
  assert.equal(blockedBy('season:12:1', 12), true);
  assert.equal(blockedBy('file:9', 13), false);
  state.busy.clear();
});

test('a busy key blocks itself', () => {
  state.busy.clear();
  state.busy.add('file:9');
  assert.equal(isBusy('file:9'), true);
  assert.equal(blockedBy('file:9', 12), true);
  state.busy.clear();
});
