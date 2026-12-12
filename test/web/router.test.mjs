import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHash, nextRoute } from '../../src/web/js/router.js';

test('empty and unknown hashes go to missing', () => {
  for (const h of ['', '#', '#/', '#/nope', '#/missing']) {
    assert.deepEqual(parseHash(h), { name: 'missing', params: {} }, h);
  }
});

test('library and settings sections', () => {
  assert.deepEqual(parseHash('#/library'), { name: 'library', params: {} });
  assert.deepEqual(parseHash('#/settings'), { name: 'settings', params: { section: 'providers' } });
  assert.deepEqual(parseHash('#/settings/backup'), { name: 'settings', params: { section: 'backup' } });
  assert.deepEqual(parseHash('#/settings/library'), { name: 'settings', params: { section: 'library' } });
  assert.deepEqual(parseHash('#/settings/bogus'), { name: 'settings', params: { section: 'providers' } });
});

test('title route needs a numeric id', () => {
  assert.deepEqual(parseHash('#/title/12'), { name: 'title', params: { id: 12 } });
  assert.deepEqual(parseHash('#/title/abc'), { name: 'missing', params: {} });
  assert.deepEqual(parseHash('#/title/'), { name: 'missing', params: {} });
});

test('title keeps the screen it was opened from as base', () => {
  const lib = nextRoute(null, parseHash('#/library'));
  assert.equal(lib.base, 'library');
  const t = nextRoute(lib, parseHash('#/title/5'));
  assert.equal(t.name, 'title');
  assert.equal(t.base, 'library');
  const t2 = nextRoute(t, parseHash('#/title/6'));
  assert.equal(t2.base, 'library');
  const s = nextRoute(t2, parseHash('#/settings'));
  assert.equal(s.base, 'settings');
});

test('title opened directly falls back to missing as base', () => {
  assert.equal(nextRoute(null, parseHash('#/title/3')).base, 'missing');
});
