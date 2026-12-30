import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupByMedia, retrySummary } from '../../src/web/js/screens/retryModel.js';
import { queueHTML, detailHTML } from '../../src/web/js/screens/retryView.js';

const item = (over = {}) => ({
  id: 1, media_id: 7, media_name: 'Peppa Pig', media_type: 'series',
  file: 'a.mkv', season: 4, episode: 1, attempts: 1,
  last_attempt: '2026-12-12T00:00:00Z', outcome: 'none',
  next_due: over.terminal ? null : '2026-12-13T00:00:00Z', due: false, terminal: false, ...over,
});

test('only scheduled files contribute to the date, and only stopped files to bulk queueing', () => {
  const files = [item({ next_due: '2026-12-16T01:00:00Z' }),
    item({ id: 2, due: true }), item({ id: 3, terminal: true })];
  const summary = retrySummary(files);
  assert.equal(summary.label, '1 stopped');
  const html = queueHTML(files, summary);
  assert.match(html, /1 file scheduled for 16 Dec/);
  assert.match(html, /1 file queued for the next check/);
  assert.match(html, /Queue 1 file for next check/);
  assert.doesNotMatch(html, /No action needed/);
});

test('one shared date, or separate dates for staggered checks', () => {
  const files = [item({ next_due: '2026-12-16T01:00:00Z' }),
    item({ id: 2, next_due: '2026-12-16T23:00:00Z' })];
  assert.equal(queueHTML(files, retrySummary(files)).match(/16 Dec/g).length, 1);
  files[1].next_due = '2026-12-17T00:00:00Z';
  const html = queueHTML(files, retrySummary(files));
  assert.match(html, /16 Dec/);
  assert.match(html, /17 Dec/);
  assert.doesNotMatch(html, /2 files scheduled for 16 Dec/);
});

test('groups by media ID, busiest first, seasons and episodes in viewing order', () => {
  const files = [item({ media_id: 8 }), item({ id: 2, episode: 10 }),
    item({ id: 3, season: 0 }), item({ id: 4, episode: 2 })];
  assert.deepEqual(groupByMedia(files).map(g => g.media_id), [7, 8]);
  const html = queueHTML(files, retrySummary(files));
  assert.match(html, /Specials[\s\S]*Season 4[\s\S]*S04E02[\s\S]*S04E10/);
});

test('manually queued files never show a synthetic check time or another queue button', () => {
  const html = detailHTML(item({ outcome: '', due: true }));
  assert.match(html, /Queued for the next check/);
  assert.doesNotMatch(html, /Last checked|Queue for next check|recorded attempt/);
});

test('provider deferral shows the retry threshold without claiming an attempt was spent', () => {
  const deferred = item({ deferred: true, attempts: 0, outcome: 'error', next_due: '2026-12-13T04:30:00Z' });
  const html = detailHTML(deferred);
  assert.match(html, /13 Dec, 04:30 UTC/);
  assert.match(html, /didn’t count/);
  assert.doesNotMatch(html, /0 recorded attempts|Stopped retrying/);
  const due = detailHTML({ ...deferred, attempts: 5, due: true });
  assert.match(due, /Queued for the next check/);
  assert.match(due, /5 recorded attempts/);
  assert.doesNotMatch(due, /04:30 UTC|Queue for next check/);
});

test('movies and unnumbered files retain their escaped names and failure details', () => {
  const f = item({ media_type: 'movie', media_name: '<Movie>', file: 'a&b.mkv',
    season: null, episode: null, outcome: 'error', terminal: true });
  const html = detailHTML(f);
  assert.match(html, /&lt;Movie&gt;/);
  assert.match(html, /a&amp;b.mkv/);
  assert.match(html, /provider returned an error/);
  assert.match(html, /Queue for next check/);
  assert.doesNotMatch(html, /S00E00/);
});

test('retry covers show clean initials in the queue and detail views', () => {
  const f = item({ media_type: 'movie', media_name: 'Dreams (2019)', season: null, episode: null });
  const cover = /data-cover="7"><div class="view-card-tile"[^>]*>D<\/div>/;
  assert.match(queueHTML([f], retrySummary([f])), cover);
  assert.match(detailHTML(f), cover);
});

test('empty retry queue does not imply full subtitle coverage', () => {
  assert.match(queueHTML([], retrySummary([])), /No retries scheduled[\s\S]*Fetch/);
});
