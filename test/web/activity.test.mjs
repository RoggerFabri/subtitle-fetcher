import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupRuns, historyHTML, matchLive, runHTML, resultHTML } from '../../src/web/js/screens/activityView.js';

const now = new Date(2026, 11, 13, 10, 0);
const first = { run: 'abc', source: 'retry', at: now.getTime() / 1000, media_id: 1, media_name: 'Show <A>', downloaded: 1, none: 2, error: 0 };
const second = { ...first, media_id: 2, media_name: 'B', downloaded: 0, none: 0, error: 3 };
const rows = [first, { ...first, run: 'def', source: 'picker', none: 0 }, second];
const file = { ...first, id: 8, season: 0, episode: 3, outcome: 'downloaded', file: 'show.mkv', attempts: [
  { provider: 'opensubtitles', outcome: 'quota' }, { provider: 'subdl', outcome: 'downloaded' },
] };

test('concurrent titles stay in one sweep and filters count final results only', () => {
  const runs = groupRuns(rows, 'all');
  assert.equal(runs.length, 2);
  assert.equal(runs[0].total, 6);
  assert.equal(runs[0].titles.length, 2);
  const downloaded = groupRuns(rows, 'downloaded');
  assert.deepEqual(downloaded.map(r => r.total), [1, 1]);
  assert.equal(downloaded[0].titles.length, 1);
  assert.equal(groupRuns(rows, 'error', 1).length, 0);
  assert.match(historyHTML(runs, now), /Today[\s\S]*7 files checked[\s\S]*Automatic retry[\s\S]*Picked manually/);
});

test('filtering inside a run hides other files without changing their identities', () => {
  const failed = { ...file, id: 9, outcome: 'error', episode: null, file: '<movie>.mkv' };
  const html = runHTML([failed, file], 'downloaded', null);
  assert.match(html, /S00E03/);
  assert.doesNotMatch(html, /movie/);
  assert.match(runHTML([failed], 'all', null), /&lt;movie&gt;/);
});

test('activity covers show clean initials in the history, run and result views', () => {
  const dreams = { ...file, media_id: 5, media_name: 'Dreams (2019)' };
  const cover = /data-cover="5"><div class="view-card-tile"[^>]*>D<\/div>/;
  assert.match(historyHTML(groupRuns([dreams], 'all', null), now), cover);
  assert.match(runHTML([dreams], 'all', null), cover);
  assert.match(resultHTML(dreams, null), cover);
});

test('provider quota followed by a download is a success, with both attempts visible', () => {
  const html = resultHTML(file);
  assert.match(html, /Show &lt;A&gt;/);
  assert.match(html, /Saved English subtitles from SubDL/);
  assert.match(html, /OpenSubtitles[\s\S]*Daily limit reached[\s\S]*SubDL[\s\S]*Downloaded/);
  assert.match(resultHTML({ ...file, outcome: 'error', attempts: null }), /Settings/);
});

// A repeated OpenSubtitles entry in the ordered trace is the episode-title
// fallback search; the first entry keeps the plain provider name.
test('a second OpenSubtitles attempt is labelled by episode title, winner text kept', () => {
  const twice = { ...file, outcome: 'none', attempts: [
    { provider: 'opensubtitles', outcome: 'none' }, { provider: 'opensubtitles', outcome: 'downloaded' },
  ] };
  const html = resultHTML(twice);
  assert.match(html, /Saved English subtitles from OpenSubtitles\./);
  const labels = [...html.matchAll(/<span>([^<]+)<\/span>/g)].map(m => m[1]);
  assert.deepEqual(labels, ['OpenSubtitles', 'OpenSubtitles by episode title']);
  const single = resultHTML(file); // one OpenSubtitles attempt only
  assert.doesNotMatch(single, /by episode title/);
});

const media = { id: 1, name: 'Show <A>' };
const live = { id: 99, name: 'show.mkv', season: 0, episode: 3, has_subtitle: false };

test('matchLive joins on name, basename, season and episode, never history ids', () => {
  const row = { media_id: 1, media_name: 'Show <A>', file: 'show.mkv', season: 0, episode: 3 };
  const match = matchLive(row, media, [live]);
  assert.equal(match.status, 'ok');
  assert.equal(match.file.id, 99); // the live file id, not the history row id 8
  assert.notEqual(match.file.id, row.id ?? 8);
});

test('matchLive reports missing, renamed, ambiguous and filled outcomes', () => {
  const row = { media_id: 1, media_name: 'Show <A>', file: 'show.mkv', season: 0, episode: 3 };
  assert.equal(matchLive(row, null, [live]).status, 'missing');           // title unavailable
  assert.equal(matchLive(row, { ...media, name: 'Renamed' }, [live]).status, 'renamed');
  assert.equal(matchLive(row, media, []).status, 'missing');              // file unavailable
  assert.equal(matchLive(row, media, [{ ...live, season: 1 }]).status, 'missing'); // wrong season
  assert.equal(matchLive(row, media, [live, { ...live, id: 100 }]).status, 'ambiguous'); // duplicate
  assert.equal(matchLive(row, media, [{ ...live, has_subtitle: true }]).status, 'filled'); // resolved
});

test('matchLive treats null and omitted episode alike but zero as meaningful', () => {
  const movie = { media_id: 2, media_name: 'B', file: 'movie.mkv', season: null, episode: null };
  assert.equal(matchLive(movie, { ...media, name: 'B' }, [{ id: 5, name: 'movie.mkv', has_subtitle: false }]).status, 'ok');
  const zero = { media_id: 1, media_name: 'Show <A>', file: 'show.mkv', season: 0, episode: 3 };
  assert.equal(matchLive(zero, media, [{ id: 6, name: 'show.mkv', season: null, episode: null, has_subtitle: false }]).status, 'missing');
});

test('failed details offer Retry and Choose with live ids; successes stay read-only', () => {
  const ok = { status: 'ok', file: live };
  for (const outcome of ['none', 'error']) {
    const html = resultHTML({ ...file, outcome, id: 8 }, ok);
    assert.match(html, /data-action="activity\.retry" data-file="99" data-id="1"[^>]*>Retry now</);
    assert.match(html, /data-action="activity\.choose" data-file="99" data-id="1"[^>]*aria-label="Choose subtitle"/);
    assert.match(html, /button--primary/);
  }
  assert.doesNotMatch(resultHTML(file, ok), /activity\.retry/); // downloaded: no controls
  assert.match(resultHTML({ ...file, outcome: 'none' }, null), /OpenSubtitles/); // still lists attempts while checking
  assert.doesNotMatch(resultHTML({ ...file, outcome: 'none' }, null), /av-actions/);
  const filled = resultHTML({ ...file, outcome: 'none' }, { status: 'filled' });
  assert.match(filled, /already has a subtitle/);
  assert.doesNotMatch(filled, /av-actions/);
});
