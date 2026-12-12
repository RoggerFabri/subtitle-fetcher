// Pure filter logic for the Library screen: no DOM, no storage of its own.
// loadFilters/saveFilters take the storage object so tests can pass a plain one.

export const FILTERS_KEY = 'sf.library.filters';

const TYPES = ['all', 'movie', 'series'];
const SUBS = ['all', 'complete', 'partial', 'none'];
const TRI = ['any', 'yes', 'no'];
const SORTS = ['name', 'recent', 'coverage', 'new'];

export function defaultFilters() {
  return { q: '', type: 'all', subs: 'all', imdb: 'any', nfo: 'any', newOnly: false, sort: 'name' };
}

function pick(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function sanitize(raw) {
  const d = defaultFilters();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return d;
  return {
    q: typeof raw.q === 'string' ? raw.q : d.q,
    type: pick(raw.type, TYPES, d.type),
    subs: pick(raw.subs, SUBS, d.subs),
    imdb: pick(raw.imdb, TRI, d.imdb),
    nfo: pick(raw.nfo, TRI, d.nfo),
    newOnly: typeof raw.newOnly === 'boolean' ? raw.newOnly : d.newOnly,
    sort: pick(raw.sort, SORTS, d.sort),
  };
}

export function loadFilters(storage) {
  let raw = null;
  try {
    raw = JSON.parse(storage.getItem(FILTERS_KEY));
  } catch {
    return defaultFilters();
  }
  return sanitize(raw);
}

export function saveFilters(storage, filters) {
  storage.setItem(FILTERS_KEY, JSON.stringify(filters));
}

const isNew = (m) => Boolean(m.is_new) || (m.new_episodes || 0) > 0;
const coverageOf = (m) => (m.subtitles_count || 0) / (m.total_count || 1);
const collator = new Intl.Collator('en', { sensitivity: 'base' });
const byName = (a, b) => collator.compare(String(a.name || ''), String(b.name || ''));

// last_added is an RFC3339 Zulu string ('2026-12-12T10:48:00Z'): fixed format,
// so lexical order is chronological. Newest first, empty values last.
const byRecent = (a, b) => {
  if (!a.last_added && !b.last_added) return 0;
  if (!a.last_added) return 1;
  if (!b.last_added) return -1;
  if (a.last_added === b.last_added) return 0;
  return a.last_added < b.last_added ? 1 : -1;
};

export function applyFilters(media, f) {
  const q = (f.q || '').trim().toLowerCase();
  let out = (Array.isArray(media) ? media : []).filter((m) => {
    if (!m.total_count) return false;                       // titles without files
    if (q && !String(m.name || '').toLowerCase().includes(q)) return false;
    if (f.type !== 'all' && m.type !== f.type) return false;
    const subs = m.subtitles_count || 0;
    if (f.subs === 'complete' && subs < m.total_count) return false;
    if (f.subs === 'partial' && !(subs > 0 && subs < m.total_count)) return false;
    if (f.subs === 'none' && subs !== 0) return false;
    if (f.imdb !== 'any' && Boolean(m.imdb_id) !== (f.imdb === 'yes')) return false;
    if (f.nfo !== 'any' && Boolean(m.has_nfo) !== (f.nfo === 'yes')) return false;
    if (f.newOnly && !isNew(m)) return false;
    return true;
  });
  switch (f.sort) {
    case 'recent':
      out.sort((a, b) => byRecent(a, b) || byName(a, b));
      break;
    case 'coverage':
      out.sort((a, b) => coverageOf(a) - coverageOf(b) || byName(a, b));
      break;
    case 'new':
      out.sort((a, b) => {
        if (isNew(a) !== isNew(b)) return isNew(a) ? -1 : 1;
        return byRecent(a, b) || byName(a, b);
      });
      break;
    case 'name':
      out.sort(byName);
      break;
  }
  return out;
}

// Filters the user can see as chips: everything except the search text, sort
// and type — the type toggle is always on screen and shows its own state.
export function activeFilterCount(f) {
  const d = defaultFilters();
  let n = 0;
  for (const key of ['subs', 'imdb', 'nfo', 'newOnly']) {
    if (f[key] !== d[key]) n++;
  }
  return n;
}
