import { test } from 'node:test';
import assert from 'node:assert/strict';
import { marksFor, quotaNote } from '../../src/web/js/screens/missing.js';

// The fetch-all confirm used to claim "Other providers have no daily limit" —
// false since subdl and wyzie both impose daily request quotas, and the claim
// is what lured a whole-series fetch into exhausting them.
test('quotaNote: keeps the OS allowance, drops the false no-daily-limit claim', () => {
  const note = quotaNote(1234);
  assert.match(note, /1,234/, 'formats the remaining-download count');
  assert.doesNotMatch(note, /no daily limit/i);
  assert.match(note, /daily (request )?limits?/i, 'warns about the other providers');
});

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
