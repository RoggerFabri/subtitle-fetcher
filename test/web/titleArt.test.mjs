import { test } from 'node:test';
import assert from 'node:assert/strict';
import { state } from '../../src/web/js/state.js';

// The Title view's folder-art fallback runs through openTitle → render →
// loadFolderArt, so these tests drive the real flow: the DOM stub pattern
// titleRow.test.mjs uses, extended with per-id elements that record innerHTML
// and a fetch stub with canned routes.
const els = new Map();
function fakeEl(id) {
  if (!els.has(id)) {
    els.set(id, {
      id, innerHTML: '', hidden: false, open: false, dataset: {},
      addEventListener() {}, removeEventListener() {}, focus() {}, close() {},
      querySelector: () => null, querySelectorAll: () => [],
    });
  }
  return els.get(id);
}
globalThis.document = {
  getElementById: (id) => fakeEl(id),
  addEventListener() {}, removeEventListener() {},
  querySelector: () => null,
  body: { classList: { add() {}, remove() {} } },
};
globalThis.window = globalThis;
globalThis.matchMedia = () => ({ matches: true });

const { openTitle, closeTitleView } = await import('../../src/web/js/screens/title.js');

const SERIES = { id: 7, type: 'series', name: 'Show', has_nfo: false, total_count: 1, subtitles_count: 0 };
const FILE = { id: 3, name: 'Show.S01E01.mkv', season: 1, episode: 1, has_subtitle: false, subtitle_name: '' };

const okJson = (body) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
const tick = () => new Promise((r) => setTimeout(r, 0));
const panel = () => els.get('title-panel');

// Routes matched in order; anything unmatched is a test bug, not a silent [].
function stubFetch(routes) {
  globalThis.fetch = (url) => {
    for (const [match, handler] of routes) {
      if (url.includes(match)) return handler(url);
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

test.beforeEach(() => {
  state.media = [SERIES];
  state.filesById.clear();
});
test.afterEach(() => closeTitleView());

test('no NFO: the art slot shimmers while the list is in flight, then shows the folder art', async () => {
  let release;
  stubFetch([
    ['/art?list=1', () => new Promise((r) => { release = r; })],
    ['/files', () => okJson([FILE])],
  ]);
  openTitle(SERIES.id);
  await tick();
  assert.match(panel().innerHTML, /tv-art-loading/, 'shimmer band while the art list is pending');
  assert.doesNotMatch(panel().innerHTML, /class="tv-art"/, 'no frame yet');
  release({ ok: true, json: () => Promise.resolve({ items: [{ name: 'poster.jpg', label: 'Poster' }] }) });
  await tick(); await tick();
  assert.match(panel().innerHTML, /class="tv-art"/);
  assert.match(panel().innerHTML, /src="\/api\/media\/7\/art\?name=poster\.jpg"/);
  assert.match(panel().innerHTML, /alt="Poster"/);
  assert.doesNotMatch(panel().innerHTML, /tv-art-loading/, 'shimmer gone once the art is in');
});

test('NFO response without art still shows the folder art', async () => {
  state.media = [{ ...SERIES, has_nfo: true }];
  stubFetch([
    ['/nfo', () => okJson({ data: null, art: [], raw: '<tvshow/>' })],
    ['/art?list=1', () => okJson({ items: [{ name: 'banner.jpg', label: 'Banner' }] })],
    ['/files', () => okJson([FILE])],
  ]);
  openTitle(SERIES.id);
  await tick(); await tick();
  const html = panel().innerHTML;
  assert.match(html, /src="\/api\/media\/7\/art\?name=banner\.jpg"/);
  assert.doesNotMatch(html, /tv-art-loading/);
});

test('NFO 404 falls back to the folder art', async () => {
  state.media = [{ ...SERIES, has_nfo: true }];
  stubFetch([
    ['/nfo', () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: 'no NFO' }) })],
    ['/art?list=1', () => okJson({ items: [{ name: 'poster.jpg', label: 'Poster' }] })],
    ['/files', () => okJson([FILE])],
  ]);
  openTitle(SERIES.id);
  await tick(); await tick();
  const html = panel().innerHTML;
  assert.match(html, /Couldn&#39;t load the details|Couldn't load the details/, 'the NFO error still shows');
  assert.match(html, /src="\/api\/media\/7\/art\?name=poster\.jpg"/);
});

test('NFO art stays authoritative; the folder list is not fetched', async () => {
  state.media = [{ ...SERIES, has_nfo: true }];
  let listFetched = false;
  stubFetch([
    ['/nfo', () => okJson({ data: null, art: [{ name: 'nfo-poster.jpg', label: 'Poster' }], raw: '' })],
    ['/art?list=1', () => { listFetched = true; return okJson({ items: [] }); }],
    ['/files', () => okJson([FILE])],
  ]);
  openTitle(SERIES.id);
  await tick(); await tick();
  const html = panel().innerHTML;
  assert.match(html, /src="\/api\/media\/7\/art\?name=nfo-poster\.jpg"/);
  assert.equal(listFetched, false, 'no fallback fetch when the NFO carries art');
});

test('empty art list leaves no frame at all', async () => {
  stubFetch([
    ['/art?list=1', () => okJson({ items: [] })],
    ['/files', () => okJson([FILE])],
  ]);
  openTitle(SERIES.id);
  await tick(); await tick();
  assert.doesNotMatch(panel().innerHTML, /tv-art/, 'no frame, no shimmer, nothing');
});
