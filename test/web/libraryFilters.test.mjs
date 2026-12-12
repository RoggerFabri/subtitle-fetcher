import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultFilters,
  applyFilters,
  activeFilterCount,
  loadFilters,
  saveFilters,
} from '../../src/web/js/screens/libraryFilters.js';

const KEY = 'sf.library.filters';

// A library small enough to reason about: one of each status, one empty title,
// awkward name characters, one title with no last_added.
function sampleMedia() {
  return [
    { id: 1, name: 'Alpha', type: 'movie', imdb_id: 'tt1', has_nfo: true, total_count: 1, subtitles_count: 1, is_new: false, new_episodes: 0, last_added: 100 },
    { id: 2, name: 'Beta & "Gamma" <Co>', type: 'series', imdb_id: '', has_nfo: false, total_count: 10, subtitles_count: 4, is_new: true, new_episodes: 0, last_added: 300 },
    { id: 3, name: 'alpha 2', type: 'movie', imdb_id: '', has_nfo: false, total_count: 5, subtitles_count: 0, is_new: false, new_episodes: 3, last_added: 200 },
    { id: 4, name: 'Empty Shell', type: 'movie', imdb_id: '', has_nfo: false, total_count: 0, subtitles_count: 0, is_new: false, new_episodes: 0, last_added: 400 },
    { id: 5, name: 'Zulu', type: 'series', imdb_id: 'tt5', has_nfo: true, total_count: 2, subtitles_count: 2, is_new: false, new_episodes: 0, last_added: null },
  ];
}

const ids = (list) => list.map(m => m.id);
const memStorage = (init = {}) => {
  const m = { ...init };
  return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } };
};

test('defaultFilters is the documented default', () => {
  assert.deepEqual(defaultFilters(), { q: '', type: 'all', subs: 'all', imdb: 'any', nfo: 'any', newOnly: false, sort: 'name' });
});

test('applyFilters drops titles with no files', () => {
  // Default sort is by name: Alpha, alpha 2, Beta…, Zulu.
  assert.deepEqual(ids(applyFilters(sampleMedia(), defaultFilters())), [1, 3, 2, 5]);
});

test('q matches case-insensitively on trimmed substring', () => {
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), q: 'ALPHA' })), [1, 3]);
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), q: '  alpha ' })), [1, 3]);
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), q: 'zzz' })), []);
});

test('type filter keeps movies and series', () => {
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), type: 'movie' })), [1, 3]);
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), type: 'series' })), [2, 5]);
});

test('subs filter splits complete, partial and none', () => {
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), subs: 'complete' })), [1, 5]);
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), subs: 'partial' })), [2]);
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), subs: 'none' })), [3]);
});

test('subs none excludes partial titles', () => {
  const out = applyFilters(sampleMedia(), { ...defaultFilters(), subs: 'none' });
  assert.equal(out.some(m => m.id === 2), false); // 4/10 is partial, not none
});

test('imdb and nfo tri-state filters', () => {
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), imdb: 'yes' })), [1, 5]);
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), imdb: 'no' })), [3, 2]); // name order
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), nfo: 'yes' })), [1, 5]);
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), nfo: 'no' })), [3, 2]);
});

test('newOnly keeps is_new or new_episodes', () => {
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...defaultFilters(), newOnly: true })), [3, 2]); // name order
});

test('sort name is locale-aware and case/base insensitive', () => {
  const out = applyFilters(sampleMedia(), { ...defaultFilters(), sort: 'name' });
  assert.deepEqual(out.map(m => m.name), ['Alpha', 'alpha 2', 'Beta & "Gamma" <Co>', 'Zulu']);
});

test('sort recent is last_added desc with empty last', () => {
  const out = applyFilters(sampleMedia(), { ...defaultFilters(), sort: 'recent' });
  assert.deepEqual(ids(out), [2, 3, 1, 5]);
});

test('sort recent keeps input order on equal last_added', () => {
  const a = { ...sampleMedia()[0], id: 11, last_added: 100 };
  const b = { ...sampleMedia()[0], id: 12, name: 'Beta', last_added: 100 };
  const out = applyFilters([b, a], { ...defaultFilters(), sort: 'recent' });
  assert.deepEqual(ids(out), [12, 11]);
});

test('sort coverage is ratio asc then name', () => {
  const out = applyFilters(sampleMedia(), { ...defaultFilters(), sort: 'coverage' });
  // 0/5, 4/10, then 1/1 and 2/2 tied on name: Alpha before Zulu.
  assert.deepEqual(ids(out), [3, 2, 1, 5]);
});

test('sort new puts new content first, then recent, then name', () => {
  const out = applyFilters(sampleMedia(), { ...defaultFilters(), sort: 'new' });
  // New: 2 and 3 (input order), then 1 (last_added 100), then 5 (no last_added).
  assert.deepEqual(ids(out), [2, 3, 1, 5]);
});

test('applyFilters does not mutate its input', () => {
  const input = sampleMedia();
  const before = JSON.parse(JSON.stringify(input));
  applyFilters(input, { ...defaultFilters(), sort: 'coverage' });
  applyFilters(input, { ...defaultFilters(), sort: 'name' });
  assert.deepEqual(input, before);
});

test('activeFilterCount counts non-default dimensions, ignoring q and sort', () => {
  assert.equal(activeFilterCount(defaultFilters()), 0);
  assert.equal(activeFilterCount({ ...defaultFilters(), q: 'alpha', sort: 'recent' }), 0);
  assert.equal(activeFilterCount({ ...defaultFilters(), type: 'movie' }), 1);
  assert.equal(activeFilterCount({ ...defaultFilters(), subs: 'none' }), 1);
  assert.equal(activeFilterCount({ ...defaultFilters(), imdb: 'yes' }), 1);
  assert.equal(activeFilterCount({ ...defaultFilters(), nfo: 'no' }), 1);
  assert.equal(activeFilterCount({ ...defaultFilters(), newOnly: true }), 1);
  assert.equal(activeFilterCount({ ...defaultFilters(), type: 'series', subs: 'partial', newOnly: true }), 3);
});

test('loadFilters returns defaults when the key is missing or corrupt', () => {
  assert.deepEqual(loadFilters(memStorage()), defaultFilters());
  assert.deepEqual(loadFilters(memStorage({ [KEY]: '{not json' })), defaultFilters());
  assert.deepEqual(loadFilters(memStorage({ [KEY]: 'null' })), defaultFilters());
  assert.deepEqual(loadFilters(memStorage({ [KEY]: '[]' })), defaultFilters());
});

test('loadFilters falls back per field on unknown values', () => {
  const stored = JSON.stringify({ q: 'alien', type: 'bogus', subs: 'complete', imdb: 'nope', nfo: 'any', newOnly: 'yes', sort: 'sideways' });
  assert.deepEqual(loadFilters(memStorage({ [KEY]: stored })), {
    q: 'alien', type: 'all', subs: 'complete', imdb: 'any', nfo: 'any', newOnly: false, sort: 'name',
  });
});

test('saveFilters round-trips through storage under the library key', () => {
  const store = memStorage();
  const f = { ...defaultFilters(), q: 'star', type: 'series', subs: 'partial', sort: 'coverage', newOnly: true };
  saveFilters(store, f);
  assert.deepEqual(JSON.parse(store.getItem(KEY)), f);
  assert.deepEqual(loadFilters(store), f);
});