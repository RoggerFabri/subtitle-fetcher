import { test } from 'node:test';
import assert from 'node:assert/strict';
import { busyKey, blockedBy, isBusy, fetchTitle } from '../../src/web/js/fetching.js';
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

test('a title stays busy until the refreshed report has arrived', async () => {
  state.busy.clear();
  state.media = [{ id: 1, name: 'A', type: 'movie', total_count: 1, subtitles_count: 0, status: 'missing' }];
  const busyDuringRefresh = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (url) => {
    if (url === '/api/report') busyDuringRefresh.push(state.busy.has('title:1'));
    const body = url === '/api/report'
      ? [{ id: 1, name: 'A', type: 'movie', total_count: 1, subtitles_count: 1 }]
      : { downloaded: 1, failed: 0 };
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
  };
  try {
    const result = await fetchTitle(1, { quiet: true });
    assert.equal(result.downloaded, 1);
    assert.deepEqual(busyDuringRefresh, [true]);
    assert.equal(state.busy.has('title:1'), false);
    assert.ok(state.justFilled.has(1));
  } finally {
    globalThis.fetch = orig;
  }
});

test('a fetch already running is not started twice', async () => {
  state.busy.clear();
  state.busy.add('title:1');
  let calls = 0;
  const orig = globalThis.fetch;
  globalThis.fetch = () => { calls++; return Promise.resolve({ ok: true, json: () => Promise.resolve({}) }); };
  try {
    const result = await fetchTitle(1, { quiet: true });
    assert.equal(result.skipped, true);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = orig;
    state.busy.clear();
  }
});

test('a busy key blocks itself', () => {
  state.busy.clear();
  state.busy.add('file:9');
  assert.equal(isBusy('file:9'), true);
  assert.equal(blockedBy('file:9', 12), true);
  state.busy.clear();
});
