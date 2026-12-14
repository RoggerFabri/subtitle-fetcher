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
const { artHTML, artGridHTML } = await import('../../src/web/js/screens/titleDetails.js');

const base = { id: 7, type: 'movie', name: 'X', total_count: 1, subtitles_count: 0, status: 'missing' };

test('names from the filesystem are escaped', () => {
  const html = titleRow({ ...base, name: `Tom & Jerry's "Big" <script>alert(1)</script> (2020)` });
  assert.ok(!html.includes('<script'), 'no raw script tag');
  assert.match(html, /Tom &amp; Jerry&#39;s &quot;Big&quot; &lt;script&gt;/);
});

test('coverage sentences', () => {
  assert.equal(coverageSentence({ ...base }), 'No subtitles');
  assert.equal(coverageSentence({ ...base, subtitles_count: 1, status: 'complete' }), 'Has subtitles');
  assert.equal(coverageSentence({ ...base, type: 'series', total_count: 40, subtitles_count: 28, status: 'partial' }), '12 of 40 episodes missing');
  assert.equal(coverageSentence({ ...base, type: 'series', total_count: 40, subtitles_count: 40, status: 'complete' }), 'All subtitles available');
  assert.equal(coverageSentence({ ...base, type: 'series', total_count: 1, subtitles_count: 0, status: 'missing' }), '1 of 1 episode missing');
});

test('only incomplete titles offer Fetch, with Choose available for movies', () => {
  const movie = titleRow(base);
  assert.match(movie, /<\/a>[\s\S]*<button [^>]*data-action="fetch-title" data-id="7">Fetch<\/button>/);
  assert.match(movie, /<\/a>[\s\S]*<button [^>]*aria-label="Choose subtitle"[^>]*data-action="title\.choose-movie" data-id="7">Choose…<\/button>/);

  const series = titleRow({ ...base, id: 8, type: 'series', total_count: 3 }, { mark: 'is-queued' });
  assert.match(series, /data-action="fetch-title" data-id="8"/);
  assert.doesNotMatch(series, /title\.choose-movie/);

  const complete = titleRow({ ...base, subtitles_count: 1, status: 'complete' });
  assert.doesNotMatch(complete, /fetch-title|title\.choose-movie/);
});

test('new markers', () => {
  assert.match(titleRow({ ...base, is_new: true }), /class="title-new">New</);
  assert.match(titleRow({ ...base, type: 'series', total_count: 5, new_episodes: 3 }), />\+3 new episodes</);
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
  assert.match(html, /<h3[^>]*>Episodes<\/h3>/);
  assert.match(html, /0 of 2 subtitled/);
  assert.match(html, /data-action="title.missing"[^>]*>2 missing/);
  assert.ok(html.indexOf('class="tv-rows"') < html.indexOf('Episodes'), 'the card comes first');
  assert.ok(!html.includes('>File</span>'), 'series files live in the season rows, not the card');
  assertHeaderFetch(html);
  assert.match(html, /data-action="fetch-season"/);
  assert.match(html, /data-action="fetch-file"/);
});

test('complete series still show episodes without offering missing jumps or a bar', () => {
  const done = { ...base, type: 'series', subtitles_count: 1, status: 'complete' };
  const html = viewHTML(done, [{ ...viewFile, season: 1, has_subtitle: true }], new Set());
  assert.match(html, /All subtitles available/);
  assert.match(html, /Season 1/);
  assert.doesNotMatch(html, /caption-strip|title\.missing|fetch-title|title\.season/);
});

const art = Array.from({ length: 126 }, (_, i) => ({ name: `Season 1/${i}.jpg`, label: `Still ${i}` }));

test('a lone image opens fullscreen without paging controls', () => {
  const html = artHTML(7, art.slice(0, 1), 0);
  assert.match(html, /aria-label="Open fullscreen artwork"/);
  assert.doesNotMatch(html, /Previous image|Next image|aria-current|Browse images/);
});

test('two through five images have direct choices and exactly one current image', () => {
  for (const n of [2, 5]) {
    const html = artHTML(7, art.slice(0, n), n - 1);
    assert.equal(html.match(/aria-label="Image \d+"/g)?.length, n);
    assert.equal(html.match(/aria-current="true"/g)?.length, 1);
    assert.match(html, new RegExp(`aria-label="Image ${n}" aria-current="true"`));
    assert.doesNotMatch(html, /Browse images/);
  }
});

test('six or more images offer one counter instead of a wall of dots', () => {
  for (const n of [6, 126]) {
    const html = artHTML(7, art.slice(0, n), n - 1);
    assert.match(html, /Browse images/);
    assert.ok(html.includes(`${n} / ${n}`));
    assert.equal(html.match(/<img /g)?.length, 1);
    assert.doesNotMatch(html, /aria-label="Image \d+"/);
    assert.match(html, /Previous image/);
    assert.match(html, /Next image/);
  }
});

test('the thumbnail grid preserves image order, current selection and season paths', () => {
  const html = artGridHTML(7, art, 41);
  assert.equal(html.match(/<button /g)?.length, 126);
  assert.match(html, /data-index="41"[^>]*aria-current="true"[^>]*>\s*<img [^>]*name=Season%201%2F41\.jpg/);
  assert.match(html, /data-index="125"/);
});
