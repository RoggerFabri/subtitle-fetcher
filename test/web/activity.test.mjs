import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupRuns, historyHTML, runHTML, resultHTML } from '../../src/web/js/screens/activityView.js';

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

test('provider quota followed by a download is a success, with both attempts visible', () => {
  const html = resultHTML(file);
  assert.match(html, /Show &lt;A&gt;/);
  assert.match(html, /Saved English subtitles from SubDL/);
  assert.match(html, /OpenSubtitles[\s\S]*Daily limit reached[\s\S]*SubDL[\s\S]*Downloaded/);
  assert.match(resultHTML({ ...file, outcome: 'error', attempts: null }), /Settings/);
});
