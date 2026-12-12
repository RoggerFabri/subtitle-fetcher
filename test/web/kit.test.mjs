import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artURL, fallbackTile, observeLazy } from '../../src/web/js/screens/views/kit.js';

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

test('observeLazy reveals images on intersection and stops after disconnect', () => {
  let instance = null;
  globalThis.IntersectionObserver = class {
    constructor(cb) { instance = this; this.cb = cb; this.observed = []; this.disconnected = false; }
    observe(el) { this.observed.push(el); }
    unobserve(el) { this.observed = this.observed.filter(e => e !== el); }
    disconnect() { this.disconnected = true; this.observed = []; }
    fire(entries) { this.cb(entries, this); }
  };

  const card = { classList: { add(c) { card.classes.add(c); } }, classes: new Set() };
  const img = {
    dataset: { src: '/api/media/7/art?name=poster.jpg' },
    removeAttribute() { delete img.dataset.src; },
    closest() { return card; },
  };
  const root = { querySelectorAll: () => [img] };

  const disconnect = observeLazy(root);
  assert.deepEqual(instance.observed, [img], 'the img is observed');

  instance.fire([{ target: img, isIntersecting: true }]);
  assert.equal(img.src, '/api/media/7/art?name=poster.jpg');
  assert.equal(img.dataset.src, undefined, 'data-src consumed');
  assert.ok(card.classes.has('is-in'), 'card marked revealed');

  disconnect();
  assert.equal(instance.disconnected, true);
  assert.deepEqual(instance.observed, []);

  // A late callback after disconnect must not touch the image again.
  img.src = undefined;
  instance.fire([{ target: img, isIntersecting: true }]);
  assert.equal(img.src, undefined, 'no reveal after disconnect');
});
