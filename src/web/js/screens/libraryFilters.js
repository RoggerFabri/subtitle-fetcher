// Shared title filters for Library and Missing, with injected storage.
const LIBRARY_FILTERS_KEY = 'sf.library.filters';
const MISSING_FILTERS_KEY = 'sf.missing.filters';
const TYPE_KEY = 'sf.title.type';
const LEGACY_MISSING_TYPE_KEY = 'sf.missing.type';

const TYPES = ['all', 'movie', 'series'];
const SUBS = ['all', 'complete', 'partial', 'none'];
const TRI = ['any', 'yes', 'no'];
const SORTS = ['name', 'recent', 'coverage', 'new'];

export function defaultFilters(scope = 'library') {
  return { q: '', type: 'all', subs: 'all', imdb: 'any', nfo: 'any', newOnly: false, sort: scope === 'missing' ? 'new' : 'name' };
}

function pick(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function subtitleFilter(value, missing) {
  return missing && value === 'complete' ? 'all' : pick(value, SUBS, 'all');
}

function sanitize(raw, scope) {
  const d = defaultFilters(scope);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return d;
  d.q = typeof raw.q === 'string' ? raw.q : d.q;
  d.subs = subtitleFilter(raw.subs, scope === 'missing');
  d.imdb = pick(raw.imdb, TRI, d.imdb);
  d.nfo = pick(raw.nfo, TRI, d.nfo);
  d.newOnly = typeof raw.newOnly === 'boolean' ? raw.newOnly : d.newOnly;
  d.sort = pick(raw.sort, SORTS, d.sort);
  return d;
}

function readStored(storage, key) {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function readPreferences(storage, key) {
  try {
    return JSON.parse(readStored(storage, key));
  } catch {
    return null;
  }
}

export function loadFilters(storage, scope = 'library') {
  const missing = scope === 'missing';
  const raw = readPreferences(storage, missing ? MISSING_FILTERS_KEY : LIBRARY_FILTERS_KEY);
  const filters = sanitize(raw, scope);
  const sharedType = readStored(storage, TYPE_KEY);
  if (TYPES.includes(sharedType)) {
    filters.type = sharedType;
  } else {
    const legacyLibrary = missing ? readPreferences(storage, LIBRARY_FILTERS_KEY) : raw;
    if (TYPES.includes(legacyLibrary?.type)) {
      filters.type = legacyLibrary.type;
    } else {
      const legacyType = readStored(storage, LEGACY_MISSING_TYPE_KEY);
      filters.type = legacyType === 'movies' ? 'movie' : pick(legacyType, TYPES, 'all');
    }
  }
  return filters;
}

function writeStored(storage, key, value) {
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function saveFilters(storage, filters, scope = 'library', typeChanged = false) {
  const missing = scope === 'missing';
  const { type, ...preferences } = filters;
  preferences.subs = subtitleFilter(preferences.subs, missing);

  // Scope-only edits may come from a tab with an out-of-date type.
  const wroteType = typeChanged && writeStored(storage, TYPE_KEY, pick(type, TYPES, 'all'));
  if (!missing && !wroteType && !TYPES.includes(readStored(storage, TYPE_KEY))) {
    // Retain the old choice until a shared value has actually been persisted.
    const legacyType = readPreferences(storage, LIBRARY_FILTERS_KEY)?.type;
    if (TYPES.includes(legacyType)) preferences.type = legacyType;
  }

  writeStored(storage, missing ? MISSING_FILTERS_KEY : LIBRARY_FILTERS_KEY, JSON.stringify(preferences));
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

export function applyFilters(media, f, scope = 'library') {
  const missing = scope === 'missing';
  const q = (f.q || '').trim().toLowerCase();
  const subsFilter = subtitleFilter(f.subs, missing);
  const out = (Array.isArray(media) ? media : []).filter((m) => {
    const subs = m.subtitles_count || 0;
    if (!m.total_count || (missing && subs >= m.total_count)) return false;
    if (q && !String(m.name || '').toLowerCase().includes(q)) return false;
    if (f.type !== 'all' && m.type !== f.type) return false;
    if (subsFilter === 'complete' && subs < m.total_count) return false;
    if (subsFilter === 'partial' && !(subs > 0 && subs < m.total_count)) return false;
    if (subsFilter === 'none' && subs !== 0) return false;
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
