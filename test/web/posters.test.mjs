import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postersHTML, hydratePosters } from '../../src/web/js/screens/views/posters.js';

// fetch stub resolving a canned {items:[...]} art list; ids must stay unique
// per test because kit.js caches the list per mediaId.
function stubArt(items) {
  globalThis.fetch = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ items }),
  });
}

const MOVIE = { id: 11, name: 'Cold Case Garden', type: 'movie', year: 2021, total_count: 1, subtitles_count: 0, status: 'ready' };
const SERIES = { id: 12, name: 'Harbour Lights', type: 'series', year: 2019, total_count: 8, subtitles_count: 5, status: 'ready' };
const COMPLETE = { id: 13, name: 'Winter Logic', type: 'movie', year: 2022, total_count: 1, subtitles_count: 1, status: 'complete' };

test('postersHTML renders one card per item, each linking to its title', () => {
  const html = postersHTML([MOVIE, SERIES]);
  assert.equal((html.match(/class="view-card view-card--poster"/g) || []).length, 2, 'one card per item');
  assert.match(html, /view-grid/, 'cards live in a grid container');
  assert.match(html, /<a[^>]+href="#\/title\/11"/, 'movie card navigates to its title');
  assert.match(html, /<a[^>]+href="#\/title\/12"/, 'series card navigates to its title');
});

test('postersHTML puts the name and coverage meta under each card', () => {
  const html = postersHTML([MOVIE, SERIES]);
  assert.match(html, /view-card-name[^>]*>Cold Case Garden</);
  assert.match(html, /view-card-meta[^>]*>Movie · 2021 · No subtitles</);
  assert.match(html, /aria-label="5 of 8 with subtitles"/);
  assert.match(html, /view-card-meta[^>]*>Series · 2019 · 3 of 8 episodes missing</);
});

test('postersHTML ships an art slot per card that hydration can fill late', () => {
  const html = postersHTML([MOVIE, SERIES]);
  assert.match(html, /<img[^>]+data-art="11"/);
  assert.match(html, /<img[^>]+data-art="12"/);
  assert.match(html, /view-card-media/);
});

test('the fetch view gets a corner Fetch button carrying the rows fetch action', () => {
  const html = postersHTML([MOVIE, SERIES], { actions: 'fetch' });
  assert.match(html, /data-action="fetch-title" data-id="11"/, 'movie uses the same handler id the rows list uses');
  assert.match(html, /data-action="fetch-title" data-id="12"/);
  assert.match(html, /view-card-fetch/);
});

test('the library view (no actions) gets no fetch buttons', () => {
  const html = postersHTML([MOVIE, SERIES]);
  assert.doesNotMatch(html, /fetch-title/);
  assert.doesNotMatch(html, /view-card-fetch/);
});

test('a complete title gets no fetch button even in the fetch view', () => {
  const html = postersHTML([COMPLETE], { actions: 'fetch' });
  assert.doesNotMatch(html, /fetch-title/);
  assert.match(html, /Winter Logic/, 'the card still renders');
});

test('hydratePosters gives late-resolving art its data-src', async () => {
  stubArt([{ name: 'poster.jpg', label: 'Poster' }]);
  const img = { dataset: { art: '21' }, isConnected: true, closest: () => null };
  const root = { querySelectorAll: () => [img] };
  await hydratePosters(root, [{ id: 21, name: 'Static' }]);
  assert.equal(img.dataset.src, '/api/media/21/art?name=poster.jpg');
});

test('hydratePosters swaps in the fallback tile when the title has no art', async () => {
  stubArt([]);
  const media = { innerHTML: '' };
  const img = {
    dataset: { art: '22' },
    isConnected: true,
    closest: (sel) => (sel === '.view-card-media' ? media : null),
  };
  const root = { querySelectorAll: () => [img] };
  await hydratePosters(root, [{ id: 22, name: 'Cold Case Garden' }]);
  assert.match(media.innerHTML, /view-card-tile/, 'fallback tile markup lands in the media slot');
  assert.match(media.innerHTML, /CC/, 'initials of the name');
});

test('hydratePosters leaves a card alone once its screen is gone', async () => {
  stubArt([{ name: 'poster.jpg', label: 'Poster' }]);
  const img = { dataset: { art: '23' }, isConnected: false, closest: () => null };
  const root = { querySelectorAll: () => [img] };
  await hydratePosters(root, [{ id: 23, name: 'Static' }]);
  assert.equal(img.dataset.src, undefined, 'no data-src on a detached card');
});
