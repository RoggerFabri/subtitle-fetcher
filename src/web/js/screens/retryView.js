import { esc, fmt, plural, episodeCode } from '../utils.js';
import { icon } from '../icons.js';
import { groupBySeason } from './titleData.js';
import { groupByMedia, retrySummary } from './retryModel.js';
import { fallbackTile } from './views/kit.js';

const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayOf = iso => date.format(new Date(iso));
const arrow = icon('chevron');
const fileCount = n => plural(n, 'file', 'files');

function scheduleHTML({ stopped, queued, scheduled, day }) {
  const parts = [];
  if (scheduled) parts.push(`${fileCount(scheduled)} scheduled${day ? ` for ${dayOf(day)}` : ''}.`);
  if (queued) parts.push(`${fileCount(queued)} queued for the next check.`);
  return `${stopped ? `<div class="retry-stopped">
      <strong>Stopped retrying ${fileCount(stopped)}</strong>
      <p>${stopped === 1 ? 'This file' : 'These files'} reached the retry limit.</p>
      <button class="button" data-action="retry.all">Queue ${stopped === 1 ? '1 file' : `all ${fmt(stopped)}`} for next check</button>
    </div>` : ''}
    ${parts.length ? `<p class="retry-schedule" role="status"><strong>${parts.join(' ')}</strong>${stopped ? '' : ' No action needed.'}</p>` : ''}`;
}

function cover(media) {
  return `<span class="retry-cover" data-cover="${media.media_id}">${fallbackTile(media.media_name)}</span>`;
}

function rowHTML(file, day) {
  const code = file.episode == null ? '' : episodeCode(file.season, file.episode);
  const note = file.terminal ? 'Stopped retrying' : file.due ? 'Next check' : day ? '' : dayOf(file.next_due);
  return `<button class="retry-file" id="retry-file-${file.id}" data-action="retry.file" data-id="${file.id}">
    <span>${esc(code || file.file)}</span><small class="${file.terminal ? 'retry-warn' : ''}">${note}</small>${arrow}</button>`;
}

function titleHTML(media, day) {
  const { files, media_id: id } = media;
  const groups = groupBySeason(files);
  const { stopped, queued } = retrySummary(files);
  const movie = media.media_type === 'movie';
  const seasons = groups.filter(g => g.number != null).length;
  const count = movie ? (files.length === 1 ? 'Movie' : fileCount(files.length))
    : plural(files.length, 'episode', 'episodes') + (seasons > 1 ? ` across ${fmt(seasons)} seasons` : '');
  const note = stopped ? `${fmt(stopped)} stopped retrying` : queued ? `${fmt(queued)} queued for next check` : count;
  const heading = `${cover(media)}<span><b>${esc(media.media_name)}</b>
    <small class="${stopped ? 'retry-warn' : ''}">${note}</small></span>${arrow}`;
  if (movie && files.length === 1) {
    return `<button class="retry-title" id="retry-file-${files[0].id}" data-action="retry.file" data-id="${files[0].id}">${heading}</button>`;
  }
  const blocks = groups.map(group => {
    const rows = group.files.map(f => rowHTML(f, day)).join('');
    if (groups.length === 1) return rows;
    const n = group.files.filter(f => f.terminal).length;
    return `<details class="retry-season" id="retry-${id}-${group.key}">
      <summary>${group.label}<small class="${n ? 'retry-warn' : ''}">${n ? `${fmt(n)} stopped` : `${fmt(group.files.length)} missing`}</small>${arrow}</summary>
      ${rows}</details>`;
  }).join('');
  return `<details id="retry-${id}"><summary class="retry-title">${heading}</summary>${blocks}</details>`;
}

export function queueHTML(items, summary) {
  if (!items.length) return `<div class="retry-schedule"><strong>No retries scheduled.</strong>
    <p>Use Fetch on Missing to search for subtitles. Files that need another try will appear here.</p></div>`;
  return scheduleHTML(summary) + groupByMedia(items).map(m => titleHTML(m, summary.day)).join('');
}

export function detailHTML(file) {
  const status = file.terminal ? 'Stopped retrying' : file.due ? 'Queued for the next check'
    : file.deferred ? `Next check on or after ${dayOf(file.next_due)}, ${esc(file.next_due.slice(11, 16))} UTC`
    : `Scheduled for ${dayOf(file.next_due)}`;
  const reason = file.deferred ? 'The search couldn’t finish. This check didn’t count toward the retry limit.'
    : file.outcome === 'none' ? 'No matching subtitles found.'
    : file.outcome === 'error' ? 'At least one provider returned an error.' : esc(file.outcome);
  const checked = reason ? `<p>${reason}</p><small>Last checked ${dayOf(file.last_attempt)}, ${esc(file.last_attempt.slice(11, 16))} UTC</small>
    ${file.attempts ? `<small>${plural(file.attempts, 'recorded attempt', 'recorded attempts')}</small>` : ''}` : '';
  return `<div class="sheet-body">
    <header class="retry-head">${cover(file)}<div><h2 id="retry-name">${esc(file.media_name)}</h2>${esc(episodeCode(file.season, file.episode))}</div>
      <button class="icon-button" data-action="retry.dismiss" aria-label="Close" autofocus>${icon('close')}</button>
    </header>
    <strong>${status}</strong>${checked}
    <small class="retry-filename">${esc(file.file)}</small>
    ${file.due ? '' : `<button class="button button--primary" data-action="retry.one" data-id="${file.id}">Queue for next check</button>`}
  </div>`;
}
