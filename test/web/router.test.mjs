import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHash, nextRoute, navigate, closePanel, syncFromLocation } from '../../src/web/js/router.js';
import { state } from '../../src/web/js/state.js';

// Minimal browser history: a stack of {state, hash}; back() moves the index
// and, like a real popstate, the router re-reads the location.
function fakeBrowser(startHash = '') {
  const entries = [{ state: null, hash: startHash }];
  let i = 0;
  globalThis.location = { get hash() { return entries[i].hash; } };
  globalThis.history = {
    get state() { return entries[i].state; },
    get length() { return entries.length; },
    pushState(s, _t, hash) { entries.splice(i + 1); entries.push({ state: s, hash }); i++; },
    replaceState(s, _t, hash) { entries[i] = { state: s, hash }; },
    back() { if (i > 0) { i--; syncFromLocation(); } },
  };
  state.route = { name: 'library', params: {}, base: 'library' };
  syncFromLocation();
}

test('empty and unknown hashes go to library', () => {
  for (const h of ['', '#', '#/', '#/nope', '#/library']) {
    assert.deepEqual(parseHash(h), { name: 'library', params: {} }, h);
  }
});

test('missing hash opens the missing screen', () => {
  assert.deepEqual(parseHash('#/missing'), { name: 'missing', params: {} });
  assert.deepEqual(parseHash(''), { name: 'library', params: {} });
});

test('Activity opens globally and clearing a title scope preserves the return path', () => {
  fakeBrowser('#/library');
  navigate('#/title/42');
  navigate('#/activity/42');
  assert.equal(state.route.params.id, 42);
  assert.equal(state.route.base, 'library');
  navigate('#/activity');
  closePanel();
  assert.equal(location.hash, '#/title/42');
  closePanel();
  assert.equal(location.hash, '#/library');
  fakeBrowser('#/activity');
  closePanel();
  assert.equal(location.hash, '#/library');
});

test('a bookmarked retry panel closes onto Missing without leaving the app', () => {
  fakeBrowser('#/retry');
  assert.equal(state.route.base, 'missing');
  closePanel();
  assert.equal(location.hash, '#/missing');
  assert.equal(history.length, 1);
});

test('retry opens over Missing and closes in one history step', () => {
  fakeBrowser('#/missing');
  navigate('#/retry');
  assert.equal(state.route.base, 'missing');
  closePanel();
  assert.equal(state.route.name, 'missing');
  assert.equal(history.length, 2);
});

test('titles opened over missing keep missing as base', () => {
  const m = nextRoute(null, parseHash('#/missing'));
  assert.equal(m.base, 'missing');
  const t = nextRoute(m, parseHash('#/title/5'));
  assert.equal(t.name, 'title');
  assert.equal(t.base, 'missing');
});

test('library and settings sections', () => {
  assert.deepEqual(parseHash('#/library'), { name: 'library', params: {} });
  assert.deepEqual(parseHash('#/settings'), { name: 'settings', params: { section: 'providers' } });
  assert.deepEqual(parseHash('#/settings/backup'), { name: 'settings', params: { section: 'backup' } });
  assert.deepEqual(parseHash('#/settings/library'), { name: 'settings', params: { section: 'library' } });
  assert.deepEqual(parseHash('#/settings/appearance'), { name: 'settings', params: { section: 'appearance' } });
  assert.deepEqual(parseHash('#/settings/bogus'), { name: 'settings', params: { section: 'providers' } });
});

test('title route needs a numeric id', () => {
  assert.deepEqual(parseHash('#/title/12'), { name: 'title', params: { id: 12 } });
  assert.deepEqual(parseHash('#/title/abc'), { name: 'library', params: {} });
  assert.deepEqual(parseHash('#/title/'), { name: 'library', params: {} });
});

test('title keeps the screen it was opened from as base', () => {
  const lib = nextRoute(null, parseHash('#/library'));
  assert.equal(lib.base, 'library');
  const t = nextRoute(lib, parseHash('#/title/5'));
  assert.equal(t.name, 'title');
  assert.equal(t.base, 'library');
  const t2 = nextRoute(t, parseHash('#/title/6'));
  assert.equal(t2.base, 'library');
  const s = nextRoute(t2, parseHash('#/settings'));
  assert.equal(s.base, 'settings');
});

test('title opened directly falls back to library as base', () => {
  assert.equal(nextRoute(null, parseHash('#/title/3')).base, 'library');
});

test('one close returns to the list after moving between titles', () => {
  fakeBrowser('#/missing');
  navigate('#/library');
  navigate('#/title/1');
  navigate('#/title/2');
  assert.deepEqual([state.route.name, state.route.params.id], ['title', 2]);
  closePanel();
  assert.equal(state.route.name, 'library');
  assert.equal(location.hash, '#/library');
});

test('closing a deep-linked title replaces it with its base screen', () => {
  fakeBrowser('#/title/3');
  closePanel();
  assert.equal(state.route.name, 'library');
  assert.equal(location.hash, '#/library');
  assert.equal(history.length, 1);
});

test('non-route fragments such as the skip link do not switch screens', () => {
  fakeBrowser('#/library');
  history.pushState(null, '', '#screen');
  syncFromLocation();
  assert.equal(state.route.name, 'library');
});
