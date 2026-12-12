// Card kit for the library views (posters, banners, overview). Shared by the
// renderers in Tasks 4-6: one art cache, fallback tiles for image-less titles,
// and one lazy-reveal observer per rendered view.

import { esc } from '../../utils.js';

// The backend normalises art labels to "Poster"/"Backdrop"/"Thumb" (nfo.go
// artLabelAndRank); match those, never filename stems.
const BACKDROP_LABEL = 'Backdrop';
const POSTER_LABEL = 'Poster';

// mediaId -> Promise<string|null>. Kept module-level so scrolling back never
// refetches; the promise is cached, so concurrent callers share one request
// and a null result sticks too (an empty folder stays empty).
const artCache = new Map();

export function artURL(mediaId, prefer) {
  if (!artCache.has(mediaId)) {
    artCache.set(mediaId, fetch(`/api/media/${mediaId}/art?list=1`)
      .then(res => (res.ok ? res.json() : Promise.reject(new Error('art list failed'))))
      .then(({ items }) => {
        const list = items || [];
        const wanted = prefer === 'backdrop'
          ? list.find(a => a.label === BACKDROP_LABEL) || list.find(a => a.label === POSTER_LABEL)
          : list.find(a => a.label === POSTER_LABEL);
        if (!wanted) return null;
        return `/api/media/${mediaId}/art?name=${encodeURIComponent(wanted.name)}`;
      })
      .catch(() => null));
  }
  return artCache.get(mediaId);
}

// Deterministic djb2 over the name; hue drives the fallback tile gradient.
function hash(name) {
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// Initials markup for a title with no art: gradient hue derived in oklch from
// the name hash, so the same title always gets the same tile.
export function fallbackTile(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  const initials = words.slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const hue = hash(String(name ?? '')) % 360;
  return `<div class="view-card-tile" style="--tile-hue:${hue}" aria-hidden="true">${esc(initials)}</div>`;
}

// One observer for a rendered view: each img[data-src] reveals when it
// scrolls into sight. Returns the disconnect the screen calls on re-render,
// so a view switch never leaks observers or reveals stale cards.
export function observeLazy(root) {
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const img = entry.target;
      const src = img.dataset?.src;
      if (!src) continue;
      img.src = src;
      delete img.dataset.src;
      const card = img.closest?.('.view-card');
      if (card) card.classList.add('is-in');
    }
  });
  for (const img of root.querySelectorAll('img[data-src]')) observer.observe(img);
  return () => observer.disconnect();
}
