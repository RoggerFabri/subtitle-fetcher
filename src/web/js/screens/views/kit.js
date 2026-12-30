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

export function hydrateCovers(root) {
  for (const tile of root.querySelectorAll('[data-cover]')) {
    artURL(Number(tile.dataset.cover), 'poster').then(url => {
      if (!url || !tile.isConnected) return;
      const img = new Image();
      img.alt = '';
      img.loading = 'lazy';
      img.src = url;
      tile.replaceChildren(img);
    });
  }
}

// Deterministic djb2 over the name; hue drives the fallback tile gradient.
function hash(name) {
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// Trailing "(2019)" of a folder name; same shape as yearSuffixRe in autoimdb.go.
const YEAR_SUFFIX = /^(.+?)\s*\(\d{4}\)\s*$/;

// Initials markup for a title with no art: first letter or digit of the first
// two words, year suffix ignored. The gradient hue is derived in oklch from
// the name hash, so the same title always gets the same tile.
export function fallbackTile(name) {
  const words = String(name ?? '').replace(YEAR_SUFFIX, '$1').split(/\s+/);
  const initials = words.map(w => w.match(/[\p{L}\p{N}]/u)?.[0]).filter(Boolean)
    .slice(0, 2).join('').toUpperCase();
  const hue = hash(String(name ?? '')) % 360;
  return `<div class="view-card-tile" style="--tile-hue:${hue}" aria-hidden="true">${esc(initials)}</div>`;
}

// Imgs currently in the viewport, filled by the observer callback and
// consulted by pumpArt. A WeakSet, so imgs of replaced renders get GC'd
// along with the nodes.
const intersecting = new WeakSet();

// Start one art img: assign its src, mark the card loading, reveal once the
// image has actually arrived (warm cache reveals at once), drop the shimmer
// on error. Callers have checked data-src exists.
function startArt(img, card) {
  img.src = img.dataset.src;
  delete img.dataset.src;
  if (!card) return;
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

// Called by the hydrators the moment data-src lands: an img already in sight
// starts loading (and shimmering) at once, instead of waiting for the whole
// grid's art lists to resolve. Off-screen or replaced imgs no-op — the
// observer catches them on the next entry, or isConnected covers the
// fallback-tile replacement.
export function pumpArt(img) {
  if (!img?.isConnected || !intersecting.has(img) || !img.dataset?.src) return;
  startArt(img, img.closest?.('.view-card'));
}

// One observer for a rendered view: watches every img[data-art] (present
// from first paint, before any art list resolves). An img that scrolls into
// sight starts loading when its data-src is there — now (observer callback)
// or later (a hydrator's pumpArt) — and reveals once the image has actually
// arrived (warm cache reveals immediately). Returns the disconnect the screen
// calls on re-render, so a view switch never leaks observers or reveals
// stale cards.
export function observeLazy(root) {
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const img = entry.target;
      if (!entry.isIntersecting) {
        intersecting.delete(img);
        continue;
      }
      intersecting.add(img);
      if (img.dataset?.src) startArt(img, img.closest?.('.view-card'));
      // Still art-less: a hydrator's pumpArt starts it when data-src lands.
    }
  });
  for (const img of root.querySelectorAll('img[data-art]')) observer.observe(img);
  return () => observer.disconnect();
}
