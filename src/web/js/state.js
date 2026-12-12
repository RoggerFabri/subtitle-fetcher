// Shared app state. Mutated by data.js, router.js, scan.js and fetching.js;
// screens read it and re-render on events (events.js).
export const state = {
  media: [],                 // apiMedia[] from /api/report, plus status: complete|partial|missing
  filesById: new Map(),      // mediaId → apiFile[] (loaded on demand)
  settings: null,            // raw GET /api/settings
  health: null,              // raw GET /api/health
  loaded: false,             // true once loadAll has finished (successfully or not)
  loadError: null,           // message when the first load failed
  route: { name: 'library', params: {}, base: 'library' },
  scan: { running: false, current: 0, total: 0, source: '' },
  busy: new Set(),           // busy keys, see fetching.js busyKey
  justFilled: new Set(),     // media ids whose caption strip should animate once
};
