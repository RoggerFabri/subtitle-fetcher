import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bannersHTML, hydrateBanners } from '../../src/web/js/screens/views/banners.js';

// fetch stub resolving a canned {items:[...]} art list; ids must stay unique
// per test because kit.js caches the list per mediaId.
function stubArt(items) {
  globalThis.fetch = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ items }),
  });
}

const MOVIE = { id: 31, name: 'Neon Causeway', type: 'movie', year: 2021, total_count: 1, subtitles_count: 0, status: 'ready' };
const SERIES = { id: 32, name: 'Tidal Archive', type: 'series', year: 2019, total_count: 8, subtitles_count: 5, status: 'ready' };
const COMPLETE = { id: 33, name: 'Amber Static', type: 'movie', year: 2022, total_count: 1, subtitles_count: 1, status: 'complete' };

test('bannersHTML renders one banner card per item, each linking to its title', () => {
  const html = bannersHTML([MOVIE, SERIES]);
  assert.equal((html.match(/class="view-card view-card--banner"/g) || []).length, 2, 'one card per item');
  assert.match(html, /view-grid--banners/, 'cards live in the banners grid container');
  assert.match(html, /<a[^>]+href="#\/title\/31"/, 'movie card navigates to its title');
  assert.match(html, /<a[^>]+href="#\/title\/32"/, 'series card navigates to its title');
});

test('bannersHTML puts the name and coverage meta under each banner', () => {
  const html = bannersHTML([MOVIE, SERIES]);
  assert.match(html, /view-card-name[^>]*>Neon Causeway/);
  assert.match(html, /view-card-meta[^>]*>Movie · 2021 · No subtitles/);
  assert.match(html, /aria-label="5 of 8 with subtitles"/);
  assert.match(html, /view-card-meta[^>]*>Series · 2019 · 3 of 8 episodes missing/);
});

test('bannersHTML ships an art slot per card that hydration can fill late', () => {
  const html = bannersHTML([MOVIE, SERIES]);
  assert.match(html, /<img[^>]+data-art="31"/);
  assert.match(html, /<img[^>]+data-art="32"/);
  assert.match(html, /view-card-media/);
});

test('the fetch view gets a corner Fetch button carrying the rows fetch action', () => {
  const html = bannersHTML([MOVIE, SERIES], { actions: 'fetch' });
  assert.match(html, /data-action="fetch-title" data-id="31"/, 'movie uses the same handler id the rows list uses');
  assert.match(html, /data-action="fetch-title" data-id="32"/);
  assert.match(html, /view-card-fetch/);
});

test('the library view (no actions) gets no fetch buttons', () => {
  const html = bannersHTML([MOVIE, SERIES]);
  assert.doesNotMatch(html, /fetch-title/);
  assert.doesNotMatch(html, /view-card-fetch/);
});

test('a complete title gets no fetch button even in the fetch view', () => {
  const html = bannersHTML([COMPLETE], { actions: 'fetch' });
  assert.doesNotMatch(html, /fetch-title/);
  assert.match(html, /Amber Static/, 'the card still renders');
});

test('hydrateBanners prefers the backdrop over the poster', async () => {
  stubArt([
    { name: 'poster.jpg', label: 'Poster' },
    { name: 'fanart.jpg', label: 'Backdrop' },
  ]);
  const img = { dataset: { art: '41' }, isConnected: true, closest: () => null };
  const root = { querySelectorAll: () => [img] };
  await hydrateBanners(root, [{ id: 41, name: 'Wide Angle' }]);
  assert.equal(img.dataset.src, '/api/media/41/art?name=fanart.jpg', 'backdrop wins over poster');
});

test('hydrateBanners falls back to the poster when there is no backdrop', async () => {
  stubArt([{ name: 'poster.jpg', label: 'Poster' }]);
  const img = { dataset: { art: '42' }, isConnected: true, closest: () => null };
  const root = { querySelectorAll: () => [img] };
  await hydrateBanners(root, [{ id: 42, name: 'Static' }]);
  assert.equal(img.dataset.src, '/api/media/42/art?name=poster.jpg');
});

test('hydrateBanners swaps in the fallback tile when the title has no art', async () => {
  stubArt([]);
  const media = { innerHTML: '' };
  const img = {
    dataset: { art: '43' },
    isConnected: true,
    closest: (sel) => (sel === '.view-card-media' ? media : null),
  };
  const root = { querySelectorAll: () => [img] };
  await hydrateBanners(root, [{ id: 43, name: 'Neon Causeway' }]);
  assert.match(media.innerHTML, /view-card-tile/, 'fallback tile markup lands in the media slot');
  assert.match(media.innerHTML, /NC/, 'initials of the name');
});

test('hydrateBanners leaves a card alone once its screen is gone', async () => {
  stubArt([{ name: 'fanart.jpg', label: 'Backdrop' }]);
  const img = { dataset: { art: '44' }, isConnected: false, closest: () => null };
  const root = { querySelectorAll: () => [img] };
  await hydrateBanners(root, [{ id: 44, name: 'Static' }]);
  assert.equal(img.dataset.src, undefined, 'no data-src on a detached card');
});
