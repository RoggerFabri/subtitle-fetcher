import { test } from 'node:test';
import assert from 'node:assert/strict';
import { esc, episodeCode, plural, middleTruncate, relTime } from '../../src/web/js/utils.js';

test('relTime renders relative past and future from RFC3339', () => {
  const now = new Date('2026-12-13T12:00:00Z');
  assert.equal(relTime('2026-12-13T11:59:30Z', now), 'just now');
  assert.equal(relTime('2026-12-13T10:00:00Z', now), '2 h ago');
  assert.equal(relTime('2026-12-11T12:00:00Z', now), '2 d ago');
  assert.equal(relTime('2026-12-13T12:30:00Z', now), 'in 30 m');
  assert.equal(relTime('2026-12-14T12:00:00Z', now), 'in 24 h');
  assert.equal(relTime('garbage', now), '');
});

test('esc escapes every HTML-significant character', () => {
  assert.equal(esc(`<a href="x">&'`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  assert.equal(esc(null), '');
  assert.equal(esc(42), '42');
});

test('episodeCode pads season and episode', () => {
  assert.equal(episodeCode(1, 3), 'S01E03');
  assert.equal(episodeCode(12, 104), 'S12E104');
  assert.equal(episodeCode(null, 3), 'E03');
  assert.equal(episodeCode(null, null), '');
  assert.equal(episodeCode(0, 1), 'S00E01');
});

test('plural picks the form by count', () => {
  assert.equal(plural(1, 'file', 'files'), '1 file');
  assert.equal(plural(0, 'file', 'files'), '0 files');
  assert.equal(plural(1200, 'file', 'files'), '1,200 files');
});

test('middleTruncate keeps both ends', () => {
  assert.equal(middleTruncate('short.mkv', 20), 'short.mkv');
  const out = middleTruncate('A.Very.Long.Release.Name.2019.1080p.mkv', 20);
  assert.equal(out.length, 20);
  assert.ok(out.startsWith('A.Very.'));
  assert.ok(out.endsWith('.mkv'));
  assert.ok(out.includes('…'));
});
