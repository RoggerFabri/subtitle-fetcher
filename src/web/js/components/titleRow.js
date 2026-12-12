import { esc, fmt } from '../utils.js';
import { captionStrip } from './captionStrip.js';

export function coverageSentence(m) {
  const total = m.total_count || 0;
  const withSubs = m.subtitles_count || 0;
  if (m.type !== 'series') return withSubs >= total && total > 0 ? 'Has subtitles' : 'No subtitle';
  const missing = total - withSubs;
  if (missing <= 0) return `All ${fmt(total)} episodes have subtitles`;
  return `${fmt(missing)} of ${fmt(total)} ${total === 1 ? 'episode' : 'episodes'} missing`;
}

function newMarker(m) {
  if (m.is_new) return '<span class="title-new">New</span>';
  const n = m.new_episodes || 0;
  if (n > 0) return `<span class="title-new">+${fmt(n)} new ${n === 1 ? 'episode' : 'episodes'}</span>`;
  return '';
}

// One row of the Missing and Library lists. Pure: returns HTML. `mark` is an
// extra class the caller appends to the row (the Missing screen's queue marks).
export function titleRow(m, { action = true, showNew = true, secondary = '', mark = '' } = {}) {
  const isSeries = m.type === 'series';
  const year = isSeries && m.year ? ` <span class="title-year">${esc(m.year)}</span>` : '';
  const button = action && m.status !== 'complete'
    ? `<button type="button" class="button row-fetch" data-action="fetch-title" data-id="${m.id}">Fetch</button>`
    : '';
  return `<article class="title-row${mark ? ` ${mark}` : ''}" data-id="${m.id}">
  <div class="title-row-main">
    <a class="title-row-link" href="#/title/${m.id}">${esc(m.name)}${year}</a>
    <p class="title-row-meta"><span>${isSeries ? 'Series' : 'Movie'}</span><span>${coverageSentence(m)}</span>${showNew ? newMarker(m) : ''}</p>
  </div>
  ${captionStrip({ total: m.total_count || 0, withSubs: m.subtitles_count || 0 })}
  <div class="title-row-actions">${button}${secondary}</div>
</article>`;
}
