import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueue, queueStatusText } from '../../src/web/js/queue.js';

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

test('progress carries doneIds and activeIds', async () => {
  const ids = [1, 2, 3, 4];
  const payloads = [];
  const q = createQueue({
    ids,
    concurrency: 2,
    run: async () => { await tick(); return { downloaded: 1 }; },
    onProgress: (p) => payloads.push({ ...p }),
  });
  await q.start();

  assert.ok(payloads.length >= 4, 'one payload per completion');
  for (const p of payloads) {
    for (const id of p.activeIds) assert.ok(ids.includes(id), 'activeIds only from ids');
    for (const id of p.doneIds) assert.ok(ids.includes(id), 'doneIds only from ids');
    assert.ok(p.activeIds.length <= 2, 'never more than concurrency in flight');
    const done = new Set(p.doneIds);
    for (const id of p.activeIds) assert.ok(!done.has(id), 'done and active never overlap');
  }
  // doneIds grows by exactly one per event.
  let prev = 0;
  for (const p of payloads) {
    assert.equal(p.doneIds.length, prev + 1, 'doneIds grows by one each event');
    assert.equal(p.doneIds.length, p.done);
    prev = p.doneIds.length;
  }
  const last = payloads.at(-1);
  assert.equal(last.doneIds.length, 4);
  assert.deepEqual(last.activeIds, [], 'nothing in flight at the end');
  assert.ok(payloads.some(p => p.activeIds.length > 0), 'at least one event saw work in flight');
});

test('queueStatusText pins the status line wording', () => {
  assert.equal(queueStatusText(3, 10, 7), 'Fetching 3 of 10 titles · 7 subtitles so far');
  assert.equal(queueStatusText(10, 10, 0), 'Fetching 10 of 10 titles');
  assert.equal(queueStatusText(0, 4, 0), 'Fetching 0 of 4 titles');
  assert.equal(queueStatusText(1000, 1234, 56), 'Fetching 1,000 of 1,234 titles · 56 subtitles so far');
  assert.equal(queueStatusText(2, 4, 1), 'Fetching 2 of 4 titles · 1 subtitle so far');
});
