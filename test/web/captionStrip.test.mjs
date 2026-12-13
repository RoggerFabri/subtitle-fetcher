import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captionStrip, seasonStrip } from '../../src/web/js/components/captionStrip.js';
import { groupBySeason } from '../../src/web/js/screens/titleData.js';

const series = { type: 'series', total_count: 100, subtitles_count: 99 };

test('aggregate coverage keeps the last missing episode visible in the count', () => {
  const html = captionStrip(series);
  assert.match(html, /aria-label="99 of 100 with subtitles"/);
  assert.match(html, /--coverage:99%/);
  assert.match(captionStrip({ ...series, subtitles_count: 0 }), /--coverage:0%/);
});

test('movies, empty libraries and completed titles have no track', () => {
  assert.equal(captionStrip({ ...series, type: 'movie' }), '');
  assert.equal(captionStrip({ ...series, total_count: 0, subtitles_count: 0 }), '');
  assert.equal(captionStrip({ ...series, subtitles_count: 100 }), '');
});

test('season jumps follow actual season keys and local counts, including specials and unsorted files', () => {
  const groups = groupBySeason([
    { season: 7, id: 8, has_subtitle: true }, { season: 7, id: 9, has_subtitle: false },
    { season: 0, id: 1, has_subtitle: true }, { season: null, id: 21, has_subtitle: false },
  ]);
  const html = seasonStrip(groups, new Set([8]));
  assert.equal(html.match(/<button /g)?.length, 3);
  assert.match(html, /data-season="s0"[^>]*Specials: 1 of 1[^>]*--coverage:100%/);
  assert.match(html, /data-season="s7"[^>]*Season 7: 1 of 2[^>]*--coverage:50%/);
  assert.match(html, /data-season="other"[^>]*Other files: 0 of 1[^>]*--coverage:0%/);
  assert.equal(html.match(/is-fresh/g)?.length, 1);
});
