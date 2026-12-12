import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueue } from '../../src/web/js/queue.js';

const tick = () => new Promise(r => setTimeout(r, 5));

test('runs ids in order with at most `concurrency` in flight', async () => {
  let live = 0;
  let max = 0;
  const q = createQueue({
    ids: [1, 2, 3, 4, 5],
    run: async (id) => {
      live += 1;
      max = Math.max(max, live);
      await tick();
      live -= 1;
      return { downloaded: 1 };
    },
  });
  const res = await q.start();
  assert.equal(max, 2, 'never more than two in flight');
  assert.deepEqual(res, { done: 5, total: 5, downloaded: 5, stoppedReason: null });
});

test('stop() lets in-flight finish, starts nothing new, reason is user', async () => {
  const started = [];
  const q = createQueue({
    ids: [1, 2, 3, 4, 5],
    concurrency: 2,
    run: async (id) => { started.push(id); await tick(); return { downloaded: 1 }; },
    onProgress: ({ done }) => { if (done === 1) q.stop(); },
  });
  const res = await q.start();
  assert.deepEqual(started, [1, 2], 'only the first pair ever started');
  assert.equal(res.done, 2);
  assert.equal(res.total, 5);
  assert.equal(res.downloaded, 2);
  assert.equal(res.stoppedReason, 'user');
});

test('auto-stops after emptyStopAfter consecutive empty results', async () => {
  const started = [];
  const q = createQueue({
    ids: [1, 2, 3, 4, 5, 6, 7, 8],
    emptyStopAfter: 5,
    run: async (id) => { started.push(id); await tick(); return { downloaded: 0 }; },
  });
  const res = await q.start();
  assert.equal(res.stoppedReason, 'empty');
  // Five empties stop the queue; the one already in flight finishes, ids 7-8 never start.
  assert.deepEqual(started, [1, 2, 3, 4, 5, 6]);
  assert.equal(res.done, 6);
  assert.equal(res.downloaded, 0);
});

test('a success resets the empty counter', async () => {
  const started = [];
  const q = createQueue({
    ids: [1, 2, 3, 4, 5, 6, 7],
    emptyStopAfter: 3,
    run: async (id) => { started.push(id); await tick(); return { downloaded: id === 3 ? 2 : 0 }; },
  });
  const res = await q.start();
  // id 3 downloads, so the streak restarts at id 4. Without the reset the queue
  // would have stopped after ids 1-4; instead all seven run (id 7 was in flight
  // when id 6 completed the third consecutive empty).
  assert.deepEqual(started, [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(res.stoppedReason, 'empty');
  assert.equal(res.done, 7);
  assert.equal(res.downloaded, 2);
});

test('a rejected run counts as empty and does not throw', async () => {
  const q = createQueue({
    ids: [1, 2, 3],
    emptyStopAfter: 2,
    run: async () => { await tick(); throw new Error('boom'); },
  });
  const res = await q.start();
  // Rejections count as empty: the streak hits 2 on id 2, but id 3 was already
  // in flight and finishes. Without the empty-counting all three would run to
  // completion with reason null.
  assert.equal(res.stoppedReason, 'empty');
  assert.equal(res.done, 3);
  assert.equal(res.downloaded, 0);
});

test('stop() once everything is in flight is not a user stop', async () => {
  const q = createQueue({
    ids: [1, 2],
    run: async () => { await tick(); return { downloaded: 1 }; },
  });
  const p = q.start();
  q.stop(); // both ids already started: nothing is skipped
  const res = await p;
  assert.equal(res.stoppedReason, null);
  assert.equal(res.done, 2);
});

test('onProgress fires after each completion', async () => {
  const seen = [];
  const q = createQueue({
    ids: [1, 2],
    run: async () => ({ downloaded: 1 }),
    onProgress: (p) => seen.push({ ...p }),
  });
  await q.start();
  assert.deepEqual(seen.map(p => p.done), [1, 2]);
  assert.equal(seen[0].total, 2);
  assert.equal(seen[1].downloaded, 2);
});
