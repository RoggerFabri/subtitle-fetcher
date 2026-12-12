// Card kit for the library views (posters, banners, overview). Shared by the
// renderers in Tasks 4-6: one art cache, fallback tiles for image-less titles,
// and one lazy-reveal observer per rendered view.

import { esc } from '../../utils.js';

// The backend normalises art labels to "Poster"/"Backdrop"/"Thumb" (nfo.go
// artLabelAndRank); match those, never filename stems. Series folders often
// ship only season posters ("Season 1 Poster" for season01-poster.jpg), so
// the lowest-numbered one stands in when there is no real poster.
const BACKDROP_LABEL = 'Backdrop';
const POSTER_LABEL = 'Poster';
const SEASON_POSTER = /^Season (\d+) Poster/;

// The lowest-numbered season poster, or null. Numeric compare, so Season 2
// beats Season 10 regardless of list order.
function seasonPoster(list) {
  let best = null;
  let bestNo = Infinity;
  for (const a of list) {
    const m = SEASON_POSTER.exec(a.label || '');
    if (m && Number(m[1]) < bestNo) { bestNo = Number(m[1]); best = a; }
  }
  return best;
}

// mediaId -> Promise<Array>. Kept module-level so scrolling back never
// refetches and the grid (poster) and overview (backdrop) views of the same
// title share ONE request. The raw item list is cached, NOT the picked URL:
// the label pick happens per call, so the same mediaId can resolve to a
// poster for one view and a backdrop for another. Failures cache [] too,
// so an empty folder (or an offline fetch) stays resolved without retries.
const artListCache = new Map();

function artList(mediaId) {
  if (!artListCache.has(mediaId)) {
    artListCache.set(mediaId, fetch(`/api/media/${mediaId}/art?list=1`)
      .then(res => (res.ok ? res.json() : Promise.reject(new Error('art list failed'))))
      .then(({ items }) => items || [])
      .catch(() => []));
  }
  return artListCache.get(mediaId);
}

export async function artURL(mediaId, prefer) {
  const list = await artList(mediaId);
  const poster = list.find(a => a.label === POSTER_LABEL) || seasonPoster(list);
  const wanted = prefer === 'backdrop'
    ? list.find(a => a.label === BACKDROP_LABEL) || poster
    : poster;
  if (!wanted) return null;
  return `/api/media/${mediaId}/art?name=${encodeURIComponent(wanted.name)}`;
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

// One observer for a rendered view: each img[data-src] starts loading when it
// scrolls into sight, and reveals once the image has actually arrived (warm
// cache reveals immediately). Returns the disconnect the screen calls on
// re-render, so a view switch never leaks observers or reveals stale cards.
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
      if (!card) continue;
      card.classList.add('is-loading');
      const reveal = () => {
        card.classList.remove('is-loading');
        card.classList.add('is-in');
      };
      if (img.complete) {
        reveal();
      } else {
        img.addEventListener('load', reveal, { once: true });
        // Broken art: no reveal (the img stays hidden), but the shimmer must
        // stop — the card was never revealed, so drop only the loading mark.
        img.addEventListener('error', () => card.classList.remove('is-loading'), { once: true });
      }
    }
  });
  for (const img of root.querySelectorAll('img[data-src]')) observer.observe(img);
  return () => observer.disconnect();
}
