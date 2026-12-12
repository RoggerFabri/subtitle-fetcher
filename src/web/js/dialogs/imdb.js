// The IMDb picker: search suggestions for a title, choose one to set its
// IMDb id. The id drives provider matching, so setting it is the whole job —
// on success the dialog closes and the report refreshes.
import { findMedia, refreshReport } from '../data.js';
import { registerActions } from '../actions.js';
import { openDialog, closeDialog } from '../components/dialog.js';
import { apiImdbSearch, apiSetImdbId } from '../api.js';
import { esc, toast, setBusy, debounce, middleTruncate } from '../utils.js';
import { icon } from '../icons.js';

const dialog = document.getElementById('imdb-dialog');
let mediaId = null;
let results = [];
let phase = 'loading';   // 'loading' | 'ready' | 'error'
let seq = 0;

function nameFor() {
  const m = findMedia(mediaId);
  return m ? middleTruncate(m.name, 48) : 'Set IMDb id';
}

function shell() {
  const m = findMedia(mediaId);
  return `
  <div class="sheet-head">
    <h2 id="imdb-title">${esc(nameFor())}</h2>
    <button type="button" class="icon-button" data-action="imdb.close" aria-label="Close">${icon('close')}</button>
  </div>
  <div class="sheet-body">
    <div class="picker-search">
      ${icon('search')}
      <input class="input" data-imdb-search type="search" aria-label="Search IMDb" value="${esc(m?.name || '')}">
    </div>
    <div class="picker-results" data-imdb-results></div>
  </div>`;
}

function rowHTML(s) {
  return `<li class="imdb-row">
    <button type="button" class="imdb-pick" data-action="imdb.pick" data-id="${esc(s.id)}">
      <span class="imdb-row-title">${esc(s.title)}</span>
      <span class="imdb-row-meta">
        ${s.year ? `<span>${esc(String(s.year))}</span>` : ''}
        ${s.type ? `<span>${esc(s.type)}</span>` : ''}
        <span>tt${esc(s.id)}</span>
      </span>
    </button>
    <a class="icon-button" href="https://www.imdb.com/title/tt${encodeURIComponent(s.id)}/" target="_blank" rel="noopener" aria-label="Open on IMDb">${icon('external')}</a>
  </li>`;
}

function renderResults() {
  const box = dialog.querySelector('[data-imdb-results]');
  if (!box) return;
  if (phase === 'loading') { box.innerHTML = '<p class="text-dim picker-state">Searching IMDb…</p>'; return; }
  if (phase === 'error') { box.innerHTML = '<p class="text-dim picker-state">IMDb search failed. Check your connection.</p>'; return; }
  box.innerHTML = results.length
    ? `<ul class="imdb-list">${results.map(rowHTML).join('')}</ul>`
    : '<p class="text-dim picker-state">No matches on IMDb.</p>';
}

async function runSearch(query) {
  const mine = ++seq;
  phase = 'loading';
  renderResults();
  try {
    const list = await apiImdbSearch(query);
    if (mine !== seq || !dialog.open) return;
    results = Array.isArray(list) ? list : [];
    phase = 'ready';
  } catch {
    if (mine !== seq || !dialog.open) return;
    results = [];
    phase = 'error';
  }
  renderResults();
}

async function pick(el) {
  const id = String(el.dataset.id || '');
  if (!id) return;
  setBusy(el, true);
  try {
    const data = await apiSetImdbId(mediaId, id);
    if (data?.error) throw new Error(data.error);
    toast(`IMDb id set to tt${id}`);
    closeDialog(dialog);
    await refreshReport();
  } catch {
    toast("Couldn't save the IMDb id.", { type: 'error' });
    setBusy(el, false);
  }
}

export function openImdbPicker(id) {
  mediaId = id;
  results = [];
  dialog.innerHTML = shell();
  const input = dialog.querySelector('[data-imdb-search]');
  input.addEventListener('input', debounce(() => { if (input.isConnected) runSearch(input.value.trim()); }, 320));
  openDialog(dialog);
  input.focus();
  input.select(); // the name is prefilled: typing replaces it
  runSearch(input.value.trim());
}

registerActions({
  'imdb.close': () => closeDialog(dialog),
  'imdb.pick': (el) => pick(el),
});