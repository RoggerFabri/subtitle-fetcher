import { icon } from '../icons.js';
import { esc, fmt, plural, episodeCode } from '../utils.js';
import { fallbackTile } from './views/kit.js';

const sources = { new: 'New arrivals', retry: 'Automatic retry', picker: 'Picked manually', manual: 'Manual fetch', bulk: 'Fetch all missing' };
const outcomes = { downloaded: 'Downloaded', none: 'No match', error: 'Provider error', quota: 'Daily limit reached', timeout: 'Timed out', skipped: 'Missing IMDb ID' };
const providers = { opensubtitles: 'OpenSubtitles', subdl: 'SubDL', wyzie: 'Wyzie' };
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const calendar = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const filters = { all: 'All', downloaded: 'Downloaded', none: 'No matches', error: 'Errors' };
const arrow = icon('chevron');
const fileCount = n => plural(n, 'file', 'files');

function dayLabel(seconds, now) {
  const day = calendar.format(seconds * 1000);
  if (day === calendar.format(now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  return day === calendar.format(yesterday) ? 'Yesterday' : day;
}

// The server sends a row per run/title, newest result first. A bulk fetch
// can interleave with other runs. Apply filters before computing day totals.
export function groupRuns(rows, filter, mediaId) {
  const runs = new Map();
  for (const row of rows) {
    if ((mediaId && row.media_id !== mediaId) || (filter !== 'all' && !row[filter])) continue;
    let run = runs.get(row.run);
    if (!run) {
      run = { id: row.run, source: row.source, at: row.at, titles: [], total: 0, downloaded: 0, none: 0, error: 0 };
      runs.set(row.run, run);
    }
    run.titles.push(row);
    for (const key of ['downloaded', 'none', 'error']) {
      if (filter !== 'all' && filter !== key) continue;
      run[key] += row[key];
      run.total += row[key];
    }
  }
  return [...runs.values()];
}

export function activityHeader(run, filter) {
  const label = run ? 'Back to activity' : 'Close activity';
  return `<div class="panel-heading av-heading"><button class="icon-button" data-action="activity.back" aria-label="${label}">${icon(run ? 'back' : 'close')}</button>
    <h2 id="activity-heading">${run ? sources[run.source] : 'Activity'}</h2>${run ? '' : '<small>Last 30 days</small>'}</div>
    ${run ? '' : `<div class="segmented av-filters" role="group" aria-label="Final result">
      ${Object.entries(filters).map(([key, text]) => `<button data-action="activity.filter" data-filter="${key}" aria-pressed="${filter === key}">${text}</button>`).join('')}
    </div>`}`;
}

function cover(row) {
  return `<span class="av-cover" data-cover="${row.media_id}">${fallbackTile(row.media_name)}</span>`;
}

function status(key, label) {
  const mark = { downloaded: 'check', none: 'minus', error: 'alert' }[key];
  return `<span class="av-status av-${key}">${icon(mark)}${label}</span>`;
}

function counts({ downloaded, none, error }) {
  return [downloaded && `${fmt(downloaded)} downloaded`, none && `${fmt(none)} without ${none === 1 ? 'a match' : 'matches'}`,
    error && plural(error, 'error', 'errors')].filter(Boolean).join(', ');
}

function summary(run) {
  if (run.downloaded === run.total) return status('downloaded', `${plural(run.total, 'subtitle', 'subtitles')} downloaded`);
  if (run.none === run.total) return status('none', `No matches for ${fileCount(run.total)}`);
  if (run.error === run.total) return status('error', `Errors on ${fileCount(run.total)}`);
  return `<span class="av-status">${counts(run)}</span>`;
}

function runRow(run) {
  const single = run.titles.length === 1;
  const heading = single ? esc(run.titles[0].media_name) : sources[run.source];
  const sub = single ? sources[run.source] : `${fmt(run.titles.length)} titles checked`;
  return `<button class="av-run" data-action="activity.run" data-run="${esc(run.id)}">
    <span class="av-stack">${single ? '' : cover(run.titles[1])}${cover(run.titles[0])}</span>
    <span class="av-copy"><span class="av-line"><b>${heading}</b><time>${clock.format(run.at * 1000)}</time></span>
    <small>${sub}</small>${summary(run)}</span>${arrow}</button>`;
}

export function historyHTML(runs, now = new Date(), filtered = false) {
  if (!runs.length) return filtered
    ? '<div class="av-story"><h3>No matching activity</h3><p>Try another filter or show all titles.</p></div>'
    : '<div class="av-story"><h3>No activity yet</h3><p>New files, automatic retries and manual downloads will appear here after the first check.</p></div>';
  const days = new Map();
  for (const run of runs) {
    const day = dayLabel(run.at, now);
    if (!days.has(day)) days.set(day, { total: 0, runs: [] });
    const group = days.get(day);
    group.total += run.total;
    group.runs.push(run);
  }
  let html = '';
  for (const [label, group] of days) {
    html += `<div class="av-day"><h3>${label}</h3><small>${fileCount(group.total)} ${filtered ? 'shown' : 'checked'}</small></div>`;
    html += group.runs.map(runRow).join('');
  }
  return html;
}

function fileRow(file) {
  const label = file.episode == null ? file.file : episodeCode(file.season, file.episode);
  return `<button class="av-file" data-action="activity.file" data-file="${file.id}"><b>${esc(label)}</b>
    ${status(file.outcome, outcomes[file.outcome])}${arrow}</button>`;
}

export function runHTML(files, filter, mediaId) {
  const groups = new Map();
  for (const file of files) {
    if ((mediaId && mediaId !== file.media_id) || (filter !== 'all' && filter !== file.outcome)) continue;
    if (!groups.has(file.media_id)) groups.set(file.media_id, []);
    groups.get(file.media_id).push(file);
  }
  let html = '';
  for (const [id, group] of groups) {
    const first = group[0];
    html += `<details data-media="${id}" ${groups.size === 1 || files.length <= 30 ? 'open' : ''}>
      <summary>${cover(first)}<span><b>${esc(first.media_name)}</b><small>${fileCount(group.length)}</small></span>${arrow}</summary>
      ${group.map(fileRow).join('')}</details>`;
  }
  return html;
}

export function runHeading(run) {
  return `<div class="av-story"><h3>${dayLabel(run.at, new Date())} at ${clock.format(run.at * 1000)}</h3><p>${counts(run)}.</p></div>`;
}

// A history row is matched against the live library before any action is
// offered. History ids are activity row ids, never file ids: only the id of
// the live match may be used to fetch or pick. Null and omitted season/episode
// are equivalent, but zero is meaningful (specials are not “any season”).
export function matchLive(row, media, liveFiles) {
  if (!media) return { status: 'missing' };
  if (media.name !== row.media_name) return { status: 'renamed' };
  const same = (a, b) => (a ?? null) === (b ?? null);
  const hits = (liveFiles || []).filter(f =>
    f.name === row.file && same(f.season, row.season) && same(f.episode, row.episode));
  if (!hits.length) return { status: 'missing' };
  if (hits.length > 1) return { status: 'ambiguous' };
  if (hits[0].has_subtitle) return { status: 'filled' };
  return { status: 'ok', file: hits[0] };
}

const notes = {
  missing: 'This file is no longer in the library.',
  renamed: 'The title was renamed since this check, so the file can’t be matched.',
  ambiguous: 'Several current files match this episode — open the title to choose one.',
  filled: 'This file already has a subtitle.',
  'load-failed': 'Couldn’t load the current files. Try again later.',
  busy: 'A fetch is already running for this title.',
};

// Actions live below the provider list and only ever for failed outcomes;
// successes stay read-only. `match` is null while the live check is running.
function actionsHTML(file, match) {
  if (file.outcome !== 'none' && file.outcome !== 'error') return '';
  if (!match) return '';
  if (match.status === 'ok') {
    return `<div class="av-actions">
      <button class="button button--primary" data-action="activity.retry" data-file="${match.file.id}" data-id="${file.media_id}">Retry now</button>
      <button class="button button--quiet" data-action="activity.choose" data-file="${match.file.id}" data-id="${file.media_id}" aria-label="Choose subtitle">Choose…</button>
    </div>`;
  }
  return `<p class="av-note" role="status">${notes[match.status] || ''}</p>`;
}

export function resultHTML(file, match) {
  const attempts = file.attempts || [];
  const winner = attempts.find(a => a.outcome === 'downloaded');
  const explanation = winner ? `Saved English subtitles from ${providers[winner.provider]}.`
    : !attempts.length ? 'No provider available. Check your providers in Settings.'
    : file.outcome === 'none' ? 'No matching subtitles were found.'
    : 'The search couldn’t finish successfully. No subtitle was saved.';
  const label = file.episode == null ? file.file : episodeCode(file.season, file.episode);
  // The episode-title fallback re-queries OpenSubtitles after the loop, so a
  // repeated entry in the ordered trace is that second, title-based search.
  let seenOpensubtitles = 0;
  const attemptRows = attempts.map(a => {
    const alternate = a.provider === 'opensubtitles' && ++seenOpensubtitles > 1;
    return `<div class="av-attempt"><span>${alternate ? 'OpenSubtitles by episode title' : providers[a.provider]}</span>
      <small class="av-${a.outcome}">${outcomes[a.outcome]}</small></div>`;
  }).join('');
  return `<div class="sheet-body"><div class="av-line">${cover(file)}<div><h2 id="activity-name">${esc(file.media_name)}</h2>
    <small>${esc(label)} at ${clock.format(file.at * 1000)}</small></div>
    <button class="icon-button" data-action="activity.dismiss" aria-label="Close" autofocus>${icon('close')}</button></div>
    ${status(file.outcome, outcomes[file.outcome])}<p>${explanation}</p>
    ${attemptRows}${actionsHTML(file, match)}</div>`;
}
