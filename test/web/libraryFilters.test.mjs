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
    { id: 1, name: 'Alpha', type: 'movie', imdb_id: 'tt1', has_nfo: true, total_count: 1, subtitles_count: 1, is_new: false, new_episodes: 0, last_added: '2024-03-01T00:00:00Z' },
    { id: 2, name: 'Beta & "Gamma" <Co>', type: 'series', imdb_id: '', has_nfo: false, total_count: 10, subtitles_count: 4, is_new: true, new_episodes: 0, last_added: '2026-12-12T10:48:00Z' },
    { id: 3, name: 'alpha 2', type: 'movie', imdb_id: '', has_nfo: false, total_count: 5, subtitles_count: 0, is_new: false, new_episodes: 3, last_added: '2025-06-15T08:30:00Z' },
    { id: 4, name: 'Empty Shell', type: 'movie', imdb_id: '', has_nfo: false, total_count: 0, subtitles_count: 0, is_new: false, new_episodes: 0, last_added: '2027-01-01T00:00:00Z' },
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

test('sort recent tiebreaks equal dates by name', () => {
  const stamp = '2026-01-01T00:00:00Z';
  const zeta = { ...sampleMedia()[0], id: 21, name: 'Zeta', last_added: stamp };
  const alpha = { ...sampleMedia()[0], id: 22, name: 'Alpha', last_added: stamp };
  const out = applyFilters([zeta, alpha], { ...defaultFilters(), sort: 'recent' });
  assert.deepEqual(out.map(m => m.name), ['Alpha', 'Zeta']);
});

test('sort recent mixes empty and non-empty last_added', () => {
  const dated = { ...sampleMedia()[0], id: 31, name: 'Dated', last_added: '2020-01-01T00:00:00Z' };
  const undated = { ...sampleMedia()[0], id: 32, name: 'Undated', last_added: null };
  const newer = { ...sampleMedia()[0], id: 33, name: 'Newer', last_added: '2026-06-01T00:00:00Z' };
  const out = applyFilters([undated, dated, newer], { ...defaultFilters(), sort: 'recent' });
  assert.deepEqual(ids(out), [33, 31, 32]);
});

test('sort coverage is ratio asc then name', () => {
  const out = applyFilters(sampleMedia(), { ...defaultFilters(), sort: 'coverage' });
  // 0/5, 4/10, then 1/1 and 2/2 tied on name: Alpha before Zulu.
  assert.deepEqual(ids(out), [3, 2, 1, 5]);
});

test('sort new puts new content first, then recent, then name', () => {
  const out = applyFilters(sampleMedia(), { ...defaultFilters(), sort: 'new' });
  // New first (2 newest, then 3), then 1, then 5 (no last_added).
  assert.deepEqual(ids(out), [2, 3, 1, 5]);
});

test('sort new tiebreaks equal dates by name within each group', () => {
  const stamp = '2026-01-01T00:00:00Z';
  const oldNew = { ...sampleMedia()[0], id: 41, name: 'Zeta', is_new: true, last_added: stamp };
  const oldOld = { ...sampleMedia()[0], id: 42, name: 'Alpha', is_new: true, last_added: stamp };
  const plainNew = { ...sampleMedia()[0], id: 43, name: 'Mid', is_new: true, last_added: '2025-01-01T00:00:00Z' };
  const out = applyFilters([oldNew, oldOld, plainNew], { ...defaultFilters(), sort: 'new' });
  // All new: 2026 dates first (tied, so Alpha before Zeta), then the 2025 one.
  assert.deepEqual(out.map(m => m.name), ['Alpha', 'Zeta', 'Mid']);
});

test('applyFilters does not mutate its input', () => {
  const input = sampleMedia();
  const before = JSON.parse(JSON.stringify(input));
  applyFilters(input, { ...defaultFilters(), sort: 'coverage' });
  applyFilters(input, { ...defaultFilters(), sort: 'name' });
  assert.deepEqual(input, before);
});

test('activeFilterCount counts non-default dimensions, ignoring q, sort and type', () => {
  assert.equal(activeFilterCount(defaultFilters()), 0);
  assert.equal(activeFilterCount({ ...defaultFilters(), q: 'alpha', sort: 'recent' }), 0);
  // Type lives in the always-visible toolbar toggle, not in a chip: never counted.
  assert.equal(activeFilterCount({ ...defaultFilters(), type: 'movie' }), 0);
  assert.equal(activeFilterCount({ ...defaultFilters(), subs: 'none' }), 1);
  assert.equal(activeFilterCount({ ...defaultFilters(), imdb: 'yes' }), 1);
  assert.equal(activeFilterCount({ ...defaultFilters(), nfo: 'no' }), 1);
  assert.equal(activeFilterCount({ ...defaultFilters(), newOnly: true }), 1);
  assert.equal(activeFilterCount({ ...defaultFilters(), type: 'series', subs: 'partial', newOnly: true }), 2);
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

test('each screen restores its own query, sort and advanced filters', () => {
  const store = memStorage();
  const library = { ...defaultFilters(), q: 'star', sort: 'coverage', subs: 'complete', imdb: 'yes' };
  const missing = { ...defaultFilters('missing'), q: 'moon', sort: 'recent', subs: 'partial', nfo: 'no', newOnly: true };
  saveFilters(store, library);
  saveFilters(store, missing, 'missing');

  assert.deepEqual(loadFilters(store), library);
  assert.deepEqual(loadFilters(store, 'missing'), missing);
});

test('both screens restore the last selected type after a switch or reload', () => {
  const store = memStorage();
  saveFilters(store, { ...loadFilters(store), type: 'movie' }, 'library', true);
  assert.equal(loadFilters(store, 'missing').type, 'movie');

  saveFilters(store, { ...loadFilters(store, 'missing'), type: 'series' }, 'missing', true);
  assert.equal(loadFilters(store).type, 'series');
  assert.equal(loadFilters(store, 'missing').type, 'series');

  saveFilters(store, defaultFilters(), 'library', true);
  assert.equal(loadFilters(store, 'missing').type, 'all');
});

test('searching in an already-open screen does not overwrite the shared type', () => {
  const store = memStorage();
  const staleMissing = loadFilters(store, 'missing');
  saveFilters(store, { ...loadFilters(store), type: 'movie' }, 'library', true);
  saveFilters(store, { ...staleMissing, q: 'alpha' }, 'missing');

  const reloaded = loadFilters(store, 'missing');
  assert.equal(reloaded.type, 'movie');
  assert.equal(reloaded.q, 'alpha');
});

test('the old Library choice takes precedence over the old Missing type', () => {
  const legacyLibrary = { q: 'star', type: 'series', subs: 'complete', imdb: 'yes', nfo: 'no', newOnly: true, sort: 'coverage' };
  const store = memStorage({ [KEY]: JSON.stringify(legacyLibrary), 'sf.missing.type': 'movies' });
  assert.deepEqual(loadFilters(store), legacyLibrary);
  assert.equal(loadFilters(store, 'missing').type, 'series');

  const allStore = memStorage({ [KEY]: '{"type":"all"}', 'sf.missing.type': 'movies' });
  assert.equal(loadFilters(allStore, 'missing').type, 'all');
});

test('saving Library preferences retains the legacy type until it changes explicitly', () => {
  const store = memStorage({ [KEY]: '{"type":"series"}', 'sf.missing.type': 'movies' });
  saveFilters(store, { ...loadFilters(store), q: 'alpha' });

  assert.equal(loadFilters(store).q, 'alpha');
  assert.equal(loadFilters(store, 'missing').type, 'series');
});

test('a failed shared-type write does not lose the old type when Library preferences are saved', () => {
  const store = memStorage({ [KEY]: '{"q":"old","type":"series"}', 'sf.missing.type': 'movies' });
  const put = store.setItem;
  store.setItem = (key, value) => {
    if (store.getItem(key) === null) throw new DOMException('No space for another key', 'QuotaExceededError');
    put(key, value);
  };

  saveFilters(store, { ...loadFilters(store), q: 'new', type: 'all' }, 'library', true);

  const reloaded = loadFilters(store);
  assert.equal(reloaded.q, 'new');
  assert.equal(reloaded.type, 'series');
  assert.equal(loadFilters(store, 'missing').type, 'series');
});

test('the old Missing Movies choice is shared when no valid Library choice exists', () => {
  for (const library of [null, '{}', '{"type":"invalid"}', '{not json']) {
    const store = memStorage({ [KEY]: library, 'sf.missing.type': 'movies' });
    assert.equal(loadFilters(store).type, 'movie');
    assert.equal(loadFilters(store, 'missing').type, 'movie');
  }
});

test('a stale Complete filter is ignored in Missing, including the chip count', () => {
  const store = memStorage({ 'sf.missing.filters': '{"subs":"complete","q":"alpha"}' });
  const filters = loadFilters(store, 'missing');
  assert.equal(filters.subs, 'all');
  assert.equal(activeFilterCount(filters), 0);
  assert.deepEqual(ids(applyFilters(sampleMedia(), filters, 'missing')), [3]);

  // A snapshot that has not gone through storage cannot narrow Missing to Complete.
  assert.deepEqual(ids(applyFilters(sampleMedia(), { ...filters, subs: 'complete' }, 'missing')), [3]);
});

test('Missing defaults to new content first and never includes complete or empty titles', () => {
  const media = sampleMedia();
  media.push({ id: 6, name: 'Aardvark', type: 'movie', total_count: 1, subtitles_count: 0, last_added: '2026-12-13T00:00:00Z' });
  assert.deepEqual(ids(applyFilters(media, loadFilters(memStorage(), 'missing'), 'missing')), [2, 3, 6]);
});

test('Missing eligibility is intersected with text, type and advanced filters', () => {
  const match = { id: 1, name: 'Alpha', type: 'series', total_count: 4, subtitles_count: 2, imdb_id: 'tt1', has_nfo: false, new_episodes: 1 };
  const media = [
    match,
    { ...match, id: 2, name: 'Beta' },
    { ...match, id: 3, type: 'movie' },
    { ...match, id: 4, subtitles_count: 0 },
    { ...match, id: 5, imdb_id: '' },
    { ...match, id: 6, has_nfo: true },
    { ...match, id: 7, new_episodes: 0 },
    { ...match, id: 8, subtitles_count: 4 },
    { ...match, id: 9, total_count: 0, subtitles_count: 0 },
  ];
  const filters = { ...defaultFilters('missing'), q: ' alpha ', type: 'series', subs: 'partial', imdb: 'yes', nfo: 'no', newOnly: true };

  assert.deepEqual(ids(applyFilters(media, filters, 'missing')), [1]);
});

test('corrupt screen preferences do not discard the shared type', () => {
  const store = memStorage({ 'sf.missing.filters': '{not json' });
  saveFilters(store, { ...loadFilters(store), type: 'movie' }, 'library', true);
  const filters = loadFilters(store, 'missing');
  assert.equal(filters.type, 'movie');
  assert.deepEqual(ids(applyFilters(sampleMedia(), filters, 'missing')), [3]);
});

test('blocked storage does not prevent filtering', () => {
  const blocked = () => { throw new Error('Storage unavailable'); };
  const storage = { getItem: blocked, setItem: blocked };
  const filters = loadFilters(storage, 'missing');
  filters.type = 'movie';
  saveFilters(storage, filters, 'missing', true);

  assert.deepEqual(ids(applyFilters(sampleMedia(), filters, 'missing')), [3]);
});
