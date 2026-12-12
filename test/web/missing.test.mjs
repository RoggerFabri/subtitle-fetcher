import { test } from 'node:test';
import assert from 'node:assert/strict';
import { state } from '../../src/web/js/state.js';
import { mount, unmount } from '../../src/web/js/screens/missing.js';

// Minimal screen root: the innerHTML sink update() writes, the listener hook
// mount() binds, and the empty query results a rows-view render and
// applyBusy() settle for.
function fakeRoot() {
  return {
    innerHTML: '',
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null,
  };
}

test('the hero button reads Fetch while titles are waiting', () => {
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  state.loaded = true;
  state.health = { providers: { p: { configured: true, enabled: true } } };
  state.media = [{ id: 1, name: 'A', type: 'movie', total_count: 2, subtitles_count: 0, status: 'missing' }];
  const root = fakeRoot();
  try {
    mount(root);
    assert.match(root.innerHTML, /data-action="missing\.fetch-all"[^>]*>Fetch<\/button>/);
    assert.doesNotMatch(root.innerHTML, /Fetch all missing/, 'the old label is gone');
  } finally {
    unmount();
  }
});