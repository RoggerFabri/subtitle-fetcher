import { test } from 'node:test';
import assert from 'node:assert/strict';
import { state } from '../../src/web/js/state.js';
import { mount, unmount, marksFor, quotaNote } from '../../src/web/js/screens/missing.js';

// The fetch-all confirm used to claim "Other providers have no daily limit" —
// false since subdl and wyzie both impose daily request quotas, and the claim
// is what lured a whole-series fetch into exhausting them.
test('quotaNote: keeps the OS allowance, drops the false no-daily-limit claim', () => {
  const note = quotaNote(1234);
  assert.match(note, /1,234/, 'formats the remaining-download count');
  assert.doesNotMatch(note, /no daily limit/i);
  assert.match(note, /daily (request )?limits?/i, 'warns about the other providers');
});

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

// marksFor is pure: set membership only, no positional assumption (the queue
// completes out of order at concurrency 2).
test('marksFor: done ids drop out, in-flight stay active, the rest queue', () => {
  const { queued, active } = marksFor([1, 2, 3, 4], [1], [2]);
  assert.deepEqual([...active], [2]);
  assert.deepEqual([...queued], [3, 4]);
});

test('marksFor: everything done leaves both sets empty', () => {
  const { queued, active } = marksFor([1, 2], [1, 2], []);
  assert.deepEqual([...queued], []);
  assert.deepEqual([...active], []);
});

test('marksFor: everything in flight leaves queued empty', () => {
  const { queued, active } = marksFor([5, 6], [], [5, 6]);
  assert.deepEqual([...queued], []);
  assert.deepEqual([...active], [5, 6]);
});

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
    assert.match(root.innerHTML, /href="#\/retry"[^>]*>[\s\S]*Automatic retries/);
  } finally {
    unmount();
  }
});