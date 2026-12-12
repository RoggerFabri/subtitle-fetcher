// The subtitle picker: opens from Choose… for one file. Searches the
// configured providers, lists results as rows, and downloads the picked one,
// then refreshes the report and the title's files so the Title view updates.
import { state } from '../state.js';
import { refreshReport, loadFiles } from '../data.js';
import { registerActions } from '../actions.js';
import { openDialog, closeDialog } from '../components/dialog.js';
import { apiSearchFile, apiDownloadFile } from '../api.js';
import { esc, toast, setBusy, debounce, middleTruncate, fmt } from '../utils.js';
import { icon } from '../icons.js';

const dialog = document.getElementById('picker-dialog');
let mediaId = null;
let fileId = null;
let results = [];
let phase = 'loading';   // 'loading' | 'ready' | 'error'
let seq = 0;             // ignores a stale search that lands after a newer one
let downloading = false;

function titleFor() {
  const files = state.filesById.get(mediaId) || [];
  const file = files.find(f => f.id === fileId);
  return file ? middleTruncate(file.name, 48) : 'Choose subtitle';
}

function shell() {
  return `
  <div class="sheet-head">
    <h2 id="picker-title">${esc(titleFor())}</h2>
    <button type="button" class="icon-button" data-action="picker.close" aria-label="Close">${icon('close')}</button>
  </div>
  <div class="sheet-body">
    <div class="picker-search">
      ${icon('search')}
      <input class="input" data-picker-search type="search" placeholder="Search by title or release name" aria-label="Search by title or release name">
    </div>
    <div class="picker-results" data-picker-results></div>
  </div>`;
}

function rowHTML(c) {
  const lang = String(c.language || '').toUpperCase(); // data, so upper case is fine
  const downloads = c.downloads ? `<span>${fmt(c.downloads)} downloads</span>` : '';
  return `<button type="button" class="picker-row" data-action="picker.pick" data-token="${esc(c.token)}">
    <span class="picker-row-name">${esc(c.name)}</span>
    <span class="picker-row-meta">
      <span>${esc(c.provider)}</span>
      ${lang ? `<span>${esc(lang)}</span>` : ''}
      ${c.format ? `<span>${esc(c.format)}</span>` : ''}
      ${downloads}
    </span>
  </button>`;
}

function renderResults() {
  const box = dialog.querySelector('[data-picker-results]');
  if (!box) return;
  if (phase === 'loading') { box.innerHTML = '<p class="text-dim picker-state">Searching providers…</p>'; return; }
  if (phase === 'error') { box.innerHTML = '<p class="text-dim picker-state">Search failed. Check your provider settings.</p>'; return; }
  box.innerHTML = results.length
    ? results.map(rowHTML).join('')
    : '<p class="text-dim picker-state">No subtitles found. Try another search.</p>';
}

async function runSearch(query) {
  const mine = ++seq;
  phase = 'loading';
  renderResults();
  try {
    const list = await apiSearchFile(fileId, query);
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

async function download(row) {
  if (downloading) return;
  downloading = true;
  const token = row.dataset.token;
  dialog.classList.add('is-locked'); // block Esc and backdrop until it settles
  dialog.querySelector('[data-action="picker.close"]').disabled = true;
  for (const other of dialog.querySelectorAll('.picker-row')) {
    if (other !== row) other.disabled = true;
  }
  setBusy(row, true);
  row.innerHTML = '<span class="picker-row-name">Downloading…</span>';
  try {
    const data = await apiDownloadFile(fileId, token);
    if (data?.error) throw new Error(data.error);
    closeDialog(dialog);
    toast('Subtitle downloaded');
    state.justFilled.add(mediaId);
    await refreshReport();
    await loadFiles(mediaId, { force: true }).catch(() => {});
  } catch (err) {
    toast(`Download failed. ${err?.message || ''}`.trim(), { type: 'error' });
    dialog.classList.remove('is-locked');
    const x = dialog.querySelector('[data-action="picker.close"]');
    if (x) x.disabled = false;
    renderResults(); // rebuild the rows, re-enabled
  } finally {
    downloading = false;
  }
}

// Arrows move focus between rows; Enter/Space is the button's native click.
function onKeydown(event) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const rows = [...dialog.querySelectorAll('.picker-row:not(:disabled)')];
  if (!rows.length) return;
  event.preventDefault();
  const at = rows.indexOf(document.activeElement);
  if (event.key === 'ArrowUp' && at <= 0) {
    dialog.querySelector('[data-picker-search]')?.focus();
    return;
  }
  const next = event.key === 'ArrowDown'
    ? (at < 0 ? 0 : Math.min(at + 1, rows.length - 1))
    : Math.max(at - 1, 0);
  rows[next].focus();
}

export function openPicker(id, mid) {
  fileId = id;
  mediaId = mid;
  results = [];
  downloading = false;
  dialog.classList.remove('is-locked');
  dialog.innerHTML = shell();
  const input = dialog.querySelector('[data-picker-search]');
  input.addEventListener('input', debounce(() => { if (input.isConnected) runSearch(input.value.trim()); }, 400));
  if (!dialog.dataset.keysWired) { // dataset.wired belongs to components/dialog.js
    dialog.dataset.keysWired = '1';
    dialog.addEventListener('keydown', onKeydown);
  }
  openDialog(dialog);
  input.focus();
  runSearch(''); // the initial, unfiltered search matches by file name and IMDb id
}

registerActions({
  'picker.close': () => { if (!downloading) closeDialog(dialog); },
  'picker.pick': (el) => download(el),
});