import { esc, fmt } from '../utils.js';
import { captionStrip } from './captionStrip.js';
import { icon } from '../icons.js';

export function coverageSentence(m) {
  const total = m.total_count || 0;
  const withSubs = m.subtitles_count || 0;
  if (m.type !== 'series') {
    if (!withSubs) return 'No subtitles';
    return withSubs >= total ? 'Has subtitles' : `${fmt(withSubs)} of ${fmt(total)} files subtitled`;
  }
  if (!total) return 'No episodes';
  const missing = total - withSubs;
  if (missing <= 0) return 'All subtitles available';
  return `${fmt(missing)} of ${fmt(total)} ${total === 1 ? 'episode' : 'episodes'} missing`;
}

export function coverageLabel(m) {
  const text = coverageSentence(m);
  return m.status === 'complete' ? `<span class="coverage-done">${icon('check')}${text}</span>` : text;
}

function newMarker(m) {
  if (m.is_new) return '<span class="title-new">New</span>';
  const n = m.new_episodes || 0;
  if (n > 0) return `<span class="title-new">+${fmt(n)} new ${n === 1 ? 'episode' : 'episodes'}</span>`;
  return '';
}

// Both screens offer the same actions in every layout. Keep the buttons
// outside the title link, and preserve the rows' action column when empty.
export function titleActions(m, context) {
  const row = context === 'row';
  const actionsClass = row ? 'title-row-actions' : 'view-card-actions';
  if (m.status === 'complete') return row ? `<div class="${actionsClass}"></div>` : '';
  const choose = m.type === 'movie'
    ? `<button type="button" class="button button--small button--quiet" aria-label="Choose subtitle" data-action="title.choose-movie" data-id="${m.id}">Choose…</button>`
    : '';
  return `<div class="${actionsClass}">
    <button type="button" class="button button--small${row ? ' row-fetch' : ''}" data-action="fetch-title" data-id="${m.id}">Fetch</button>
    ${choose}
  </div>`;
}

// One row of the Missing and Library lists. `mark` is the Missing screen's
// optional queue mark.
export function titleRow(m, { mark = '' } = {}) {
  const isSeries = m.type === 'series';
  const year = isSeries && m.year ? ` <span class="title-year">${esc(m.year)}</span>` : '';
  return `<article class="title-row${mark ? ` ${mark}` : ''}" data-id="${m.id}">
  <div class="title-row-main">
    <a class="title-row-link" href="#/title/${m.id}">${esc(m.name)}${year}</a>
    <p class="title-row-meta"><span>${isSeries ? 'Series' : 'Movie'}</span><span>${coverageLabel(m)}</span>${newMarker(m)}</p>
  </div>
  ${captionStrip(m)}
  ${titleActions(m, 'row')}
</article>`;
}
