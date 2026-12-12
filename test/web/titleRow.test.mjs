import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleRow, coverageSentence } from '../../src/web/js/components/titleRow.js';

const base = { id: 7, type: 'movie', name: 'X', total_count: 1, subtitles_count: 0, status: 'missing' };

test('names from the filesystem are escaped', () => {
  const html = titleRow({ ...base, name: `Tom & Jerry's "Big" <script>alert(1)</script> (2020)` });
  assert.ok(!html.includes('<script'), 'no raw script tag');
  assert.match(html, /Tom &amp; Jerry&#39;s &quot;Big&quot; &lt;script&gt;/);
});

test('coverage sentences', () => {
  assert.equal(coverageSentence({ ...base }), 'No subtitle');
  assert.equal(coverageSentence({ ...base, subtitles_count: 1, status: 'complete' }), 'Has subtitles');
  assert.equal(coverageSentence({ ...base, type: 'series', total_count: 40, subtitles_count: 28, status: 'partial' }), '12 of 40 episodes missing');
  assert.equal(coverageSentence({ ...base, type: 'series', total_count: 40, subtitles_count: 40, status: 'complete' }), 'All 40 episodes have subtitles');
  assert.equal(coverageSentence({ ...base, type: 'series', total_count: 1, subtitles_count: 0, status: 'missing' }), '1 of 1 episode missing');
});

test('fetch button only when something is missing', () => {
  assert.match(titleRow(base), /data-action="fetch-title" data-id="7"/);
  assert.match(titleRow(base), />Fetch</);
  assert.ok(!titleRow({ ...base, subtitles_count: 1, status: 'complete' }).includes('fetch-title'));
  assert.match(titleRow({ ...base, type: 'series', total_count: 3 }), />Fetch missing</);
  assert.ok(!titleRow(base, { action: false }).includes('fetch-title'));
});

test('new markers', () => {
  assert.match(titleRow({ ...base, is_new: true }), /class="title-new">New</);
  assert.match(titleRow({ ...base, type: 'series', total_count: 5, new_episodes: 3 }), />\+3 new episodes</);
  assert.ok(!titleRow({ ...base, is_new: true }, { showNew: false }).includes('title-new'));
});

test('series show their year, movies do not repeat it', () => {
  assert.match(titleRow({ ...base, type: 'series', year: 2015, total_count: 2 }), /class="title-year">2015</);
  assert.ok(!titleRow({ ...base, year: 2015 }).includes('title-year'));
});
