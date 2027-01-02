import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDERS, AUTO_SCAN_OPTIONS, autoScanOptions,
  toDraft, toPayload, moveProvider, isDirty, testResultText, nextDraft, afterSave, setTest,
} from '../../src/web/js/screens/settingsModel.js';

// A raw GET /api/settings body, as the server sends it.
const sample = {
  provider_order: ['opensubtitles', 'subdl', 'wyzie'],
  workers: 5,
  auto_scan_interval: '30m',
  tmdb_api_key: 'tmdb-key',
  opensubtitles: { enabled: true, username: 'rogger', password: '', api_key: 'os-key' },
  subdl: { enabled: false, api_key: 'subdl-key' },
  wyzie: { enabled: true, api_key: '' },
};

test('PROVIDERS describes each provider, its fields and key link', () => {
  assert.equal(PROVIDERS.opensubtitles.label, 'OpenSubtitles');
  assert.deepEqual(
    PROVIDERS.opensubtitles.fields.map(f => [f.key, f.label, Boolean(f.secret)]),
    [['username', 'Username', false], ['password', 'Password', true], ['apiKey', 'API key', false]],
  );
  assert.equal(PROVIDERS.opensubtitles.keyUrl, 'https://www.opensubtitles.com/en/consumers');
  assert.deepEqual(PROVIDERS.subdl.fields.map(f => f.key), ['apiKey']);
  assert.equal(PROVIDERS.subdl.keyUrl, 'https://subdl.com/panel/api');
  assert.deepEqual(PROVIDERS.wyzie.fields.map(f => f.key), ['apiKey']);
  assert.equal(PROVIDERS.wyzie.keyUrl, 'https://sub.wyzie.io/redeem');
});

test('toDraft keeps order, workers, interval, TMDB key and provider fields', () => {
  const draft = toDraft(sample);
  assert.deepEqual(draft.order, ['opensubtitles', 'subdl', 'wyzie']);
  assert.equal(draft.workers, 5);
  assert.equal(draft.autoScan, '30m');
  assert.equal(draft.tmdbKey, 'tmdb-key');
  assert.deepEqual(draft.providers.opensubtitles,
    { enabled: true, username: 'rogger', password: '', apiKey: 'os-key' });
  assert.deepEqual(draft.providers.subdl, { enabled: false, apiKey: 'subdl-key' });
  assert.deepEqual(draft.providers.wyzie, { enabled: true, apiKey: '' });
});

test('toPayload(toDraft(sample)) round-trips the server shape', () => {
  assert.deepEqual(toPayload(toDraft(sample)), {
    provider_order: ['opensubtitles', 'subdl', 'wyzie'],
    workers: 5,
    auto_scan_interval: '30m',
    tmdb_api_key: 'tmdb-key',
    opensubtitles: { enabled: true, username: 'rogger', password: '', openSubtitles_api_key: 'os-key' },
    subdl: { enabled: false, api_key: 'subdl-key' },
    wyzie: { enabled: true, api_key: '' },
  });
});

test('isDirty is false after a round-trip and true after a field change', () => {
  const draft = toDraft(sample);
  assert.equal(isDirty(draft, toDraft(sample)), false);

  const typed = toDraft(sample);
  typed.providers.subdl.apiKey = 'new-key';
  assert.equal(isDirty(typed, toDraft(sample)), true);

  const renumbered = toDraft(sample);
  renumbered.workers = '7'; // the number input yields a string while typing
  assert.equal(isDirty(renumbered, toDraft(sample)), true);

  const moved = toDraft(sample);
  moved.order = moveProvider(moved.order, 'wyzie', -1);
  assert.equal(isDirty(moved, toDraft(sample)), true);

  const toggled = toDraft(sample);
  toggled.providers.opensubtitles.enabled = false;
  assert.equal(isDirty(toggled, toDraft(sample)), true);
});

test('moveProvider swaps neighbours and does nothing at the ends', () => {
  const order = ['opensubtitles', 'subdl', 'wyzie'];
  assert.deepEqual(moveProvider(order, 'subdl', -1), ['subdl', 'opensubtitles', 'wyzie']);
  assert.deepEqual(moveProvider(order, 'subdl', 1), ['opensubtitles', 'wyzie', 'subdl']);
  assert.deepEqual(moveProvider(order, 'opensubtitles', -1), order); // already first
  assert.deepEqual(moveProvider(order, 'wyzie', 1), order);          // already last
  assert.deepEqual(moveProvider(order, 'nope', 1), order);           // unknown name
  assert.notEqual(moveProvider(order, 'subdl', -1), order);          // never mutates the input
  assert.deepEqual(order, ['opensubtitles', 'subdl', 'wyzie']);
});

test('AUTO_SCAN_OPTIONS covers Off through Every 24 hours', () => {
  assert.deepEqual(AUTO_SCAN_OPTIONS.map(o => o.value),
    ['0', '15m', '30m', '1h', '2h', '6h', '12h', '24h']);
  assert.deepEqual(AUTO_SCAN_OPTIONS[0], { value: '0', label: 'Off' });
  assert.deepEqual(AUTO_SCAN_OPTIONS[1], { value: '15m', label: 'Every 15 minutes' });
  assert.deepEqual(AUTO_SCAN_OPTIONS.at(-1), { value: '24h', label: 'Every 24 hours' });
});

test('autoScanOptions inserts an unknown current value after Off with its raw label', () => {
  assert.deepEqual(autoScanOptions('30m').map(o => o.value),
    AUTO_SCAN_OPTIONS.map(o => o.value));
  const opts = autoScanOptions('45m');
  assert.deepEqual(opts[0], { value: '0', label: 'Off' });
  assert.deepEqual(opts[1], { value: '45m', label: '45m' });
  assert.equal(opts[2].value, '15m');
});

test('toPayload omits workers when it is not a valid 1–50 number', () => {
  for (const workers of ['', 'abc', 0, 51, null, undefined]) {
    const draft = toDraft(sample);
    draft.workers = workers;
    const payload = toPayload(draft);
    assert.equal('workers' in payload, false, `workers ${JSON.stringify(workers)} should be omitted`);
    assert.equal(payload.provider_order.length, 3); // the rest still goes out
  }
  const draft = toDraft(sample);
  draft.workers = '7';
  assert.equal(toPayload(draft).workers, 7);
});

test('toDraft gives defaults for a provider missing from GET /api/settings', () => {
  const draft = toDraft({ provider_order: ['opensubtitles', 'subdl', 'wyzie'], workers: 5 });
  assert.deepEqual(draft.providers.opensubtitles,
    { enabled: true, username: '', password: '', apiKey: '' });
  assert.deepEqual(draft.providers.subdl, { enabled: true, apiKey: '' });
  assert.deepEqual(draft.providers.wyzie, { enabled: true, apiKey: '' });
  assert.equal(draft.autoScan, '0');
  assert.equal(draft.tmdbKey, '');
});

test('nextDraft keeps a dirty draft, resets a clean one when settings change', () => {
  const saved = toDraft(sample);

  // No draft yet: build one, clean.
  assert.deepEqual(nextDraft({ draft: null, dirty: false, settings: sample }),
    { draft: saved, dirty: false });

  // Dirty draft survives a settings change untouched.
  const typed = toDraft(sample);
  typed.providers.subdl.apiKey = 'new-key';
  const kept = nextDraft({ draft: typed, dirty: true, settings: sample });
  assert.equal(kept.draft, typed);
  assert.equal(kept.dirty, true);

  // Clean draft is replaced when the saved settings changed…
  const newer = toDraft(sample);
  newer.workers = 9;
  const reset = nextDraft({ draft: saved, dirty: false, settings: newer });
  assert.equal(reset.draft.workers, 9);
  assert.equal(reset.dirty, false);

  // …and kept by identity when nothing changed.
  const same = nextDraft({ draft: saved, dirty: false, settings: sample });
  assert.equal(same.draft, saved);
});

test('testResultText formats the three provider-test outcomes', () => {
  assert.equal(testResultText('opensubtitles', { ok: true, remaining_downloads: 20 }),
    'Connected. 20 downloads left today.');
  assert.equal(testResultText('opensubtitles', { ok: true }), 'Connected.', 'allowance not known yet');
  assert.equal(testResultText('subdl', { ok: true, results: 1 }), 'Connected.');
  assert.equal(testResultText('wyzie', { ok: false, error: 'API key not configured' }),
    "Couldn't connect: API key not configured");
  assert.equal(testResultText('subdl', { error: 'boom' }), "Couldn't connect: boom");
});

test('setTest records a per-provider outcome without mutating the previous map', () => {
  const empty = setTest({}, 'subdl', 'Testing…');
  assert.deepEqual(empty, { subdl: 'Testing…' });

  const testing = setTest(empty, 'wyzie', 'Testing…');
  assert.deepEqual(testing, { subdl: 'Testing…', wyzie: 'Testing…' });

  // A finished result replaces that provider's line; the others stay, so a
  // re-render after a row move shows the current truth for every row.
  const done = setTest(testing, 'subdl', 'Connected.');
  assert.deepEqual(done, { subdl: 'Connected.', wyzie: 'Testing…' });

  assert.deepEqual(testing, { subdl: 'Testing…', wyzie: 'Testing…' }); // never mutates
});

test('afterSave keeps the edited draft when the reload failed, else resets to settings', () => {
  const edited = toDraft(sample);
  edited.providers.subdl.apiKey = 'new-key';

  // Reload failed (loadError set, settings stale or absent): keep the edited
  // draft and its dirty bar rather than rebuilding from nothing and losing edits.
  const kept = afterSave({ loadError: 'boom', draft: edited, settings: null });
  assert.equal(kept.draft, edited);
  assert.equal(kept.dirty, true);

  // Save landed: the draft becomes the freshly saved settings, clean.
  const reset = afterSave({ loadError: null, draft: edited, settings: sample });
  assert.deepEqual(reset.draft, toDraft(sample));
  assert.equal(reset.dirty, false);
});

test('PROVIDERS describes SubSource and its section round-trips', () => {
  assert.deepEqual(PROVIDERS.subsource.fields.map(f => f.key), ['apiKey']);
  assert.equal(PROVIDERS.subsource.keyUrl, 'https://subsource.net/api-docs');

  const withSub = {
    ...sample,
    provider_order: ['opensubtitles', 'subdl', 'wyzie', 'subsource'],
    subsource: { enabled: true, api_key: 'ss-key' },
  };
  const draft = toDraft(withSub);
  assert.deepEqual(draft.providers.subsource, { enabled: true, apiKey: 'ss-key' });
  assert.deepEqual(toPayload(draft).subsource, { enabled: true, api_key: 'ss-key' });
  // An order that predates subsource stays as the server sent it: the
  // migration that appends the new provider happens server-side.
  assert.deepEqual(toDraft(sample).order, ['opensubtitles', 'subdl', 'wyzie']);
});
