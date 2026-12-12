import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VIEWS, VIEW_KEY, viewSwitcherHTML, bindViewSwitcher, currentView, saveView }
  from '../../src/web/js/components/viewSwitcher.js';

// A storage stub like the one theme.test.mjs uses: a Map behind getItem/setItem.
function fakeStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    store,
  };
}

// A minimal radiogroup root: enough of the DOM for bindViewSwitcher's
// delegated click/keydown and its aria-checked sweep. The component reads and
// writes globalThis.localStorage, so tests swap that global per test.
function fakeRoot() {
  const listeners = {};
  const buttons = VIEWS.map((v) => ({
    dataset: { view: v },
    attrs: { 'aria-checked': 'false', tabindex: '-1' },
    focused: false,
    setAttribute(k, val) { this.attrs[k] = String(val); },
    getAttribute(k) { return this.attrs[k]; },
    focus() { this.focused = true; },
  }));
  buttons[VIEWS.indexOf('rows')].attrs['aria-checked'] = 'true';
  buttons[VIEWS.indexOf('rows')].attrs.tabindex = '0';
  return {
    buttons,
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
    removeEventListener() {},
    querySelectorAll(sel) { return sel === '[data-view]' ? buttons : []; },
    fire(type, view, extra = {}) {
      // Keys fire from a focused radio; clicks may come from anywhere inside.
      const target = { closest: (s) => (s === '[data-view]' ? { dataset: { view: view ?? 'rows' } } : null) };
      for (const fn of listeners[type] ?? []) fn({ target, button: 0, preventDefault() {}, ...extra });
    },
  };
}

test('VIEWS is the four documented views and the storage key is library.view', () => {
  assert.deepEqual(VIEWS, ['rows', 'banners', 'posters', 'overview']);
  assert.equal(VIEW_KEY, 'library.view');
});

test('currentView falls back to rows for missing, stale or invalid values', () => {
  // Review Focus pin: a stale/invalid library.view never blanks the screen.
  assert.equal(currentView(fakeStorage()), 'rows');
  assert.equal(currentView(fakeStorage({ 'library.view': 'carousel' })), 'rows');
  assert.equal(currentView(fakeStorage({ 'library.view': '' })), 'rows');
  assert.equal(currentView(fakeStorage({ 'library.view': 'POSTERS' })), 'rows');
  const blocked = { getItem() { throw new Error('storage blocked'); } };
  assert.equal(currentView(blocked), 'rows');
});

test('currentView returns a stored valid view', () => {
  assert.equal(currentView(fakeStorage({ 'library.view': 'posters' })), 'posters');
});

test('saveView writes only valid views and currentView reads them back', () => {
  const storage = fakeStorage();
  saveView('banners', storage);
  assert.equal(storage.store.get(VIEW_KEY), 'banners');
  assert.equal(currentView(storage), 'banners');
  saveView('nope', storage);
  assert.equal(storage.store.get(VIEW_KEY), 'banners', 'invalid write refused');
  const blocked = { setItem() { throw new Error('blocked'); } };
  saveView('rows', blocked); // must not throw
});

test('viewSwitcherHTML is a radiogroup with one checked radio per view', () => {
  const html = viewSwitcherHTML('posters');
  assert.match(html, /role="radiogroup"/);
  // One <button> per view, each a radio; exactly one checked.
  const buttons = html.match(/<button[^>]*>/g) || [];
  assert.equal(buttons.length, VIEWS.length);
  for (const b of buttons) assert.match(b, /role="radio"/);
  for (const v of VIEWS) {
    assert.ok(buttons.some(b => b.includes(`data-view="${v}"`)), v);
  }
  assert.equal((html.match(/aria-checked="true"/g) || []).length, 1);
  const checked = buttons.find(b => b.includes('aria-checked="true"'));
  assert.ok(checked.includes('data-view="posters"'));
  // An unknown current falls back to rows, never to no checked radio.
  const stale = viewSwitcherHTML('carousel');
  const staleChecked = (stale.match(/<button[^>]*>/g) || []).find(b => b.includes('aria-checked="true"'));
  assert.ok(staleChecked.includes('data-view="rows"'));
});

test('clicking a radio saves the view and calls onChange (the re-render hook)', () => {
  const storage = fakeStorage();
  globalThis.localStorage = storage;
  const root = fakeRoot();
  const seen = [];
  bindViewSwitcher(root, (view) => seen.push(view));
  root.fire('click', 'posters');
  assert.deepEqual(seen, ['posters']);
  assert.equal(storage.store.get(VIEW_KEY), 'posters');
  // The sweep moves aria-checked and the roving tabindex to the new radio.
  const byView = Object.fromEntries(root.buttons.map((b) => [b.dataset.view, b]));
  assert.equal(byView.posters.attrs['aria-checked'], 'true');
  assert.equal(byView.posters.attrs.tabindex, '0');
  assert.equal(byView.rows.attrs['aria-checked'], 'false');
  assert.equal(byView.rows.attrs.tabindex, '-1');
  // Clicking the already-selected radio changes nothing.
  root.fire('click', 'posters');
  assert.deepEqual(seen, ['posters']);
  // An invalid value is ignored, not saved.
  root.fire('click', 'carousel');
  assert.deepEqual(seen, ['posters']);
  assert.equal(storage.store.get(VIEW_KEY), 'posters');
});

test('arrow keys move the selection like a radiogroup', () => {
  const storage = fakeStorage();
  globalThis.localStorage = storage;
  const root = fakeRoot();
  const seen = [];
  bindViewSwitcher(root, (view) => seen.push(view));
  root.fire('keydown', null, { key: 'ArrowRight' });
  assert.deepEqual(seen, ['banners']);
  root.fire('keydown', null, { key: 'ArrowLeft' });
  assert.deepEqual(seen, ['banners', 'rows']);
  // Wraps at the ends.
  root.fire('keydown', null, { key: 'ArrowLeft' });
  assert.deepEqual(seen, ['banners', 'rows', 'overview']);
  root.fire('keydown', null, { key: 'ArrowDown' });
  assert.deepEqual(seen, ['banners', 'rows', 'overview', 'rows']);
  assert.equal(storage.store.get(VIEW_KEY), 'rows');
  // The moved-to radio takes focus.
  assert.ok(root.buttons[VIEWS.indexOf('rows')].focused);
});