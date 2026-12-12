import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupBySeason } from '../../src/web/js/screens/titleData.js';

const f = (id, season, episode, hasSub = false, name = `file${id}.mkv`) => ({
  id, season, episode, has_subtitle: hasSub, name,
});

test('seasons order: Specials, ascending, unsorted files last', () => {
  const groups = groupBySeason([f(1, 2, 1), f(2, 0, 1), f(3, 1, 1), f(4, null, null)]);
  assert.deepEqual(groups.map(g => g.number), [0, 1, 2, null]);
  assert.deepEqual(groups.map(g => g.label), ['Specials', 'Season 1', 'Season 2', 'Other files']);
});

test('episodes ascending, null episode last, then by name', () => {
  const groups = groupBySeason([
    f(1, 1, 3),
    f(2, 1, null, false, 'b.mkv'),
    f(3, 1, 1),
    f(4, 1, null, false, 'a.mkv'),
    f(5, 1, 2),
  ]);
  assert.deepEqual(groups[0].files.map(x => x.id), [3, 5, 1, 4, 2]);
});

test('withSubs counts per group', () => {
  const groups = groupBySeason([f(1, 1, 1, true), f(2, 1, 2), f(3, 0, 1, true)]);
  const s1 = groups.find(g => g.number === 1);
  const s0 = groups.find(g => g.number === 0);
  assert.equal(s1.withSubs, 1);
  assert.equal(s1.files.length, 2);
  assert.equal(s0.withSubs, 1);
});

test('movie files (season null) render as one group', () => {
  const groups = groupBySeason([f(1, null, null), f(2, null, null, true)]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].number, null);
  assert.equal(groups[0].label, 'Other files');
  assert.equal(groups[0].withSubs, 1);
  assert.equal(groups[0].files.length, 2);
});

test('group keys are unique and stable', () => {
  const groups = groupBySeason([f(1, 1, 1), f(2, 0, 1), f(3, null, null)]);
  assert.equal(new Set(groups.map(g => g.key)).size, 3);
  assert.deepEqual(groups.map(g => g.key), ['s0', 's1', 'other']);
});

test('empty and non-array input', () => {
  assert.deepEqual(groupBySeason([]), []);
  assert.deepEqual(groupBySeason(null), []);
});

test('input order is not mutated', () => {
  const files = [f(1, 1, 3), f(2, 1, 1)];
  const before = files.map(x => x.id);
  groupBySeason(files);
  assert.deepEqual(files.map(x => x.id), before);
});
import { freshFileIds, subtitleSnapshot, filesToShow } from '../../src/web/js/screens/titleData.js';

test('freshFileIds: only files that gained a subtitle; none without a snapshot', () => {
  const before = [f(1, 1, 1, false), f(2, 1, 2, true), f(3, 1, 3, false)];
  const after = [f(1, 1, 1, true), f(2, 1, 2, true), f(3, 1, 3, false)];
  assert.deepEqual([...freshFileIds(subtitleSnapshot(before), after)], [1]);
  assert.equal(freshFileIds(null, after).size, 0);
});

test('filesToShow keeps the last drawn list until the cache is back', () => {
  const last = [f(1, 1, 1)];
  const cached = [f(1, 1, 1, true)];
  assert.equal(filesToShow(undefined, last), last);
  assert.equal(filesToShow(cached, last), cached);
  assert.equal(filesToShow(undefined, null), null);
});
