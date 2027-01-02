// Pure settings model: no DOM, imported by settings.js and the unit tests.
// GET /api/settings and POST /api/settings use different names for the
// OpenSubtitles key (api_key vs openSubtitles_api_key); toDraft/toPayload
// hide that from the screen.

export const PROVIDERS = {
  opensubtitles: {
    label: 'OpenSubtitles',
    fields: [
      { key: 'username', label: 'Username' },
      { key: 'password', label: 'Password', secret: true },
      { key: 'apiKey', label: 'API key' },
    ],
    keyUrl: 'https://www.opensubtitles.com/en/consumers',
    note: 'Free accounts get a daily download limit.',
  },
  subdl: {
    label: 'SubDL',
    fields: [{ key: 'apiKey', label: 'API key' }],
    keyUrl: 'https://subdl.com/panel/api',
  },
  wyzie: {
    label: 'Wyzie',
    fields: [{ key: 'apiKey', label: 'API key' }],
    keyUrl: 'https://sub.wyzie.io/redeem',
    note: 'Needs an IMDb id to find subtitles.',
  },
  subsource: {
    label: 'SubSource',
    fields: [{ key: 'apiKey', label: 'API key' }],
    keyUrl: 'https://subsource.net/api-docs',
    note: 'Free key: 7,200 requests a day. Searches by season; the episode is matched inside the download.',
  },
};

export const AUTO_SCAN_OPTIONS = [
  { value: '0', label: 'Off' },
  { value: '15m', label: 'Every 15 minutes' },
  { value: '30m', label: 'Every 30 minutes' },
  { value: '1h', label: 'Every hour' },
  { value: '2h', label: 'Every 2 hours' },
  { value: '6h', label: 'Every 6 hours' },
  { value: '12h', label: 'Every 12 hours' },
  { value: '24h', label: 'Every 24 hours' },
];

// Options for the auto-scan select. A value the server holds that is not in
// the list (an env-sourced interval, say) is kept, after Off, with its raw
// label, so the current choice is always selectable and visible.
export function autoScanOptions(current) {
  if (AUTO_SCAN_OPTIONS.some(o => o.value === current)) return AUTO_SCAN_OPTIONS;
  return [AUTO_SCAN_OPTIONS[0], { value: current, label: String(current) }, ...AUTO_SCAN_OPTIONS.slice(1)];
}

// Raw GET /api/settings body → editable draft.
export function toDraft(settings) {
  const s = settings || {};
  const order = Array.isArray(s.provider_order) ? [...s.provider_order] : Object.keys(PROVIDERS);
  const providers = {};
  for (const name of order) {
    const p = s[name] || {};
    const fields = { enabled: p.enabled !== false };
    for (const f of PROVIDERS[name]?.fields || []) {
      if (f.key === 'apiKey') fields.apiKey = p.api_key || '';
      else fields[f.key] = p[f.key] || '';
    }
    providers[name] = fields;
  }
  return {
    order,
    workers: s.workers ?? 0,
    autoScan: String(s.auto_scan_interval ?? '0'),
    tmdbKey: s.tmdb_api_key || '',
    providers,
  };
}

// Draft → POST /api/settings body. The server ignores empty strings, so an
// untouched secret field (or one showing its "Saved" placeholder) keeps the
// stored value; there is no way to clear a field, and none is offered.
export function toPayload(draft) {
  const workers = Number(draft.workers);
  const payload = {
    provider_order: [...draft.order],
    workers: Number.isFinite(workers) && workers >= 1 && workers <= 50 ? workers : undefined,
    auto_scan_interval: draft.autoScan,
    tmdb_api_key: draft.tmdbKey,
  };
  for (const name of draft.order) {
    const f = draft.providers[name] || {};
    if (name === 'opensubtitles') {
      payload.opensubtitles = {
        enabled: Boolean(f.enabled),
        username: f.username || '',
        password: f.password || '',
        openSubtitles_api_key: f.apiKey || '',
      };
    } else {
      payload[name] = { enabled: Boolean(f.enabled), api_key: f.apiKey || '' };
    }
  }
  if (payload.workers === undefined) delete payload.workers;
  return payload;
}

// New order with `name` moved one step (dir -1 up, +1 down); unchanged at the
// ends or for an unknown name. Never mutates the input.
export function moveProvider(order, name, dir) {
  const i = order.indexOf(name);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= order.length) return [...order];
  const out = [...order];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

function eq(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(k => eq(a[k], b[k]));
}

// True when the draft differs from the saved settings. Workers is compared as
// a string because the number input hands back text while typing.
export function isDirty(a, b) {
  return !eq({ ...a, workers: String(a.workers ?? '') }, { ...b, workers: String(b.workers ?? '') });
}

// What the screen should show after data arrives. A dirty draft is never
// touched; a clean one follows the saved settings; a missing one is built.
// Section switches remount the screen, so this keeps edits across remounts.
export function nextDraft({ draft, dirty, settings }) {
  if (!draft) return { draft: toDraft(settings), dirty: false };
  if (dirty) return { draft, dirty: true };
  const fresh = toDraft(settings);
  return isDirty(draft, fresh) ? { draft: fresh, dirty: false } : { draft, dirty };
}

// What the screen should hold after a save POST succeeds and loadAll has run.
// The server could not be re-read (loadError): the edited draft is what the
// server now holds, so keep it and its dirty bar — a re-save is a safe retry —
// instead of rebuilding from stale or absent settings. Otherwise the save
// landed and the draft becomes the freshly saved settings.
export function afterSave({ loadError, draft, settings }) {
  if (loadError) return { draft, dirty: true };
  return { draft: toDraft(settings), dirty: false };
}

// Inline result line for POST /api/health/provider-test (always 200 JSON:
// {ok:true,…} or {ok:false,error}).
export function testResultText(name, res) {
  if (!res || res.ok !== true) {
    return `Couldn't connect: ${res?.error || 'the server did not answer'}`;
  }
  if (name === 'opensubtitles' && res.remaining_downloads != null) {
    return `Connected. ${Number(res.remaining_downloads).toLocaleString('en')} downloads left today.`;
  }
  return 'Connected.';
}

// Per-provider test outcomes keyed by provider name. A re-render (a row move or
// a section switch) reads this map, so a result that finishes after a re-render
// still shows on the live row instead of stranding 'Testing…' on a detached
// node. Returns a new map; never mutates `results`.
export function setTest(results, name, text) {
  return { ...results, [name]: text };
}
