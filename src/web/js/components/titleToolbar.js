import { state } from '../state.js';
import { on } from '../events.js';
import { fmt, plural } from '../utils.js';
import { icon } from '../icons.js';
import {
  activeFilterCount, applyFilters, defaultFilters, loadFilters, saveFilters,
} from '../screens/libraryFilters.js';
import { closeDialog, openDialog } from './dialog.js';
import { bindViewSwitcher, currentView, viewSwitcherHTML } from './viewSwitcher.js';

const TYPES = { all: 'All', movie: 'Movies', series: 'Series' };
const CHIP_LABELS = {
  subs: { complete: 'Complete', partial: 'Some missing', none: 'No subtitles' },
  imdb: { yes: 'Has IMDb id', no: 'No IMDb id' },
  nfo: { yes: 'Has NFO', no: 'No NFO' },
  newOnly: 'New since your last visit',
};

function optionGroup(name, legend, options, current) {
  return `<fieldset class="lib-group">
    <legend class="field-label">${legend}</legend>
    <div class="lib-options">
      ${options.map(([value, label]) => `<label class="lib-option">
        <input type="radio" name="sf-${name}" value="${value}"${current === value ? ' checked' : ''}>
        <span>${label}</span>
      </label>`).join('')}
    </div>
  </fieldset>`;
}

function sheetHTML(filters, scope) {
  const subtitles = [['all', 'All'], ['partial', 'Some missing'], ['none', 'None']];
  if (scope === 'library') subtitles.splice(1, 0, ['complete', 'Complete']);
  return `
    <div class="sheet-head">
      <h2 id="filters-title">Filters</h2>
      <button type="button" class="icon-button" data-sheet-action="close" aria-label="Close filters">${icon('close')}</button>
    </div>
    <div class="sheet-body">
      ${optionGroup('subs', 'Subtitles', subtitles, filters.subs)}
      ${optionGroup('imdb', 'IMDb id', [['any', 'Any'], ['yes', 'Has IMDb id'], ['no', 'No IMDb id']], filters.imdb)}
      ${optionGroup('nfo', 'Details file', [['any', 'Any'], ['yes', 'Has NFO'], ['no', 'No NFO']], filters.nfo)}
      <label class="lib-option lib-check">
        <input type="checkbox" name="sf-new"${filters.newOnly ? ' checked' : ''}>
        <span>Only new since your last visit</span>
      </label>
      ${optionGroup('sort', 'Sort', [['name', 'Name'], ['recent', 'Recently added'], ['coverage', 'Lowest coverage'], ['new', 'New first']], filters.sort)}
    </div>
    <div class="sheet-foot">
      <button type="button" class="button button--quiet" data-sheet-action="reset">Reset</button>
      <button type="button" class="button button--primary" data-sheet-action="apply"></button>
    </div>`;
}

// The screen owns the results; the toolbar's controls stay mounted when they change.
export function mountTitleToolbar(host, scope, onChange) {
  const defaults = defaultFilters(scope);
  let storage = null;
  try { storage = window.localStorage; } catch { /* Storage is disabled. */ }
  let filters = loadFilters(storage, scope);
  let searchTimer;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const dialog = document.getElementById('filters-dialog');

  host.innerHTML = `
    <div class="title-toolbar">
      <div class="title-toolbar-line">
        <div class="title-toolbar-search-tools">
          <div class="title-toolbar-search">
            ${icon('search')}
            <input class="input" data-search type="search" placeholder="Search titles" aria-label="Search titles">
            <button type="button" class="icon-button title-toolbar-clear" aria-label="Clear search" hidden>${icon('close')}</button>
          </div>
          <button type="button" class="button title-toolbar-filters" aria-haspopup="dialog" aria-controls="filters-dialog">
            ${icon('filter')}<span>Filters</span><span class="title-toolbar-badge num" hidden></span>
          </button>
        </div>
        <div class="segmented" role="group" aria-label="Show titles">
          ${Object.entries(TYPES).map(([type, label]) => `<button type="button" data-type="${type}" aria-pressed="${type === filters.type}">${label}</button>`).join('')}
        </div>
        ${viewSwitcherHTML(currentView(storage))}
      </div>
      <div class="title-toolbar-chips" role="group" aria-label="Active filters" hidden></div>
    </div>`;
  const search = host.querySelector('[data-search]');
  const clear = host.querySelector('.title-toolbar-clear');
  const filterButton = host.querySelector('.title-toolbar-filters');
  const badge = host.querySelector('.title-toolbar-badge');
  const chips = host.querySelector('.title-toolbar-chips');
  const typeButtons = host.querySelectorAll('[data-type]');

  function syncSearch() {
    search.value = filters.q;
    clear.hidden = !filters.q;
  }

  function syncType() {
    for (const button of typeButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.type === filters.type));
    }
  }

  function syncChips() {
    const count = activeFilterCount(filters);
    badge.hidden = count === 0;
    badge.textContent = fmt(count);
    chips.hidden = count === 0;
    let html = '';
    for (const [key, labels] of Object.entries(CHIP_LABELS)) {
      const label = key === 'newOnly' ? filters.newOnly && labels : labels[filters[key]];
      if (label) html += `<button type="button" class="title-toolbar-chip" data-filter-key="${key}" aria-label="Remove ${label} filter">${label}${icon('close')}</button>`;
    }
    chips.innerHTML = html;
  }

  function notify() {
    clearTimeout(searchTimer);
    onChange();
  }

  function save(typeChanged = false) {
    saveFilters(storage, filters, scope, typeChanged);
  }

  function updateAdvancedFilters(typeChanged) {
    syncChips();
    save(typeChanged);
    notify();
  }

  function readDraft() {
    const checked = (name) => dialog.querySelector(`input[name="sf-${name}"]:checked`);
    return {
      ...filters,
      subs: checked('subs').value,
      imdb: checked('imdb').value,
      nfo: checked('nfo').value,
      newOnly: Boolean(checked('new')),
      sort: checked('sort').value,
    };
  }

  function updateSheetCount() {
    const count = applyFilters(state.media, readDraft(), scope).length;
    dialog.querySelector('[data-sheet-action="apply"]').textContent = `Show ${plural(count, 'title', 'titles')}`;
  }

  search.addEventListener('input', () => {
    filters.q = search.value;
    clear.hidden = !filters.q;
    save();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(notify, 120);
  }, options);
  clear.addEventListener('click', () => {
    filters.q = '';
    syncSearch();
    save();
    notify();
    search.focus();
  }, options);
  filterButton.addEventListener('click', () => {
    dialog.innerHTML = sheetHTML(filters, scope);
    updateSheetCount();
    filterButton.focus(); // Native dialog close restores the opener, including on touch.
    openDialog(dialog);
  }, options);
  host.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const { type, filterKey } = button.dataset;
    if (type && type !== filters.type) {
      filters.type = type;
      syncType();
      save(true);
      notify();
    } else if (filterKey) {
      filters[filterKey] = defaults[filterKey];
      updateAdvancedFilters();
      filterButton.focus();
    }
  }, options);

  dialog.addEventListener('change', updateSheetCount, options);
  dialog.addEventListener('click', (event) => {
    switch (event.target.closest('[data-sheet-action]')?.dataset.sheetAction) {
      case 'close':
        closeDialog(dialog);
        break;
      case 'reset':
        for (const key of ['subs', 'imdb', 'nfo', 'sort']) {
          dialog.querySelector(`input[name="sf-${key}"][value="${defaults[key]}"]`).checked = true;
        }
        dialog.querySelector('input[name="sf-new"]').checked = defaults.newOnly;
        updateSheetCount();
        break;
      case 'apply':
        filters = readDraft();
        closeDialog(dialog);
        updateAdvancedFilters();
        break;
    }
  }, options);

  const offData = on('data', () => {
    if (dialog.open) updateSheetCount();
  });

  // Bind to the control itself; removing the toolbar removes the delegated listeners.
  bindViewSwitcher(host.querySelector('.view-switcher'), notify);
  syncSearch();
  syncChips();

  return {
    visible: () => applyFilters(state.media, filters, scope),
    reset() {
      filters = { ...defaults };
      syncSearch();
      syncType();
      updateAdvancedFilters(true);
      filterButton.focus();
    },
    showNew() {
      filters.newOnly = true;
      filters.sort = 'new';
      updateAdvancedFilters();
    },
    destroy() {
      clearTimeout(searchTimer);
      offData();
      listeners.abort();
      closeDialog(dialog);
      dialog.replaceChildren();
      host.replaceChildren();
    },
  };
}
