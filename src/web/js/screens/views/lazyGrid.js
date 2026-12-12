// Per-screen bookkeeping for lazy art grids (library, missing, every view
// that renders cards): one disconnect for the live observer, one render
// sequence so late art from a replaced render is dropped instead of
// revealing stale cards. One instance per screen, created at module level.

import { observeLazy } from './kit.js';

export function createLazyGrid() {
  let off = null;
  let seq = 0;
  return {
    // Call at the top of each render, before building markup: drops the
    // previous observer (if any) and returns the stamp for this render.
    begin() {
      off?.();
      off = null;
      return ++seq;
    },
    // Call right after rendering the markup, before hydration starts: install
    // the reveal observer only if this render is still the latest one and the
    // screen is still alive.
    settle(stamp, container, alive) {
      if (stamp !== seq || !alive) return;
      off = observeLazy(container);
    },
    // Call on unmount or when the view switches away: drop the observer and
    // invalidate any in-flight settle.
    stop() {
      off?.();
      off = null;
      seq++;
    },
  };
}
