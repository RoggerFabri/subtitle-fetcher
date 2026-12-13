// The Library screen: every title in one searchable, filterable list.
// The search input is built once per mount and kept across renders, so
// typing never loses focus; only the summary, chips, banner and list refresh.
import { state } from '../state.js';
import { on } from '../events.js';
import { titleRow } from '../components/titleRow.js';
import { applyBusy } from '../fetching.js';
import { summarize, refreshReport } from '../data.js';
import { registerActions } from '../actions.js';
import { startScan, isScanning } from '../scan.js';
import { apiMarkSeen } from '../api.js';
import { toast, setBusy, fmt, plural } from '../utils.js';
import { mountTitleToolbar } from '../components/titleToolbar.js';
import { currentView } from '../components/viewSwitcher.js';
import { createLazyGrid } from './views/lazyGrid.js';
import { postersHTML, hydratePosters } from './views/posters.js';
import { bannersHTML, hydrateBanners } from './views/banners.js';
import { overviewHTML, hydrateOverview } from './views/overview.js';

let root = null;
let toolbar = null;
let offs = [];
const grid = createLazyGrid();

const isNew = (m) => Boolean(m.is_new) || (m.new_episodes || 0) > 0;

function bannerHTML() {
  const n = state.media.filter(m => m.total_count && isNew(m)).length;
  if (!n) return '';
  return `<div class="lib-new">
    <p>${plural(n, 'title', 'titles')} ${n === 1 ? 'has' : 'have'} new files since your last visit.</p>
    <span class="lib-new-actions">
      <button type="button" class="button button--small" data-action="library.show-new">Show them</button>
      <button type="button" class="button button--small" data-action="library.mark-seen">Mark all as seen</button>
    </span>
  </div>`;
}

function listHTML(visible) {
  if (!state.media.some(m => m.total_count)) {
    return `<div class="title-results-empty">
      <p>No titles yet. Scan your library to find your movies and series.</p>
      <button type="button" class="button button--primary" data-action="library.scan">Scan library</button>
    </div>`;
  }
  if (!visible.length) {
    return `<div class="title-results-empty">
      <p>No titles match these filters.</p>
      <button type="button" class="button" data-action="library.reset-filters">Reset filters</button>
    </div>`;
  }
  return `<div class="title-list">${visible.map(m => titleRow(m)).join('')}</div>`;
}

function buildShell() {
  root.innerHTML = `
    <div class="lib-head">
      <div class="lib-headline">
        <h1>Library</h1>
        <button type="button" class="button" data-action="library.scan">Scan library</button>
      </div>
      <p class="lib-summary num"></p>
    </div>
    <div class="lib-banner"></div>
    <div data-toolbar></div>
    <div class="lib-list"></div>`;
  toolbar = mountTitleToolbar(root.querySelector('[data-toolbar]'), 'library', refresh);
}

function refresh() {
  if (!toolbar) return;
  const s = summarize(state.media);
  root.querySelector('.lib-summary').textContent =
    `${fmt(s.titles)} titles, ${fmt(s.files)} files, ${s.coverage}% with subtitles`;
  root.querySelector('.lib-banner').innerHTML = bannerHTML();
  const listEl = root.querySelector('.lib-list');
  const visible = toolbar.visible();
  const seq = grid.begin();
  const view = currentView();
  const card = view === 'posters' ? [postersHTML, hydratePosters]
    : view === 'banners' ? [bannersHTML, hydrateBanners]
    : view === 'overview' ? [overviewHTML, hydrateOverview]
    : null;
  if (card && visible.length > 0) {
    listEl.innerHTML = card[0](visible);
    // Observe from first paint: cards in sight shimmer while their art list
    // is still resolving, and each hydrator's pumpArt starts an img the
    // moment its data-src lands — no waiting for the whole grid. A newer
    // refresh (or unmount) wins; its own render owns the observer from then
    // on.
    grid.settle(seq, listEl, root);
    card[1](listEl, visible);
  } else {
    listEl.innerHTML = listHTML(visible);
  }
  updateScanButtons();
  applyBusy(root);
}

function updateScanButtons() {
  if (!toolbar) return;
  for (const el of root.querySelectorAll('[data-action="library.scan"]')) setBusy(el, isScanning());
}

// ---------- Lifecycle ----------

export function mount(el) {
  root = el;
  offs = [
    on('busy', () => applyBusy(root)),
    on('scan', updateScanButtons),
  ];
  render();
}

export function update() {
  render();
}

function render() {
  if (!state.loaded) {
    grid.stop();
    toolbar?.destroy();
    toolbar = null;
    root.innerHTML = '<p class="text-dim">Loading…</p>';
    return;
  }
  if (!toolbar) buildShell();
  refresh();
}

export function unmount() {
  for (const off of offs) off();
  offs = [];
  grid.stop();
  toolbar?.destroy();
  toolbar = null;
  root = null;
}

registerActions({
  'library.scan': () => startScan(),
  'library.reset-filters': () => toolbar.reset(),
  'library.show-new': () => toolbar.showNew(),
  'library.mark-seen': async (el) => {
    setBusy(el, true);
    try {
      await apiMarkSeen();
      await refreshReport();
      toast('Marked everything as seen');
    } catch (err) {
      toast(`Couldn't mark titles as seen. ${err?.message || 'Check that the server is running.'}`, { type: 'error' });
    } finally {
      setBusy(el, false);
    }
  },
});
