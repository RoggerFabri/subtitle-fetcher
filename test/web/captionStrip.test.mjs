import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateSegments, captionStrip, fileStrip } from '../../src/web/js/components/captionStrip.js';

const count = (a) => a.filter(Boolean).length;

test('one segment per file up to the cap, filled first', () => {
  const s = aggregateSegments(40, 28);
  assert.equal(s.length, 40);
  assert.equal(count(s), 28);
  assert.deepEqual(s.slice(0, 28), Array(28).fill(true));
});

test('a single subtitle still shows one filled segment', () => {
  const s = aggregateSegments(100, 1);
  assert.equal(s.length, 40);
  assert.equal(count(s), 1);
});

test('one missing file still shows one empty segment', () => {
  const s = aggregateSegments(100, 99);
  assert.equal(s.length, 40);
  assert.equal(count(s), 39);
});

test('small and empty totals', () => {
  assert.deepEqual(aggregateSegments(3, 0), [false, false, false]);
  assert.deepEqual(aggregateSegments(0, 0), []);
  assert.deepEqual(aggregateSegments(1, 1), [true]);
});

test('captionStrip exposes the exact count to assistive tech', () => {
  const html = captionStrip({ total: 40, withSubs: 28 });
  assert.match(html, /aria-label="28 of 40 with subtitles"/);
  assert.equal((html.match(/cs-seg is-on/g) || []).length, 28);
});

test('fileStrip marks fresh files', () => {
  const html = fileStrip([{ id: 1, has_subtitle: true }, { id: 2, has_subtitle: false }], { fresh: new Set([1]) });
  assert.match(html, /is-on is-fresh/);
  assert.match(html, /aria-label="1 of 2 with subtitles"/);
});
