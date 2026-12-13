import { state } from './state.js';
import { emit } from './events.js';

const SETTINGS_SECTIONS = ['providers', 'library', 'backup', 'appearance'];
const HOME = { name: 'library', params: {} };

export function parseHash(hash) {
  const parts = String(hash || '').replace(/^#\/?/, '').split('/').filter(Boolean);
  switch (parts[0]) {
    case 'library':
      return { name: 'library', params: {} };
    case 'missing':
      return { name: 'missing', params: {} };
    case 'activity':
      return { name: 'activity', params: /^\d+$/.test(parts[1] || '') ? { id: Number(parts[1]) } : {} };
    case 'retry':
      return { name: 'retry', params: {} };
    case 'settings': {
      const section = SETTINGS_SECTIONS.includes(parts[1]) ? parts[1] : 'providers';
      return { name: 'settings', params: { section } };
    }
    case 'title': {
      const id = /^\d+$/.test(parts[1] || '') ? Number(parts[1]) : NaN;
      return Number.isFinite(id) ? { name: 'title', params: { id } } : { ...HOME, params: {} };
    }
    default:
      return { ...HOME, params: {} };
  }
}

// A title opens over the screen it came from, so the route remembers that
// screen as `base`; the base stays mounted (and scrolled) underneath.
export function nextRoute(prev, parsed) {
  if (parsed.name === 'retry') return { ...parsed, base: 'missing' };
  if (parsed.name === 'title' || parsed.name === 'activity') {
    return { ...parsed, base: prev ? prev.base : 'library' };
  }
  return { ...parsed, base: parsed.name };
}

// Reads the route from the URL. Fragments that are not routes (the skip
// link's "#screen") are ignored so they never switch screens.
export function syncFromLocation() {
  const hash = location.hash;
  if (hash && !hash.startsWith('#/')) return;
  state.route = nextRoute(state.route, parseHash(hash));
  emit('route', state.route);
}

// In-app navigation pushes entries tagged { sf: true }: an entry with that tag
// always has an in-app entry before it, which is what closePanel relies on.
export function startRouter() {
  window.addEventListener('popstate', syncFromLocation);
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#/"]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
    e.preventDefault();
    navigate(a.getAttribute('href'));
  });
  syncFromLocation();
}

// Title → title replaces the entry, so one close always returns to the list.
export function navigate(hash) {
  if (location.hash === hash) return;
  if (state.route.name === 'retry' && hash === '#/missing') return closePanel();
  if (['title', 'activity'].includes(state.route.name) && parseHash(hash).name === state.route.name) {
    history.replaceState(history.state, '', hash);
  } else {
    history.pushState({ sf: true }, '', hash);
  }
  syncFromLocation();
}

// Panel close agrees with phone Back. A deep link has no in-app history.
export function closePanel() {
  if (!['title', 'retry', 'activity'].includes(state.route.name)) return;
  if (history.state?.sf) {
    history.back();
  } else {
    history.replaceState(null, '', `#/${state.route.base}`);
    syncFromLocation();
  }
}
