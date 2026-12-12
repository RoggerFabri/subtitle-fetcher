import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overviewHTML, hydrateOverview } from '../../src/web/js/screens/views/overview.js';

// fetch stub resolving a canned {items:[...]} art list; ids must stay unique
// per test because kit.js caches the list per mediaId.
function stubArt(items) {
  globalThis.fetch = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ items }),
  });
}

const MOVIE = { id: 31, name: 'Cold Case Garden', type: 'movie', year: 2021, total_count: 1, subtitles_count: 0, status: 'ready', last_added: '2026-12-01T10:00:00Z' };
const SERIES = { id: 32, name: 'Harbour Lights', type: 'series', year: 2019, total_count: 8, subtitles_count: 5, status: 'ready', last_added: '2026-11-20T08:30:00Z' };
const COMPLETE = { id: 33, name: 'Winter Logic', type: 'movie', year: 2022, total_count: 1, subtitles_count: 1, status: 'complete', last_added: '' };

test('overviewHTML renders one wide row per item, each linking to its title', () => {
  const html = overviewHTML([MOVIE, SERIES]);
  assert.equal((html.match(/class="view-card view-card--overview"/g) || []).length, 2, 'one row per item');
  assert.match(html, /view-grid--overview/, 'rows live in the overview container');
  assert.match(html, /<a[^>]+href="#\/title\/31"/, 'movie row navigates to its title');
  assert.match(html, /<a[^>]+href="#\/title\/32"/, 'series row navigates to its title');
});

test('overviewHTML puts the 2:3 thumb, name, type and coverage line in each row', () => {
  const html = overviewHTML([MOVIE, SERIES]);
  assert.match(html, /<img[^>]+data-art="31"/, 'thumb art slot per row');
  assert.match(html, /view-card-media/, 'thumb has a media slot');
  assert.match(html, /view-card-name[^>]*>Cold Case Garden</);
  assert.match(html, /view-card-meta[^>]*>Movie · No subtitle</);
  assert.match(html, /view-card-meta[^>]*>Series · 3 of 8 episodes missing</);
});

test('overviewHTML shows the added date right-aligned, and hides it when unknown', () => {
  const html = overviewHTML([MOVIE, COMPLETE]);
  assert.match(html, /<time[^>]+class="view-card-added"[^>]+datetime="2026-12-01T10:00:00Z"[^>]*>Dec 1, 2026<\/time>/);
  assert.doesNotMatch(html.split('Winter Logic')[1] || '', /view-card-added/, 'no date element without last_added');
});

test('the fetch view gets a corner Fetch button carrying the rows fetch action', () => {
  const html = overviewHTML([MOVIE, SERIES], { actions: 'fetch' });
  assert.match(html, /data-action="fetch-title" data-id="31"/, 'movie uses the same handler id the rows list uses');
  assert.match(html, /data-action="fetch-title" data-id="32"/);
  assert.match(html, /view-card-fetch/);
});

test('the library view (no actions) gets no fetch buttons', () => {
  const html = overviewHTML([MOVIE, SERIES]);
  assert.doesNotMatch(html, /fetch-title/);
  assert.doesNotMatch(html, /view-card-fetch/);
});

test('a complete title gets no fetch button even in the fetch view', () => {
  const html = overviewHTML([COMPLETE], { actions: 'fetch' });
  assert.doesNotMatch(html, /fetch-title/);
  assert.match(html, /Winter Logic/, 'the row still renders');
});

test('the fetch view shows the missing count, not the coverage sentence', () => {
  const html = overviewHTML([MOVIE, SERIES], { actions: 'fetch' });
  assert.match(html, /1 file missing/, 'movie missing count');
  assert.match(html, /3 of 8 episodes missing/, 'series missing count');
});

test('overviewHTML invents no plot, quality or size columns', () => {
  const html = overviewHTML([MOVIE, SERIES], { actions: 'fetch' });
  assert.doesNotMatch(html, /plot/i);
  assert.doesNotMatch(html, /quality/i);
  assert.doesNotMatch(html, /size/i);
});

test('hydrateOverview gives late-resolving poster art its data-src', async () => {
  stubArt([{ name: 'poster.jpg', label: 'Poster' }]);
  const img = { dataset: { art: '41' }, isConnected: true, closest: () => null };
  const root = { querySelectorAll: () => [img] };
  await hydrateOverview(root, [{ id: 41, name: 'Static' }]);
  assert.equal(img.dataset.src, '/api/media/41/art?name=poster.jpg');
});

test('hydrateOverview swaps in the fallback tile when the title has no art', async () => {
  stubArt([]);
  const media = { innerHTML: '' };
  const img = {
    dataset: { art: '42' },
    isConnected: true,
    closest: (sel) => (sel === '.view-card-media' ? media : null),
  };
  const root = { querySelectorAll: () => [img] };
  await hydrateOverview(root, [{ id: 42, name: 'Cold Case Garden' }]);
  assert.match(media.innerHTML, /view-card-tile/, 'fallback tile markup lands in the media slot');
  assert.match(media.innerHTML, /CC/, 'initials of the name');
});

test('hydrateOverview leaves a row alone once its screen is gone', async () => {
  stubArt([{ name: 'poster.jpg', label: 'Poster' }]);
  const img = { dataset: { art: '43' }, isConnected: false, closest: () => null };
  const root = { querySelectorAll: () => [img] };
  await hydrateOverview(root, [{ id: 43, name: 'Static' }]);
  assert.equal(img.dataset.src, undefined, 'no data-src on a detached row');
});