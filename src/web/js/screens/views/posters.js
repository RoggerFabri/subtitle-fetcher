// The Posters view: an auto-fill grid of 2:3 portrait cards, one per title.
// Pure markup first (postersHTML), art second (hydratePosters) — whether a
// title has a poster is only known after the art list resolves, so every card
// ships an empty art slot and hydration fills it with the poster's data-src
// (for kit.observeLazy to reveal) or the fallback tile.

import { esc } from '../../utils.js';
import { coverageLabel } from '../../components/titleRow.js';
import { captionStrip } from '../../components/captionStrip.js';
import { artURL, fallbackTile, pumpArt } from './kit.js';

// One card. The Fetch button (only in the Missing screen's fetch view, and
// never for a complete title — same rule as the rows list) sits OUTSIDE the
// link: a button inside an <a> is invalid and steals the card's click.
function cardHTML(m, opts) {
  const year = m.year ? ` · ${esc(m.year)}` : '';
  const type = m.type === 'series' ? 'Series' : 'Movie';
  const fetch = opts?.actions === 'fetch' && m.status !== 'complete'
    ? `<button type="button" class="button button--small button--primary view-card-fetch" data-action="fetch-title" data-id="${m.id}">Fetch</button>`
    : '';
  const mark = opts?.markFor?.(m) || '';
  return `<article class="view-card view-card--poster${mark ? ` ${mark}` : ''}" data-id="${m.id}">
  <a class="view-card-link" href="#/title/${m.id}">
    <div class="view-card-media"><img alt="" data-art="${m.id}"></div>
    <div class="view-card-name">${esc(m.name)}</div>
    <div class="view-card-meta">${type}${year} · ${coverageLabel(m)}</div>
    ${captionStrip(m)}
  </a>
  ${fetch}
</article>`;
}

export function postersHTML(items, opts = {}) {
  if (!items.length) return '';
  return `<div class="view-grid view-grid--posters">${items.map(m => cardHTML(m, opts)).join('')}</div>`;
}

// Fill every card's art slot once its poster resolves. Cards whose screen has
// been re-rendered away (isConnected false) are left alone. Art-less titles
// get the fallback tile in the media slot; titles WITH art get data-src —
// pumpArt starts an in-sight img at once, so its shimmer shows from first
// paint — and stay invisible until the screen's observeLazy reveals them.
export async function hydratePosters(root, items) {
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
