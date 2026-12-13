// The Banners view: one wide 5.4:1 backdrop card per title, name and meta
// under the art. Same late-art contract as the posters view (bannersHTML is
// pure markup, hydrateBanners fills the art slot once the art list
// resolves) — only the aspect class and the art preference differ: a
// backdrop when the title has one, its poster otherwise, fallback tile when
// it has neither.

import { esc } from '../../utils.js';
import { coverageLabel } from '../../components/titleRow.js';
import { captionStrip } from '../../components/captionStrip.js';
import { artURL, fallbackTile, pumpArt } from './kit.js';

// One card. The Fetch button (only in the Missing screen's fetch view, and
// never for a complete title — same rule as the rows list and posters) sits
// OUTSIDE the link: a button inside an <a> is invalid and steals the click.
function cardHTML(m, opts) {
  const year = m.year ? ` · ${esc(m.year)}` : '';
  const type = m.type === 'series' ? 'Series' : 'Movie';
  const fetch = opts?.actions === 'fetch' && m.status !== 'complete'
    ? `<button type="button" class="button button--small button--primary view-card-fetch" data-action="fetch-title" data-id="${m.id}">Fetch</button>`
    : '';
  const mark = opts?.markFor?.(m) || '';
  return `<article class="view-card view-card--banner${mark ? ` ${mark}` : ''}" data-id="${m.id}">
  <a class="view-card-link" href="#/title/${m.id}">
    <div class="view-card-media"><img alt="" data-art="${m.id}"></div>
    <div class="view-card-name">${esc(m.name)}</div>
    <div class="view-card-meta">${type}${year} · ${coverageLabel(m)}</div>
    ${captionStrip(m)}
  </a>
  ${fetch}
</article>`;
}

export function bannersHTML(items, opts = {}) {
  if (!items.length) return '';
  return `<div class="view-grid view-grid--banners">${items.map(m => cardHTML(m, opts)).join('')}</div>`;
}

// Fill every card's art slot once its backdrop resolves (artURL falls back
// to the poster, then null). Cards whose screen has been re-rendered away
// (isConnected false) are left alone. Art-less titles get the fallback tile
// in the media slot; titles WITH art get data-src — pumpArt starts an
// in-sight img at once, so its shimmer shows from first paint — and stay
// invisible until the screen's observeLazy reveals them.
export async function hydrateBanners(root, items) {
  const byId = new Map(items.map(m => [String(m.id), m]));
  await Promise.all([...root.querySelectorAll('img[data-art]')].map(async (img) => {
    const m = byId.get(img.dataset.art);
    if (!m) return;
    const url = await artURL(m.id, 'backdrop');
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
