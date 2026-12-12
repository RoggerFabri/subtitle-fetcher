// The Episodes / File section of the Title view: season blocks and file rows.
// Pure HTML builders; title.js owns which seasons are open.
import { esc, episodeCode, middleTruncate } from '../utils.js';
import { icon } from '../icons.js';

export function fileRow(m, f, withCode) {
  const code = withCode ? episodeCode(f.season, f.episode) : '';
  const sub = f.subtitle_name || '';
  const subLine = f.has_subtitle && sub
    ? `<span class="tv-file-sub" title="${esc(sub)}">${esc(middleTruncate(sub, 44))}</span>` : '';
  let actions;
  if (f.has_subtitle) {
    actions = `<button type="button" class="button button--small button--quiet" data-action="title.preview" data-file="${f.id}" data-name="${esc(sub)}">Preview</button>
      <button type="button" class="button button--small button--quiet" data-action="title.delete" data-file="${f.id}" data-name="${esc(sub)}">Delete</button>`;
  } else {
    actions = `<button type="button" class="button button--small" data-action="fetch-file" data-id="${m.id}" data-file="${f.id}">Fetch</button>
      <button type="button" class="button button--small button--quiet" data-action="title.choose" data-id="${m.id}" data-file="${f.id}">Choose…</button>`;
  }
  return `<div class="tv-file${f.has_subtitle ? ' is-have' : ''}${withCode ? '' : ' tv-file--solo'}">
    ${withCode ? `<span class="tv-file-code num">${code}</span>` : ''}
    <span class="tv-file-main">
      <span class="tv-file-name" title="${esc(f.name)}">${esc(middleTruncate(f.name, 44))}</span>
      ${subLine}
    </span>
    <span class="tv-file-actions">${actions}</span>
  </div>`;
}

function seasonBlock(m, g, isOpen) {
  const missing = g.files.some(f => !f.has_subtitle);
  const action = (g.number !== null && missing)
    ? `<button type="button" class="button button--small" data-action="fetch-season" data-id="${m.id}" data-season="${g.number}">Fetch season</button>`
    : '';
  const note = g.number === null ? '<span class="tv-season-note">Rescan to sort these into seasons.</span>' : '';
  return `<details class="tv-season" data-season-key="${g.key}"${isOpen ? ' open' : ''}>
    <summary class="tv-season-head">
      <span class="tv-chev" aria-hidden="true">${icon('chevron')}</span>
      <span class="tv-season-title">${esc(g.label)}</span>
      <span class="tv-season-count num">${g.withSubs} of ${g.files.length}</span>
      ${action}${note}
    </summary>
    <div class="tv-season-body">${g.files.map(f => fileRow(m, f, true)).join('')}</div>
  </details>`;
}

// `groups` is groupBySeason(files), or null while no list is available yet.
export function episodesHTML(m, isSeries, groups, openSeasons) {
  const heading = isSeries ? 'Episodes' : 'File';
  if (!groups) {
    return `<section class="tv-section"><h3>${heading}</h3><p class="text-dim">Loading files…</p></section>`;
  }
  if (!isSeries) {
    const rows = groups.flatMap(g => g.files).map(f => fileRow(m, f, false)).join('');
    return `<section class="tv-section"><h3>${heading}</h3><div class="tv-files">${rows}</div></section>`;
  }
  return `<section class="tv-section"><h3>${heading}</h3>${groups.map(g => seasonBlock(m, g, openSeasons.has(g.key))).join('')}</section>`;
}
