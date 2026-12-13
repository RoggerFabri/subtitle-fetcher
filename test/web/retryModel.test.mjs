import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sortRetryItems, groupByMedia, outcomeLabel } from '../../src/web/js/screens/retryModel.js';

const item = (over = {}) => ({
  id: 1, media_id: 7, media_name: 'Peppa Pig', media_type: 'series',
  file: 'a.mkv', season: 4, episode: 1, attempts: 1,
  last_attempt: '2026-12-12T00:00:00Z', outcome: 'none',
  next_due: null, due: false, terminal: false, ...over,
});

test('sort puts due items by next_due, terminal last', () => {
  const terminal = item({ id: 3, next_due: null, terminal: true });
  const later = item({ id: 2, next_due: '2026-12-14T00:00:00Z' });
  const sooner = item({ id: 1, next_due: '2026-12-13T00:00:00Z', due: true });
  const sorted = sortRetryItems([terminal, later, sooner]);
  assert.deepEqual(sorted.map(i => i.id), [1, 2, 3]);
});

test('sort is stable and does not mutate the input', () => {
  const a = item({ id: 1, next_due: '2026-12-13T00:00:00Z' });
  const b = item({ id: 2, next_due: '2026-12-13T00:00:00Z' });
  const input = [a, b];
  const sorted = sortRetryItems(input);
  assert.deepEqual(sorted.map(i => i.id), [1, 2]);
  assert.notEqual(sorted, input);
});

test('group merges rows of one media, first-appearance order', () => {
  const groups = groupByMedia([
    item({ id: 1 }), item({ id: 2, media_id: 8, media_name: 'Fresh Show' }), item({ id: 3 }),
  ]);
  assert.deepEqual(groups.map(g => g.media_id), [7, 8]);
  assert.deepEqual(groups[0].files.map(f => f.id), [1, 3]);
  assert.equal(groups[0].media_name, 'Peppa Pig');
});

test('outcomeLabel maps none/error, unknown falls through', () => {
  assert.equal(outcomeLabel('none'), 'nothing found');
  assert.equal(outcomeLabel('error'), 'provider error');
  assert.equal(outcomeLabel('weird'), 'weird');
});
