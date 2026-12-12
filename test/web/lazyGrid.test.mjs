import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLazyGrid } from '../../src/web/js/screens/views/lazyGrid.js';

// Minimal IntersectionObserver stub: records observe/disconnect so the test
// can tell which render owns the live observer.
function stubObserver() {
  const state = { observed: [], disconnected: 0 };
  globalThis.IntersectionObserver = class {
    constructor(cb) { this.cb = cb; }
    observe(img) { state.observed.push(img); }
    disconnect() { state.disconnected++; }
  };
  return state;
}

test('begin disconnects the previous observer and hands out a fresh stamp', () => {
  const state = stubObserver();
  const grid = createLazyGrid();
  const s1 = grid.begin();
  grid.settle(s1, { querySelectorAll: () => [{ dataset: { src: 'a' } }] }, true);
  assert.equal(state.observed.length, 1, 'first render installed its observer');
  const s2 = grid.begin();
  assert.notEqual(s1, s2, 'stamps differ per render');
  assert.equal(state.disconnected, 1, 'the replaced render is disconnected');
});

test('settle observes art-only cards from first paint, before any src exists', () => {
  const state = stubObserver();
  const grid = createLazyGrid();
  // Markup-only card: data-art present, data-src still out (art list pending).
  const artOnly = { dataset: { art: '7' } };
  const s = grid.begin();
  grid.settle(s, { querySelectorAll: () => [artOnly] }, true);
  assert.deepEqual(state.observed, [artOnly], 'the observer tracks the card before hydration fills it');
});

test('settle drops art from a stale render or a dead screen', () => {
  const state = stubObserver();
  const grid = createLazyGrid();
  const s1 = grid.begin();
  grid.begin(); // s1 is now stale
  const imgs = () => [{ dataset: { src: 'x' } }];
  grid.settle(s1, { querySelectorAll: imgs }, true);
  grid.settle(grid.begin(), { querySelectorAll: imgs }, false);
  assert.equal(state.observed.length, 0, 'neither stale nor dead-screen art is revealed');
});

test('stop disconnects the live observer and invalidates an in-flight settle', () => {
  const state = stubObserver();
  const grid = createLazyGrid();
  const s1 = grid.begin();
  grid.settle(s1, { querySelectorAll: () => [{ dataset: { src: 'x' } }] }, true);
  assert.equal(state.observed.length, 1, 'the render installed its observer');
  grid.stop();
  assert.equal(state.disconnected, 1, 'stop dropped the observer');
  grid.settle(s1, { querySelectorAll: () => [{ dataset: { src: 'y' } }] }, true);
  assert.equal(state.observed.length, 1, 'the settle that landed for the old stamp is dropped');
  assert.equal(state.disconnected, 1, 'and it installed no new observer');
});
