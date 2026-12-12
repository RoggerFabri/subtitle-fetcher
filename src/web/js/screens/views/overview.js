// The Overview view: one wide row per title — 2:3 poster thumb left, name
// plus type and status line in the middle, added date right-aligned. No
// plot/quality/size columns: this app has none of those fields, and the
// spec forbids inventing them. Same late-art contract as the posters view
// (overviewHTML is pure markup, hydrateOverview fills the thumb slot once
// the art list resolves, fallback tile when the title has no poster).

import { esc, fmt, plural } from '../../utils.js';
import { coverageSentence } from '../../components/titleRow.js';
import { artURL, fallbackTile, pumpArt } from './kit.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// last_added is a fixed-format RFC3339 Zulu string; render it in UTC so the
// label never depends on the visitor's timezone. Empty (pre-migration rows)
// renders nothing.
function addedLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

// Library rows carry the coverage sentence; the Missing screen (fetch view)
// carries the missing count instead — for series that is exactly what the
// coverage sentence says, for movies it becomes "N file(s) missing".
function statusLine(m, opts) {
  if (opts?.actions === 'fetch' && m.type !== 'series') {
    const missing = Math.max((m.total_count || 0) - (m.subtitles_count || 0), 0);
    return `${fmt(missing)} ${plural(missing, 'file', 'files')} missing`;
  }
  return coverageSentence(m);
}

// One row. The Fetch button (only in the Missing screen's fetch view, and
// never for a complete title — same rule as the rows list and the grids)
// sits OUTSIDE the link: a button inside an <a> is invalid and steals the
// row's click.
function rowHTML(m, opts) {
  const type = m.type === 'series' ? 'Series' : 'Movie';
  const fetch = opts?.actions === 'fetch' && m.status !== 'complete'
    ? `<button type="button" class="button button--small button--primary view-card-fetch" data-action="fetch-title" data-id="${m.id}">Fetch</button>`
    : '';
  const added = addedLabel(m.last_added);
  const date = added
    ? `<time class="view-card-added" datetime="${esc(m.last_added)}">${added}</time>`
    : '';
  const mark = opts?.markFor?.(m) || '';
  return `<article class="view-card view-card--overview${mark ? ` ${mark}` : ''}" data-id="${m.id}">
  <a class="view-card-link" href="#/title/${m.id}">
    <div class="view-card-media"><img alt="" data-art="${m.id}"></div>
    <div class="view-card-body">
      <div class="view-card-name">${esc(m.name)}</div>
      <div class="view-card-meta">${type} · ${esc(statusLine(m, opts))}</div>
    </div>
    ${date}
  </a>
  ${fetch}
</article>`;
}

export function overviewHTML(items, opts = {}) {
  if (!items.length) return '';
  return `<div class="view-grid view-grid--overview">${items.map(m => rowHTML(m, opts)).join('')}</div>`;
}

// Fill every row's thumb slot once its poster resolves. Rows whose screen
// has been re-rendered away (isConnected false) are left alone. Art-less
// titles get the fallback tile in the media slot; titles WITH a poster get
// data-src — pumpArt starts an in-sight img at once, so its shimmer shows
// from first paint — and stay invisible until the screen's observeLazy
// reveals them.
export async function hydrateOverview(root, items) {
  const byId = new Map(items.map(m => [String(m.id), m]));
  await Promise.all([...root.querySelectorAll('img[data-art]')].map(async (img) => {
    const m = byId.get(img.dataset.art);
    if (!m) return;
    const url = await artURL(m.id, 'poster');
    if (!img.isConnected) return;
    if (url) {
      img.dataset.src = url;
      pumpArt(img);
      return;
    }
    const media = img.closest?.('.view-card-media');
    (media ?? img).innerHTML = fallbackTile(m.name);
  }));
}
