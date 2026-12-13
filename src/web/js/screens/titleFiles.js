// The Episodes section of the Title view (series): season blocks and their
// file rows. Pure HTML builders; title.js owns which seasons are open. Movie
// files live in the rows card instead, sharing the same per-file actions.
import { esc, episodeCode, middleTruncate } from '../utils.js';
import { icon } from '../icons.js';

// The per-file buttons for episode rows: Fetch plus Choose… while missing.
export function fileActions(m, f) {
  const sub = f.subtitle_name || '';
  if (f.has_subtitle) {
    return `<button type="button" class="button button--small button--quiet" data-action="title.preview" data-file="${f.id}" data-name="${esc(sub)}">Preview</button>
      <button type="button" class="button button--small button--quiet" data-action="title.delete" data-file="${f.id}" data-name="${esc(sub)}">Delete</button>`;
  }
  return `<button type="button" class="button button--small" data-action="fetch-file" data-id="${m.id}" data-file="${f.id}">Fetch</button>
    <button type="button" class="button button--small button--quiet" data-action="title.choose" data-id="${m.id}" data-file="${f.id}">Choose…</button>`;
}

// The title header handles Fetch; missing movie files only need Choose… here.
export function fileCardActions(m, f) {
  if (f.has_subtitle) return fileActions(m, f);
  return `<button type="button" class="button button--small button--quiet" data-action="title.choose" data-id="${m.id}" data-file="${f.id}">Choose…</button>`;
}

export function fileRow(m, f) {
  const sub = f.subtitle_name || '';
  const subLine = f.has_subtitle && sub
    ? `<span class="tv-file-sub" title="${esc(sub)}">${esc(middleTruncate(sub, 44))}</span>` : '';
  return `<div class="tv-file${f.has_subtitle ? ' is-have' : ''}">
    <span class="tv-file-code num">${episodeCode(f.season, f.episode)}</span>
    <span class="tv-file-main">
      <span class="tv-file-name" title="${esc(f.name)}">${esc(middleTruncate(f.name, 44))}</span>
      ${subLine}
    </span>
    <span class="tv-file-actions">${fileActions(m, f)}</span>
  </div>`;
}

function seasonBlock(m, g, isOpen) {
  const missing = g.withSubs < g.files.length;
  const action = (g.number !== null && missing)
    ? `<button type="button" class="button button--small" data-action="fetch-season" data-id="${m.id}" data-season="${g.number}">Fetch season</button>`
    : '';
  const note = g.number === null ? '<span class="tv-season-note">Rescan to sort these into seasons.</span>' : '';
  return `<details class="tv-season${missing ? '' : ' is-complete'}" data-season-key="${g.key}"${isOpen ? ' open' : ''}>
    <summary class="tv-season-head">
      <span class="tv-chev" aria-hidden="true">${icon('chevron')}</span>
      <span class="tv-season-title">${esc(g.label)}</span>
      <span class="tv-season-count num">${g.withSubs} of ${g.files.length}</span>
      ${action}${note}
    </summary>
    <div class="tv-season-body">${g.files.map(f => fileRow(m, f)).join('')}</div>
  </details>`;
}

// `groups` is groupBySeason(files), or null while no list is available yet.
export function episodesHTML(m, groups, openSeasons, missingOnly) {
  const body = groups
    ? groups.map(g => seasonBlock(m, g, openSeasons.has(g.key))).join('')
    : '<p class="text-dim">Loading files…</p>';
  return `<section class="tv-section${missingOnly ? ' missing-only' : ''}" id="episodes">
    <div class="tv-episode-head">
      <h3 tabindex="-1">Episodes</h3>
      <button type="button" class="button button--small" data-action="title.show-all">Show all episodes</button>
    </div>
    ${body}
  </section>`;
}
