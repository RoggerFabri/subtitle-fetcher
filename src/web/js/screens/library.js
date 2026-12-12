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
import { openDialog, closeDialog } from '../components/dialog.js';
import { apiMarkSeen } from '../api.js';
import { esc, toast, setBusy, debounce, fmt, plural } from '../utils.js';
import { icon } from '../icons.js';
import {
  defaultFilters, applyFilters, activeFilterCount, loadFilters, saveFilters,
} from './libraryFilters.js';
import { viewSwitcherHTML, bindViewSwitcher, currentView } from '../components/viewSwitcher.js';
import { createLazyGrid } from './views/lazyGrid.js';
import { postersHTML, hydratePosters } from './views/posters.js';
import { bannersHTML, hydrateBanners } from './views/banners.js';
import { overviewHTML, hydrateOverview } from './views/overview.js';

// Chip labels for the active filters; sort, search text and type get no chip
// (type lives in the always-visible toolbar toggle).
const CHIP_LABELS = {
  subs: { complete: 'Complete', partial: 'Some missing', none: 'No subtitles' },
  imdb: { yes: 'Has IMDb id', no: 'No IMDb id' },
  nfo: { yes: 'Has NFO', no: 'No NFO' },
  newOnly: 'New since your last visit',
};

let root = null;
let dialog = null;
let filters = defaultFilters();
let draft = defaultFilters();     // the sheet's copy until "Show … titles"
let offs = [];
let built = false;                // the persistent shell (incl. search input) exists
let searchInput = null;
let clearButton = null;
const grid = createLazyGrid();    // lazy-reveal bookkeeping for the card views

const isNew = (m) => Boolean(m.is_new) || (m.new_episodes || 0) > 0;

// The type filter mirrors the Missing screen: an always-visible segmented
// toggle instead of a group in the filter sheet. Values are the stored
// filter's (media.type is 'movie' or 'series').
const TYPES = ['all', 'movie', 'series'];
const TYPE_LABELS = { all: 'All', movie: 'Movies', series: 'Series' };

function save() {
  saveFilters(localStorage, filters);
}

// ---------- Filter sheet ----------

function optionGroup(name, legend, options, current) {
  return `<fieldset class="lib-group">
  <legend class="field-label">${legend}</legend>
  <div class="lib-options">
    ${options.map(([value, label]) => `<label class="lib-option">
      <input type="radio" name="${name}" value="${value}"${current === value ? ' checked' : ''}>
      <span>${label}</span>
    </label>`).join('')}
  </div>
</fieldset>`;
}

function sheetHTML(f) {
  const n = applyFilters(state.media, f).length;
  return `
  <div class="sheet-head">
    <h2 id="filters-title">Filters</h2>
    <button type="button" class="icon-button" data-action="library.sheet-close" aria-label="Close filters">${icon('close')}</button>
  </div>
  <div class="sheet-body">
    ${optionGroup('sf-subs', 'Subtitles', [['all', 'All'], ['complete', 'Complete'], ['partial', 'Some missing'], ['none', 'None']], f.subs)}
    ${optionGroup('sf-imdb', 'IMDb id', [['any', 'Any'], ['yes', 'Has IMDb id'], ['no', 'No IMDb id']], f.imdb)}
    ${optionGroup('sf-nfo', 'Details file', [['any', 'Any'], ['yes', 'Has NFO'], ['no', 'No NFO']], f.nfo)}
    <label class="lib-option lib-check">
      <input type="checkbox" name="sf-new"${f.newOnly ? ' checked' : ''}>
      <span>Only new since your last visit</span>
    </label>
    ${optionGroup('sf-sort', 'Sort', [['name', 'Name'], ['recent', 'Recently added'], ['coverage', 'Lowest coverage'], ['new', 'New first']], f.sort)}
  </div>
  <div class="sheet-foot">
    <button type="button" class="button button--quiet" data-action="library.sheet-reset">Reset</button>
    <button type="button" class="button button--primary" data-action="library.sheet-apply">Show ${plural(n, 'title', 'titles')}</button>
  </div>`;
}

function openSheet() {
  if (!dialog) return;
  draft = { ...filters };
  dialog.innerHTML = sheetHTML(draft);
  openDialog(dialog);
}

// Reads the sheet's controls into `draft` and keeps the Apply label in sync.
function readSheet() {
  const value = (name) => dialog.querySelector(`input[name="${name}"]:checked`)?.value;
  draft = {
    ...draft,
    subs: value('sf-subs') || 'all',
    imdb: value('sf-imdb') || 'any',
    nfo: value('sf-nfo') || 'any',
    newOnly: Boolean(dialog.querySelector('input[name="sf-new"]')?.checked),
    sort: value('sf-sort') || 'name',
  };
  const n = applyFilters(state.media, draft).length;
  const apply = dialog.querySelector('[data-action="library.sheet-apply"]');
  if (apply) apply.textContent = `Show ${plural(n, 'title', 'titles')}`;
}

// ---------- Screen parts ----------

// The inline type toggle, same component as the Missing screen's. Its
// aria-pressed state is re-synced on every refresh (see refresh()).
function typeToggleHTML() {
  return `<div class="segmented lib-types" role="group" aria-label="Show titles">
    ${TYPES.map(t => `<button type="button" data-action="library.type" data-type="${t}" aria-pressed="${t === filters.type}">${TYPE_LABELS[t]}</button>`).join('')}
  </div>`;
}

function chipsHTML() {
  const chips = [];
  for (const [key, label] of Object.entries(CHIP_LABELS)) {
    const text = typeof label === 'string'
      ? (filters[key] ? label : '')
      : (label[filters[key]] || '');
    if (text) chips.push(`<button type="button" class="lib-chip" data-key="${key}" aria-label="Remove ${esc(text)} filter">${esc(text)}${icon('close')}</button>`);
  }
  return chips.length ? `<div class="lib-chips" role="group" aria-label="Active filters">${chips.join('')}</div>` : '';
}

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
    return `<div class="lib-empty">
      <p>No titles yet. Scan your library to find your movies and series.</p>
      <button type="button" class="button button--primary" data-action="library.scan">Scan library</button>
    </div>`;
  }
  if (!visible.length) {
    return `<div class="lib-empty">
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
    <div class="lib-tools">
      <div class="lib-search">
        ${icon('search')}
        <input class="input" data-search type="search" placeholder="Search titles" aria-label="Search titles" value="${esc(filters.q)}">
        <button type="button" class="icon-button lib-search-clear" aria-label="Clear search" hidden>${icon('close')}</button>
      </div>
      <button type="button" class="button" data-action="library.open-filters">
        ${icon('filter')}<span>Filters</span><span class="lib-badge num" hidden></span>
      </button>
      ${viewSwitcherHTML(currentView())}
      ${typeToggleHTML()}
    </div>
    <div class="lib-chips-slot"></div>
    <div class="lib-list"></div>`;
  searchInput = root.querySelector('[data-search]');
  clearButton = root.querySelector('.lib-search-clear');
  // Typing and chips are not data-action clicks; listen on the screen root.
  const onInput = debounce(() => refresh(), 120);
  searchInput.addEventListener('input', () => {
    filters.q = searchInput.value;
    updateClear();
    onInput();
    try { save(); } catch { /* storage blocked: the list still updates */ }
  });
  root.addEventListener('click', (event) => {
    const chip = event.target.closest('.lib-chip');
    if (!chip) return;
    const key = chip.dataset.key;
    filters[key] = key === 'newOnly' ? false : defaultFilters()[key];
    save();
    refresh();
    root.querySelector('[data-action="library.open-filters"]')?.focus();
  });
  clearButton.addEventListener('click', () => {
    filters.q = '';
    searchInput.value = '';
    save();
    updateClear();
    refresh();
    searchInput.focus();
  });
  // View dispatch: a switch re-renders, and refresh() picks the renderer for
  // the current view (posters, banners and overview render cards; rows the list).
  bindViewSwitcher(root, () => refresh());
  built = true;
}

function updateClear() {
  clearButton.hidden = !filters.q;
}

function refresh() {
  if (!built) return;
  const s = summarize(state.media);
  root.querySelector('.lib-summary').textContent =
    `${fmt(s.titles)} titles, ${fmt(s.files)} files, ${s.coverage}% with subtitles`;
  root.querySelector('.lib-banner').innerHTML = bannerHTML();
  root.querySelector('.lib-chips-slot').innerHTML = chipsHTML();
  const listEl = root.querySelector('.lib-list');
  const visible = applyFilters(state.media, filters);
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
    grid.settle(seq, listEl, built);
    card[1](listEl, visible);
  } else {
    listEl.innerHTML = listHTML(visible);
  }
  const count = activeFilterCount(filters);
  const badge = root.querySelector('.lib-badge');
  badge.hidden = count === 0;
  badge.textContent = fmt(count);
  for (const btn of root.querySelectorAll('.lib-types button')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.type === filters.type));
  }
  updateClear();
  updateScanButtons();
  applyBusy(root);
}

function updateScanButtons() {
  if (!built) return;
  for (const el of root.querySelectorAll('[data-action="library.scan"]')) setBusy(el, isScanning());
}

// ---------- Lifecycle ----------

export function mount(el) {
  root = el;
  dialog = document.getElementById('filters-dialog');
  filters = loadFilters(localStorage);
  built = false;
  if (dialog && !dialog.dataset.sfWired) {
    dialog.dataset.sfWired = '1';
    dialog.addEventListener('change', readSheet);
  }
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
    root.innerHTML = '<p class="text-dim">Loading…</p>';
    built = false;
    return;
  }
  if (!built) buildShell();
  refresh();
}

export function unmount() {
  for (const off of offs) off();
  offs = [];
  grid.stop();
  closeDialog(dialog);
  root = null;
  dialog = null;
  built = false;
}

registerActions({
  'library.scan': () => startScan(),
  'library.type': (el) => {
    const t = el.dataset.type;
    if (!TYPES.includes(t) || t === filters.type) return;
    filters.type = t;
    save();
    refresh();
  },
  'library.open-filters': () => openSheet(),
  'library.sheet-close': () => closeDialog(dialog),
  'library.sheet-reset': () => {
    // Reset keeps the search text: the sheet has no field for it.
    draft = { ...defaultFilters(), q: filters.q };
    dialog.innerHTML = sheetHTML(draft);
    dialog.querySelector('input[name="sf-subs"]')?.focus();
  },
  'library.sheet-apply': () => {
    filters = { ...draft };
    save();
    closeDialog(dialog);
    if (searchInput) searchInput.value = filters.q;
    refresh();
  },
  'library.reset-filters': () => {
    filters = defaultFilters();
    searchInput.value = '';
    save();
    refresh();
    root.querySelector('[data-action="library.open-filters"]')?.focus();
  },
  'library.show-new': () => {
    filters.newOnly = true;
    filters.sort = 'new';
    save();
    refresh();
  },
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
