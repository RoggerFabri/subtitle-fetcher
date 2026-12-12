import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { THEMES, THEME_KEY, resolveTheme, readPref, writePref } from '../../src/web/js/theme.js';
import { appearanceHTML } from '../../src/web/js/screens/settingsAppearance.js';

test('every theme carries a swatch, and the Appearance section renders them all', () => {
  // The Settings screen renders one swatch per theme; a missing swatch threw
  // and blanked the whole screen (router swallows the error).
  for (const t of THEMES) {
    for (const key of ['bg', 'surface', 'text', 'caption']) {
      assert.ok(t.swatch?.[key], `${t.id} swatch.${key}`);
    }
  }
  const html = appearanceHTML();
  for (const t of THEMES) assert.ok(html.includes(t.label), `${t.id} label`);
});

const WEB = new URL('../../src/web/', import.meta.url);

test('theme list: ids, labels and the one note', () => {
  assert.deepEqual(THEMES.map(t => [t.id, t.label]), [
    ['system', 'Match my device'],
    ['cinema', 'Cinema'],
    ['ink', 'Ink'],
    ['black', 'Black'],
    ['daylight', 'Daylight'],
    ['contrast', 'High contrast'],
  ]);
  assert.equal(THEMES.find(t => t.id === 'black').note, 'Saves battery on OLED phones.');
  assert.equal(THEMES.find(t => t.id === 'system').kind, null);
});

test('resolveTheme', () => {
  assert.equal(resolveTheme(null, true), 'cinema');
  assert.equal(resolveTheme(null, false), 'daylight');
  assert.equal(resolveTheme('system', false), 'daylight');
  assert.equal(resolveTheme('system', true), 'cinema');
  assert.equal(resolveTheme('bogus', true), 'cinema');
  assert.equal(resolveTheme('ink', false), 'ink');
  // A concrete choice ignores the device setting.
  assert.equal(resolveTheme('daylight', true), 'daylight');
});

test('readPref defaults, and survives a throwing storage', () => {
  assert.equal(readPref({ getItem: () => null }), 'system');
  assert.equal(readPref({ getItem: () => 'ink' }), 'ink');
  assert.equal(readPref({ getItem: () => 'bogus' }), 'system');
  const blocked = { getItem() { throw new Error('storage blocked'); } };
  assert.equal(readPref(blocked), 'system');
});

test('writePref round-trips through readPref', () => {
  const store = new Map();
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  writePref(storage, 'black');
  assert.equal(store.get(THEME_KEY), 'black');
  assert.equal(readPref(storage), 'black');
});

test('themes.css has a block per concrete theme, cinema excepted', () => {
  const css = fs.readFileSync(new URL('css/themes.css', WEB), 'utf8');
  for (const t of THEMES) {
    if (t.id === 'system' || t.id === 'cinema') continue;
    assert.ok(css.includes(`:root[data-theme="${t.id}"]`), `themes.css missing ${t.id}`);
  }
  assert.ok(!css.includes('data-theme="cinema"'), 'cinema is the :root default in tokens.css');
  assert.ok(!css.includes('data-theme="system"'), 'system resolves in js, not css');
});

test('theme-boot.js resolves exactly like resolveTheme', () => {
  const boot = fs.readFileSync(new URL('js/theme-boot.js', WEB), 'utf8');
  const run = (getItem, dark) => {
    const meta = { content: '' };
    const sandbox = {
      localStorage: { getItem },
      matchMedia: () => ({ matches: dark }),
      document: {
        documentElement: { dataset: {} },
        querySelector: (sel) => (sel === 'meta[name="theme-color"]' ? meta : null),
      },
    };
    vm.runInNewContext(boot, sandbox);
    return sandbox.document.documentElement.dataset.theme;
  };
  for (const t of THEMES) {
    for (const dark of [true, false]) {
      const meta = { content: '' };
      const sandbox = {
        localStorage: { getItem: () => t.id },
        matchMedia: () => ({ matches: dark }),
        document: {
          documentElement: { dataset: {} },
          querySelector: (sel) => (sel === 'meta[name="theme-color"]' ? meta : null),
        },
      };
      vm.runInNewContext(boot, sandbox);
      const resolved = resolveTheme(t.id, dark);
      assert.equal(sandbox.document.documentElement.dataset.theme, resolved,
        `boot vs resolveTheme for stored ${t.id}, dark=${dark}`);
      // Boot also corrects theme-color, so the chrome is never the wrong hue.
      assert.equal(meta.content, THEMES.find((x) => x.id === resolved).meta,
        `theme-color for stored ${t.id}, dark=${dark}`);
    }
  }
  // No choice yet, and a storage that refuses: both behave as 'system'.
  for (const dark of [true, false]) {
    assert.equal(run(() => null, dark), resolveTheme(null, dark));
    assert.equal(run(() => { throw new Error('blocked'); }, dark), resolveTheme(null, dark));
  }
});
