import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleRow, coverageSentence } from '../../src/web/js/components/titleRow.js';

// The Title view's markup (rows card, header actions, dots overlay). title.js
// and the dialog modules touch the document at import time, so stub just
// enough of it before the dynamic import — the pattern theme.test.mjs uses.
const fakeEl = { addEventListener() {} };
globalThis.document = { getElementById: () => fakeEl, addEventListener() {}, querySelector: () => null };
globalThis.window = globalThis;
globalThis.matchMedia = () => ({ matches: true });
const { viewHTML } = await import('../../src/web/js/screens/title.js');
const { artHTML } = await import('../../src/web/js/screens/titleDetails.js');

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
  assert.match(titleRow({ ...base, type: 'series', total_count: 3 }), />Fetch</);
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

const viewFile = { id: 3, name: 'movie.mkv', season: null, episode: null, has_subtitle: false, subtitle_name: '' };

test('title view: one rows card replaces the headed sections', () => {
  const html = viewHTML(base, [viewFile], new Set());
  assert.match(html, /class="tv-rows"/);
  assert.match(html, /class="tv-row-label">File</);
  assert.match(html, /class="tv-row-value"/);
  assert.match(html, /class="tv-row-label">Matching</);
  assert.match(html, /class="tv-row-label">Details</);
  assert.match(html, /data-action="title\.imdb"/, 'the matching action stays inline in the row');
  assert.match(html, /data-action="title\.choose"[^>]*data-file="3"/, 'the movie File row keeps Choose… inline');
  assert.ok(!html.includes('fetch-file'), 'the movie File row must not duplicate Fetch');
  assert.ok(!html.includes('tv-section'), 'no headed File/Matching/Details sections left');
});

function assertHeaderFetch(html) {
  assert.equal(html.match(/data-action="fetch-title"/g)?.length, 1);
  const header = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/)?.[1];
  assert.match(header, /data-action="title\.close"/);
  assert.match(header, /<\/h2>\s*<button [^>]*data-action="fetch-title" data-id="7">Fetch<\/button>/);
}

test('title view: one Fetch beside the title, none when complete', () => {
  assertHeaderFetch(viewHTML(base, [viewFile], new Set()));
  const done = viewHTML({ ...base, subtitles_count: 1, status: 'complete' }, [{ ...viewFile, has_subtitle: true }], new Set());
  assert.doesNotMatch(done, /data-action="fetch-title"/);
  assert.match(done, /data-action="title\.close"/);
});

test('title view: series keep the episode block below the card, no File row', () => {
  const series = { ...base, type: 'series', total_count: 2 };
  const files = [
    { ...viewFile, id: 3, season: 1, episode: 1 },
    { ...viewFile, id: 4, season: 1, episode: 2 },
  ];
  const html = viewHTML(series, files, new Set());
  assert.match(html, /<h3>Episodes<\/h3>/);
  assert.ok(html.indexOf('class="tv-rows"') < html.indexOf('Episodes'), 'the card comes first');
  assert.ok(!html.includes('>File</span>'), 'series files live in the season rows, not the card');
  assertHeaderFetch(html);
  assert.match(html, /data-action="fetch-season"/);
  assert.match(html, /data-action="fetch-file"/);
});

test('title view: the dots overlay sits inside the art frame', () => {
  const html = artHTML(7, [{ name: 'poster.jpg', label: 'Poster' }, { name: 'fan.jpg', label: 'Fan' }], 0);
  const frame = html.slice(html.indexOf('tv-art-frame'), html.indexOf('tv-art-bar'));
  assert.ok(frame.includes('tv-art-dots'), 'the dots strip is inside the frame, over the image');
  assert.match(html, /class="tv-art-dot is-active"/);
});
