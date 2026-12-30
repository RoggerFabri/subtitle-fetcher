import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artURL, fallbackTile, hydrateCovers, observeLazy, pumpArt } from '../../src/web/js/screens/views/kit.js';

// fetch stub: counts calls, resolves with a canned {items:[...]} body.
function stubFetch(items) {
  const calls = [];
  globalThis.fetch = (url) => {
    calls.push(url);
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ items }) });
  };
  return calls;
}

const POSTER = { name: 'poster.jpg', label: 'Poster' };
const BACKDROP = { name: 'fanart.jpg', label: 'Backdrop' };

test('artURL picks the poster when prefer is poster', async () => {
  const calls = stubFetch([POSTER, BACKDROP]);
  const url = await artURL(101, 'poster');
  assert.equal(url, '/api/media/101/art?name=poster.jpg');
  assert.deepEqual(calls, ['/api/media/101/art?list=1']);
});

test('artURL prefers the backdrop when asked, never raw fanart strings', async () => {
  stubFetch([POSTER, BACKDROP]);
  const url = await artURL(102, 'backdrop');
  assert.equal(url, '/api/media/102/art?name=fanart.jpg');
});

test('artURL falls back to the poster when no backdrop exists', async () => {
  stubFetch([POSTER]);
  const url = await artURL(103, 'backdrop');
  assert.equal(url, '/api/media/103/art?name=poster.jpg');
});

const SEASON1 = { name: 'season01-poster.jpg', label: 'Season 1 Poster' };
const SEASON2 = { name: 'season02-poster.jpg', label: 'Season 2 Poster' };

test('artURL falls back to the lowest-numbered season poster', async () => {
  // Season folders often ship only season01-poster.jpg & friends.
  stubFetch([SEASON2, SEASON1]);
  assert.equal(await artURL(108, 'poster'), '/api/media/108/art?name=season01-poster.jpg');
});

test('artURL prefers a real Poster over season posters', async () => {
  stubFetch([SEASON1, POSTER, BACKDROP]);
  assert.equal(await artURL(109, 'poster'), '/api/media/109/art?name=poster.jpg');
  assert.equal(await artURL(109, 'backdrop'), '/api/media/109/art?name=fanart.jpg');
});

test('the backdrop chain ends in the season poster fallback', async () => {
  stubFetch([SEASON1]);
  assert.equal(await artURL(110, 'backdrop'), '/api/media/110/art?name=season01-poster.jpg');
});

test('artURL returns null on an empty list', async () => {
  stubFetch([]);
  assert.equal(await artURL(104, 'poster'), null);
});

test('artURL returns null when the request fails', async () => {
  globalThis.fetch = () => Promise.reject(new Error('offline'));
  assert.equal(await artURL(105, 'poster'), null);
});

test('artURL caches: a repeat call fetches nothing', async () => {
  const calls = stubFetch([POSTER, BACKDROP]);
  const first = await artURL(106, 'poster');
  const second = await artURL(106, 'poster');
  assert.equal(first, second);
  assert.equal(calls.length, 1);
});

test('artURL cache respects prefer: poster then backdrop for the same mediaId', async () => {
  const calls = stubFetch([POSTER, BACKDROP]);
  const poster = await artURL(107, 'poster');
  const backdrop = await artURL(107, 'backdrop');
  assert.equal(poster, '/api/media/107/art?name=poster.jpg');
  assert.equal(backdrop, '/api/media/107/art?name=fanart.jpg');
  assert.notEqual(poster, backdrop, 'second prefer must not return the first pick');
  assert.deepEqual(calls, ['/api/media/107/art?list=1'], 'still one request for both views');
});

test('fallbackTile shows initials and a stable per-name hue', () => {
  const html = fallbackTile('Cold Case Garden');
  assert.match(html, /CC/);
  const hueOf = (s) => Number(s.match(/--tile-hue:\s*(\d+)/)[1]);
  const hueA = hueOf(fallbackTile('Cold Case Garden'));
  assert.equal(hueA, hueOf(fallbackTile('Cold Case Garden')), 'same name, same hue');
  assert.notEqual(hueA, hueOf(fallbackTile('Some Other Title')), 'different name, different hue');
  assert.ok(hueA >= 0 && hueA < 360);
});

const initialsOf = (name) => fallbackTile(name).match(/>([^<]*)</)[1];

test('fallbackTile initials ignore the year suffix and punctuation', () => {
  const cases = {
    'Dreams (2019)': 'D',
    'Dreams(2019)': 'D',
    'Cold Case (2019)': 'CC',
    '(500) Days of Summer (2009)': '5D',
    'Fast & Furious (2009)': 'FF',
    '1917 (2019)': '1',
    'Élite (2018)': 'É',
    '  Dreams   (2019)  ': 'D',
    'the matrix (1999)': 'TM',
    'Lord of the Rings (2001)': 'LO',
    "'Salem's Lot (1979)": 'SL',
    '[REC] (2007)': 'R',
    '千と千尋の神隠し (2001)': '千',
  };
  for (const [name, want] of Object.entries(cases)) assert.equal(initialsOf(name), want, name);
});

test('fallbackTile drops only a trailing year in parentheses', () => {
  const cases = {
    'Blade Runner 2049 (2017)': 'BR',
    'Apollo 13 (1995)': 'A1',
    '2012 (2009)': '2',
    'Dreams 2019': 'D2',
    'Dreams (Uncut)': 'DU',
    'Dreams (2019) Extended': 'D2',
    '(2019)': '2',
  };
  for (const [name, want] of Object.entries(cases)) assert.equal(initialsOf(name), want, name);
});

test('fallbackTile renders an empty tile when the name has no letter or digit', () => {
  for (const name of [undefined, null, '', '   ', '???', '... (2020)']) {
    assert.equal(initialsOf(name), '', String(name));
  }
});

test('fallbackTile never lets markup from a name through', () => {
  assert.equal(initialsOf('<img src=x> "quoted" (2019)'), 'IS');
});

test('fallbackTile keeps remakes apart: same initials, different hue', () => {
  const hueOf = (name) => fallbackTile(name).match(/--tile-hue:(\d+)/)[1];
  assert.equal(initialsOf('Dreams (2019)'), initialsOf('Dreams (2024)'));
  assert.notEqual(hueOf('Dreams (2019)'), hueOf('Dreams (2024)'));
});

// Cover slot stub; hydrateCovers is fire-and-forget, so settle its promises.
async function hydrateCover(id, items, isConnected = true) {
  stubFetch(items);
  globalThis.Image = class {};
  const tile = { dataset: { cover: String(id) }, isConnected, child: 'fallback', replaceChildren(el) { this.child = el; } };
  hydrateCovers({ querySelectorAll: () => [tile] });
  await new Promise(resolve => setImmediate(resolve));
  return tile.child;
}

test('hydrateCovers replaces the fallback tile with the poster', async () => {
  const img = await hydrateCover(301, [BACKDROP, POSTER]);
  assert.equal(img.src, '/api/media/301/art?name=poster.jpg');
  assert.equal(img.alt, '');
});

test('hydrateCovers keeps the fallback tile without a poster or once the row is gone', async () => {
  assert.equal(await hydrateCover(302, []), 'fallback', 'no art');
  assert.equal(await hydrateCover(303, [BACKDROP]), 'fallback', 'backdrop only');
  assert.equal(await hydrateCover(304, [POSTER], false), 'fallback', 'detached row');
});

// IntersectionObserver stub: records observed elements, lets a test fire entries.
function stubIntersectionObserver() {
  let instance = null;
  globalThis.IntersectionObserver = class {
    constructor(cb) { instance = this; this.cb = cb; this.observed = []; this.disconnected = false; }
    observe(el) { this.observed.push(el); }
    unobserve(el) { this.observed = this.observed.filter(e => e !== el); }
    disconnect() { this.disconnected = true; this.observed = []; }
    fire(entries) { this.cb(entries, this); }
  };
  return () => instance;
}

// img stub with one-shot 'load'/'error' capture, so a test can fire them
// explicitly. isConnected defaults true; a test flips it for the replaced-card
// path.
function stubImg(dataset, opts = {}) {
  const listeners = {};
  return {
    dataset,
    complete: opts.complete ?? false,
    isConnected: opts.isConnected ?? true,
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    fire(type) { for (const fn of listeners[type] || []) fn(); },
    closest() { return opts.card; },
  };
}

test('observeLazy reveals only after the image loads, and stops after disconnect', () => {
  const getInstance = stubIntersectionObserver();
  const card = { classList: { add(c) { card.classes.add(c); }, remove(c) { card.classes.delete(c); } }, classes: new Set() };
  const img = stubImg({ src: '/api/media/7/art?name=poster.jpg' }, { card });
  const root = { querySelectorAll: () => [img] };

  const disconnect = observeLazy(root);
  assert.deepEqual(getInstance().observed, [img], 'the img is observed');

  getInstance().fire([{ target: img, isIntersecting: true }]);
  assert.equal(img.src, '/api/media/7/art?name=poster.jpg', 'intersection swaps the src');
  assert.equal(img.dataset.src, undefined, 'data-src consumed');
  assert.ok(!card.classes.has('is-in'), 'no reveal before the image loads');
  assert.ok(card.classes.has('is-loading'), 'card marked loading while the art is on its way');

  img.fire('load');
  assert.ok(card.classes.has('is-in'), 'card marked revealed once the load fires');
  assert.ok(!card.classes.has('is-loading'), 'loading ends when the card reveals');
  img.fire('load');
  assert.ok(card.classes.has('is-in'), 'load listener is one-shot');

  disconnect();

  assert.equal(getInstance().disconnected, true);
  assert.deepEqual(getInstance().observed, []);

  // A late callback after disconnect must not touch the image again.
  img.src = undefined;
  getInstance().fire([{ target: img, isIntersecting: true }]);
  assert.equal(img.src, undefined, 'no reveal after disconnect');
});

test('first-open path: an art-only img that scrolls into view starts when data-src lands later', () => {
  const getInstance = stubIntersectionObserver();
  const card = { classList: { add(c) { card.classes.add(c); }, remove(c) { card.classes.delete(c); } }, classes: new Set() };
  // Rendered card: data-art present from markup, data-src only once the art
  // list resolves (the cold-cache first-open order).
  const img = stubImg({ art: '42' }, { card });
  const root = { querySelectorAll: () => [img] };

  observeLazy(root);
  assert.deepEqual(getInstance().observed, [img], 'art-only imgs are observed from first paint');

  // Scrolls into view while the art list is still out: nothing to start yet.
  getInstance().fire([{ target: img, isIntersecting: true }]);
  assert.equal(img.src, undefined, 'no src until the art list resolves');
  assert.ok(!card.classes.has('is-loading'), 'nothing to shimmer before there is art');

  // Hydration lands the URL; pumpArt must start it at once instead of
  // waiting for the rest of the grid (the bug: no shimmer on first open).
  img.dataset.src = '/api/media/42/art?name=poster.jpg';
  pumpArt(img);
  assert.equal(img.src, '/api/media/42/art?name=poster.jpg', 'pumpArt swaps the src');
  assert.equal(img.dataset.src, undefined, 'data-src consumed');
  assert.ok(card.classes.has('is-loading'), 'shimmer from the moment src is assigned');
  assert.ok(!card.classes.has('is-in'), 'not revealed until the image loads');

  img.fire('load');
  assert.ok(card.classes.has('is-in'), 'reveals once the load fires');
  assert.ok(!card.classes.has('is-loading'), 'loading ends when the card reveals');
});

test('pumpArt keeps off-screen art lazy until it scrolls into view', () => {
  const getInstance = stubIntersectionObserver();
  const card = { classList: { add(c) { card.classes.add(c); }, remove(c) { card.classes.delete(c); } }, classes: new Set() };
  const img = stubImg({ art: '43' }, { card });
  observeLazy({ querySelectorAll: () => [img] });
  // No isIntersecting entry fired: the card is below the fold.

  img.dataset.src = '/api/media/43/art?name=poster.jpg';
  pumpArt(img);
  assert.equal(img.src, undefined, 'off-screen art keeps its src unassigned');
  assert.ok(!card.classes.has('is-loading'), 'off-screen cards never shimmer');

  // Scrolling into view starts it through the observer.
  getInstance().fire([{ target: img, isIntersecting: true }]);
  assert.equal(img.src, '/api/media/43/art?name=poster.jpg');
  assert.ok(card.classes.has('is-loading'));
});

test('pumpArt no-ops once the img scrolled back out of view', () => {
  const getInstance = stubIntersectionObserver();
  const card = { classList: { add(c) { card.classes.add(c); }, remove(c) { card.classes.delete(c); } }, classes: new Set() };
  const img = stubImg({ art: '45' }, { card });
  observeLazy({ querySelectorAll: () => [img] });

  getInstance().fire([{ target: img, isIntersecting: true }]);  // enters, still art-less
  getInstance().fire([{ target: img, isIntersecting: false }]); // scrolls away again
  img.dataset.src = '/api/media/45/art?name=poster.jpg';
  pumpArt(img);
  assert.equal(img.src, undefined, 'art that left the viewport stays lazy');
  assert.ok(!card.classes.has('is-loading'));
});

test('pumpArt no-ops for an img replaced out of the DOM (fallback tile)', () => {
  const getInstance = stubIntersectionObserver();
  const card = { classList: { add(c) { card.classes.add(c); }, remove(c) { card.classes.delete(c); } }, classes: new Set() };
  const img = stubImg({ art: '44' }, { card });
  observeLazy({ querySelectorAll: () => [img] });
  getInstance().fire([{ target: img, isIntersecting: true }]);
  img.isConnected = false; // the media slot swapped in a fallback tile
  img.dataset.src = '/api/media/44/art?name=poster.jpg';
  pumpArt(img);
  assert.equal(img.src, undefined, 'a detached img never starts');
  assert.ok(!card.classes.has('is-loading'));
});

test('observeLazy stops the shimmer when the image errors', () => {
  const getInstance = stubIntersectionObserver();
  const card = { classList: { add(c) { card.classes.add(c); }, remove(c) { card.classes.delete(c); } }, classes: new Set() };
  const img = stubImg({ src: '/api/media/9/art?name=poster.jpg' }, { card });
  const root = { querySelectorAll: () => [img] };

  observeLazy(root);
  getInstance().fire([{ target: img, isIntersecting: true }]);
  assert.ok(card.classes.has('is-loading'), 'card marked loading while the art is on its way');

  img.fire('error');
  assert.ok(!card.classes.has('is-loading'), 'shimmer stops when the art fails');
  assert.ok(!card.classes.has('is-in'), 'a broken image never reveals');
});

test('observeLazy reveals immediately when the image is already complete', () => {
  const getInstance = stubIntersectionObserver();
  const card = { classList: { add(c) { card.classes.add(c); }, remove(c) { card.classes.delete(c); } }, classes: new Set() };
  const img = stubImg({ src: '/api/media/8/art?name=fanart.jpg' }, { card, complete: true });
  const root = { querySelectorAll: () => [img] };

  observeLazy(root);
  getInstance().fire([{ target: img, isIntersecting: true }]);
  assert.ok(card.classes.has('is-in'), 'warm cache reveals without waiting for load');
  assert.ok(!card.classes.has('is-loading'), 'warm cache never lingers in loading');
  assert.equal(img.dataset.src, undefined);
});
