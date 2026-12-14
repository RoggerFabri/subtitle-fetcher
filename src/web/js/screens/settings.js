// The Settings screen: Providers, Library, Backup and Appearance, one section
// per route (#/settings/{section}). Providers and Library edits live in a
// module-level draft that survives section switches; a sticky bar offers
// Save/Discard while it differs from the saved settings, and leaving asks first.
import { state } from '../state.js';
import { on } from '../events.js';
import { registerActions } from '../actions.js';
import { loadAll } from '../data.js';
import { startScan, isScanning } from '../scan.js';
import { setStatus, clearStatus } from '../status.js';
import { confirmDialog } from '../components/dialog.js';
import { updatePageAction } from '../components/pageHeader.js';
import { navigate } from '../router.js';
import { esc, toast, setBusy, fmt } from '../utils.js';
import { icon } from '../icons.js';
import {
  apiSaveSettings, apiTestProvider, apiExport, apiImport,
  apiAutoIMDB, apiAutoIMDBStatus, apiBackfillAllNfo,
} from '../api.js';
import {
  PROVIDERS, autoScanOptions, toDraft, toPayload, moveProvider, isDirty, testResultText, nextDraft, afterSave, setTest,
} from './settingsModel.js';
import { appearanceHTML, bindAppearance } from './settingsAppearance.js';

// One entry per section: the nav, the phone switcher and the route all read
// from here, so adding a section is one line.
const SECTIONS = [
  { id: 'providers', label: 'Providers' },
  { id: 'library', label: 'Library' },
  { id: 'backup', label: 'Backup' },
  { id: 'appearance', label: 'Appearance' },
];

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let root = null;
let offs = [];
let section = 'providers';
let draft = null;       // editable copy of state.settings; kept across sections
let dirty = false;
let built = false;
let scanPending = false;
let generation = 0;     // bumped on unmount; long-running loops stop when it changes
let testResults = {};   // provider test outcomes keyed by name; survives re-renders

// Recomputed, not latched: reverting the last edit clears the bar again.
function markDirty() {
  dirty = isDirty(draft, toDraft(state.settings));
  root?.querySelector('.set-dirty')?.toggleAttribute('hidden', !dirty);
  root?.querySelector('.set-test-note')?.toggleAttribute('hidden', !dirty);
}

// ---------- Rendering ----------

function renderAll() {
  built = true;
  root.innerHTML = `
    <h1>Settings</h1>
    <div class="set-layout">
      <nav class="set-nav" aria-label="Settings sections">
        ${SECTIONS.map(s => `<a class="set-nav-link" href="#/settings/${s.id}"${s.id === section ? ' aria-current="page"' : ''}>${s.label}</a>`).join('')}
      </nav>
      <div class="segmented set-segments" role="group" aria-label="Settings sections">
        ${SECTIONS.map(s => `<button type="button" data-action="settings.section" data-section="${s.id}" aria-pressed="${s.id === section}">${s.label}</button>`).join('')}
      </div>
      <div class="set-main">${sectionHTML()}</div>
    </div>
    <div class="set-dirty"${dirty ? '' : ' hidden'}>
      <p class="set-dirty-text">You have unsaved changes</p>
      <span class="set-dirty-actions">
        <button type="button" class="button button--quiet" data-action="settings.discard">Discard</button>
        <button type="button" class="button button--primary" data-action="settings.save">Save changes</button>
      </span>
    </div>`;
  refreshScanAction();
}

function sectionHTML() {
  if (section === 'appearance') return appearanceHTML();
  if (section === 'library') return libraryHTML();
  if (section === 'backup') return backupHTML();
  return providersHTML();
}

function rerenderSection() {
  const main = root?.querySelector('.set-main');
  if (main) main.innerHTML = sectionHTML();
}

function fieldHTML(name, f) {
  const value = draft.providers[name]?.[f.key] ?? '';
  // The server never returns the stored password; health says whether one is set.
  const saved = f.secret && !value && Boolean(state.health?.providers?.[name]?.configured);
  return `<label class="field set-field">
    <span class="field-label">${esc(f.label)}</span>
    <input class="input" type="${f.secret ? 'password' : 'text'}" autocomplete="off"
      data-provider="${name}" data-field="${f.key}" value="${esc(value)}"${saved ? ' placeholder="Saved"' : ''}>
  </label>`;
}

function providerHTML(name, i) {
  const meta = PROVIDERS[name];
  if (!meta) return '';
  const p = draft.providers[name] || {};
  return `<section class="set-provider" aria-label="${esc(meta.label)}">
    <div class="set-provider-head">
      <span class="set-rank num">${i + 1}</span>
      <h2 class="set-provider-name">${esc(meta.label)}</h2>
      <button type="button" role="switch" class="set-switch" aria-checked="${Boolean(p.enabled)}"
        data-action="settings.toggle" data-provider="${name}" aria-label="Use ${esc(meta.label)}">
        <span class="set-switch-track" aria-hidden="true"><span class="set-switch-knob"></span></span>
      </button>
      <span class="set-provider-order">
        <button type="button" class="icon-button" data-action="settings.move" data-provider="${name}" data-dir="-1"
          aria-label="Move ${esc(meta.label)} up"${i === 0 ? ' disabled' : ''}>${icon('up')}</button>
        <button type="button" class="icon-button" data-action="settings.move" data-provider="${name}" data-dir="1"
          aria-label="Move ${esc(meta.label)} down"${i === draft.order.length - 1 ? ' disabled' : ''}>${icon('down')}</button>
      </span>
    </div>
    <div class="set-provider-fields">
      ${meta.fields.map(f => fieldHTML(name, f)).join('')}
    </div>
    ${meta.note ? `<p class="field-help">${esc(meta.note)}</p>` : ''}
    <p class="set-provider-links">
      <button type="button" class="button button--small" data-action="settings.test" data-provider="${name}">Test connection</button>
      <a class="set-key" href="${meta.keyUrl}" target="_blank" rel="noopener">Get a key ${icon('external')}</a>
    </p>
    <p class="set-test-result" data-result="${name}" role="status">${esc(testResults[name] || '')}</p>
  </section>`;
}

function providersHTML() {
  return `
    <p class="lead">Providers are tried in this order. The first one that finds a subtitle wins.</p>
    <div class="set-providers">${draft.order.map(providerHTML).join('')}</div>
    <p class="field-help set-test-note"${dirty ? '' : ' hidden'}>Tests use your saved settings.</p>`;
}

// Backfill runs against the saved key; a typed-but-unsaved one can't be used yet.
function tmdbState() {
  const saved = Boolean(String(state.settings?.tmdb_api_key || '').trim());
  const typed = Boolean(String(draft?.tmdbKey || '').trim());
  const hint = saved ? '' : (typed ? 'Save your TMDB key first.' : 'Add a TMDB API key above to use this.');
  return { saved, hint };
}

function libraryHTML() {
  const tm = tmdbState();
  return `
    <div class="set-row">
      <p class="set-row-help">Looks for new and removed files. Downloads nothing.</p>
      <button type="button" class="button button--primary page-action" data-action="settings.scan">Scan library</button>
    </div>
    <label class="field set-field">
      <span class="field-label">Auto-scan</span>
      <select class="select" data-provider="" data-field="autoScan">
        ${autoScanOptions(draft.autoScan).map(o => `<option value="${esc(o.value)}"${o.value === draft.autoScan ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}
      </select>
      <span class="field-help">Checks for new files and fetches missing subtitles on a schedule. Use this for network shares, where file watching doesn't work.</span>
    </label>
    <label class="field set-field">
      <span class="field-label">Parallel downloads</span>
      <input class="input set-workers" type="number" min="1" max="50" step="1"
        data-provider="" data-field="workers" value="${esc(String(draft.workers))}">
    </label>
    <label class="field set-field">
      <span class="field-label">TMDB API key</span>
      <input class="input" type="text" autocomplete="off"
        data-provider="" data-field="tmdbKey" value="${esc(draft.tmdbKey)}">
      <span class="field-help">Used to download posters and details.
        <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener">Get a free key at themoviedb.org</a>.</span>
    </label>
    <section class="set-tools" aria-label="Tools">
      <h2 class="set-tools-title">Tools</h2>
      <div class="set-row">
        <p class="set-row-help">Matches titles without an IMDb id against the name and year.</p>
        <button type="button" class="button" data-action="settings.imdb">Find missing IMDb ids</button>
      </div>
      <div class="set-row">
        <p class="set-row-help" data-backfill-hint${tm.saved ? ' hidden' : ''}>${esc(tm.hint)}</p>
        <button type="button" class="button" data-action="settings.backfill"${tm.saved ? '' : ' disabled'}>Download missing details from TMDB</button>
      </div>
    </section>`;
}

function backupHTML() {
  return `
    <div class="set-row">
      <p class="set-row-help">The file includes your provider passwords and keys in plain text. Keep it private.</p>
      <button type="button" class="button" data-action="settings.export">Export settings</button>
    </div>
    <div class="set-row">
      <p class="set-row-help">Applies the settings and fills in missing IMDb ids from an exported file.</p>
      <span>
        <input type="file" accept=".json,application/json" data-file hidden>
        <button type="button" class="button" data-action="settings.import">Import settings</button>
      </span>
    </div>
    <p class="set-test-result" data-import-result role="status"></p>`;
}

function refreshScanAction() {
  const button = root?.querySelector('[data-action="settings.scan"]');
  if (button) updatePageAction(button, 'Scan library', 'Scanning…', scanPending || isScanning());
}

// Bits that depend on data the draft does not own: scan state, TMDB hint.
function refreshDerived() {
  if (!root) return;
  refreshScanAction();
  const tm = tmdbState();
  const bf = root.querySelector('[data-action="settings.backfill"]');
  if (bf) bf.disabled = !tm.saved;
  const hint = root.querySelector('[data-backfill-hint]');
  if (hint) {
    hint.hidden = tm.saved;
    hint.textContent = tm.hint;
  }
}
// ---------- Long-running actions ----------

async function runImdb(btn) {
  const gen = generation;
  setBusy(btn, true);
  try {
    await apiAutoIMDB();
    let failures = 0;
    for (;;) {
      if (gen !== generation) return; // the screen went away
      let s;
      try {
        s = await apiAutoIMDBStatus();
        failures = 0;
      } catch {
        // Ride out a blip; give up after ~15 s without an answer, like scan.js.
        if (++failures >= 15) {
          toast('Lost contact with the server while finding IMDb ids.', { type: 'error' });
          return;
        }
        await sleep(1000);
        continue;
      }
      if (!s.running) {
        toast(`Found ${fmt(s.matched)} IMDb ids, skipped ${fmt(s.skipped)}.`);
        return;
      }
      setStatus('tool', {
        text: `Finding IMDb ids ${fmt(s.current)} of ${fmt(s.total)}`,
        progress: s.total ? s.current / s.total : undefined,
      });
      await sleep(1000);
    }
  } catch (err) {
    toast(`Couldn't find IMDb ids. ${err?.message || ''}`.trim(), { type: 'error' });
  } finally {
    clearStatus('tool');
    setBusy(btn, false);
  }
}

async function runBackfill(btn) {
  setBusy(btn, true);
  try {
    const r = await apiBackfillAllNfo();
    toast(`Details: ${fmt(r.created)} downloaded, ${fmt(r.skipped)} skipped, ${fmt(r.failed)} failed.`);
  } catch (err) {
    toast(`Couldn't download details. ${err?.message || ''}`.trim(), { type: 'error' });
  } finally {
    setBusy(btn, false);
  }
}

async function exportSettings() {
  try {
    const blob = await apiExport();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'subtitle-fetcher-settings.json';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    toast(`Couldn't export settings. ${err?.message || ''}`.trim(), { type: 'error' });
  }
}

async function importFile(file) {
  const out = root?.querySelector('[data-import-result]');
  const input = root?.querySelector('[data-file]');
  try {
    const text = await file.text();
    if (input) input.value = ''; // picking the same file again must fire change
    const r = await apiImport(text);
    const msg = `Imported ${fmt(r.settings_applied)} settings and ${fmt(r.imdb_applied)} of ${fmt(r.imdb_total)} IMDb ids.`;
    // Import replaces everything server-side, so any draft is stale.
    draft = null;
    dirty = false;
    testResults = {}; // server state replaced; test results are stale
    await loadAll();
    const fresh = root?.querySelector('[data-import-result]');
    if (fresh) fresh.textContent = msg;
  } catch (err) {
    if (out) out.textContent = `Import failed. ${err?.message || ''}`.trim();
  }
}

async function save(btn) {
  setBusy(btn, true);
  try {
    await apiSaveSettings(toPayload(draft));
    await loadAll();
    testResults = {}; // the saved settings changed; old test results are stale
    ({ draft, dirty } = afterSave({ loadError: state.loadError, draft, settings: state.settings }));
    if (state.loadError) {
      if (root) toast('Settings saved, but the server could not be re-read.', { type: 'error' });
      return; // keep the draft and the bar; the edited values are what the server now holds
    }
    if (root) { renderAll(); toast('Settings saved'); }
  } catch (err) {
    toast(`Couldn't save settings. ${err?.message || ''}`.trim(), { type: 'error' });
  } finally {
    setBusy(btn, false);
  }
}

function discard() {
  draft = toDraft(state.settings);
  dirty = false;
  renderAll();
}

// ---------- Unsaved-changes guard ----------

// Capture phase, so the router's own document click listener never sees the
// click while a dirty draft would be lost. Section links stay open: the draft
// lives at module level and survives the remount.
function onDocClick(e) {
  if (!dirty || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
  const a = e.target.closest?.('a[href^="#/"]');
  if (!a || a.target) return;
  const href = a.getAttribute('href');
  if (href === '#/settings' || href.startsWith('#/settings/')) return;
  e.preventDefault();
  e.stopPropagation();
  confirmDialog({ title: 'Discard unsaved changes?', confirmLabel: 'Discard', danger: true }).then((ok) => {
    if (!ok) return;
    draft = null;
    dirty = false;
    navigate(href);
  });
}
// ---------- Actions and wiring ----------

registerActions({
  'settings.section': (el) => navigate(`#/settings/${el.dataset.section}`),
  'settings.toggle': (el) => {
    const p = draft?.providers[el.dataset.provider];
    if (!p) return;
    p.enabled = !p.enabled;
    el.setAttribute('aria-checked', String(p.enabled));
    markDirty();
  },
  'settings.move': (el) => {
    if (!draft) return;
    const { provider, dir } = el.dataset;
    draft.order = moveProvider(draft.order, provider, Number(dir));
    markDirty();
    // Re-render; test results (and any 'Testing…') come back from testResults.
    rerenderSection();
    const other = dir === '-1' ? '1' : '-1';
    let btn = root.querySelector(`[data-action="settings.move"][data-provider="${provider}"][data-dir="${dir}"]`);
    if (!btn || btn.disabled) {
      btn = root.querySelector(`[data-action="settings.move"][data-provider="${provider}"][data-dir="${other}"]`);
    }
    btn?.focus();
  },
  'settings.test': async (el) => {
    const name = el.dataset.provider;
    const show = (text) => {
      testResults = setTest(testResults, name, text);
      const node = root?.querySelector(`[data-result="${name}"]`);
      if (node) node.textContent = text;
    };
    setBusy(el, true);
    show('Testing…');
    try {
      show(testResultText(name, await apiTestProvider(name)));
    } catch (err) {
      show(`Couldn't connect: ${err?.message || ''}`.trim());
    } finally {
      setBusy(el, false);
    }
  },
  'settings.scan': async () => {
    scanPending = true;
    refreshScanAction();
    try {
      await startScan();
    } finally {
      scanPending = false;
      refreshScanAction();
    }
  },
  'settings.imdb': (el) => runImdb(el),
  'settings.backfill': (el) => runBackfill(el),
  'settings.export': () => exportSettings(),
  'settings.import': () => root?.querySelector('[data-file]')?.click(),
  'settings.save': (el) => save(el),
  'settings.discard': () => discard(),
});

function wireRoot() {
  // Theme radios apply immediately and never touch the draft; cleanup rides offs.
  offs.push(bindAppearance(root));
  root.addEventListener('input', (e) => {
    const el = e.target.closest('[data-field]');
    if (!el || !draft) return;
    const { provider, field } = el.dataset;
    if (provider) draft.providers[provider][field] = el.value;
    else draft[field] = el.value;
    markDirty();
    refreshDerived();
  });
  root.addEventListener('change', (e) => {
    const file = e.target.closest('[data-file]');
    if (file?.files?.[0]) importFile(file.files[0]);
  });
}

// ---------- Screen lifecycle ----------

export function mount(el, params) {
  root = el;
  section = SECTIONS.some(s => s.id === params?.section) ? params.section : 'providers';
  offs = [on('data', update), on('scan', refreshScanAction)];
  wireRoot();
  document.addEventListener('click', onDocClick, true);
  update();
}

export function update() {
  if (!root) return;
  if (!state.loaded) {
    if (!built) root.innerHTML = '<p>Loading…</p>';
    return;
  }
  // nextDraft never touches a dirty draft, so a section-switch remount keeps edits.
  const next = nextDraft({ draft, dirty, settings: state.settings });
  const rebuild = !built || next.draft !== draft || next.dirty !== dirty;
  draft = next.draft;
  dirty = next.dirty;
  if (rebuild) renderAll();
  else refreshDerived();
}

export function unmount() {
  for (const off of offs) off();
  offs = [];
  document.removeEventListener('click', onDocClick, true);
  root = null;
  built = false;
  generation += 1; // stops any IMDb poll left running
  // draft stays: switching sections remounts the screen and must keep edits.
}
