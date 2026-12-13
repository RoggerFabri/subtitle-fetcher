// Missing owns the snapshot. Only build the episode list while the panel is open.
import { apiGetRetryQueue, apiRearmFile } from '../api.js';
import { registerActions } from '../actions.js';
import { closeDialog, openDialog } from '../components/dialog.js';
import { icon } from '../icons.js';
import { closePanel } from '../router.js';
import { state } from '../state.js';
import { esc, fmt, plural, setBusy, toast } from '../utils.js';
import { artURL } from './views/kit.js';
import { retrySummary } from './retryModel.js';
import { queueHTML, detailHTML } from './retryView.js';

let items = null;
let summary = null;
let error = '';
let request = 0;
let panel = null;
let saving = false;

function entryLabel() {
  return error ? 'Unavailable' : summary?.label ?? 'Checking…';
}

export function retryEntry() {
  return `<a class="retry-entry" href="#/retry" aria-controls="retry-panel" aria-expanded="${!!panel}">
    ${icon('refresh')}<b>Automatic retries</b><small>${entryLabel()}</small>${icon('chevron')}</a>`;
}

export function clearRetries() {
  request++;
  items = summary = null;
  error = '';
}

export async function refreshRetries() {
  const id = ++request;
  try {
    const result = await apiGetRetryQueue();
    if (id !== request) return;
    items = result.items;
    summary = retrySummary(items);
    error = '';
  } catch (err) {
    if (id !== request) return;
    items = summary = null;
    error = err.message;
  }
  const label = document.querySelector('.retry-entry small');
  if (label) label.textContent = entryLabel();
  if (panel) render();
}

function covers(root) {
  for (const tile of root.querySelectorAll('[data-cover]')) {
    artURL(Number(tile.dataset.cover), 'poster').then(url => {
      if (!url || !tile.isConnected) return;
      const img = new Image();
      img.alt = '';
      img.loading = 'lazy';
      img.src = url;
      tile.replaceChildren(img);
    });
  }
}

function render() {
  const list = panel.querySelector('#retry-list');
  const expanded = [...list.querySelectorAll('details[open]')].map(el => el.id);
  const focus = document.activeElement;
  const focusId = focus.closest('summary')?.parentElement.id || focus.id;
  const hadFocus = list.contains(focus);
  const top = panel.scrollTop;
  list.innerHTML = error ? `<p role="alert">${esc(error)}. Use Refresh retries to try again.</p>`
    : items ? queueHTML(items, summary) : '<p role="status">Checking retries…</p>';
  for (const id of expanded) {
    const group = document.getElementById(id);
    if (group) group.open = true;
  }
  if (hadFocus) {
    const node = document.getElementById(focusId);
    (node?.querySelector('summary') || node || panel.querySelector('button')).focus({ preventScroll: true });
  }
  panel.scrollTop = top;
  covers(list);
  const all = list.querySelector('[data-action="retry.all"]');
  if (all) setBusy(all, saving);
  const dialog = document.getElementById('retry-detail');
  if (dialog.open) {
    const file = items?.find(f => f.id === Number(dialog.dataset.id));
    if (file) showDetail(file);
    else closeDialog(dialog);
  }
}

function onEsc(event) {
  if (event.key === 'Escape' && !document.querySelector('dialog[open]')) closePanel();
}

export function show() {
  if (panel) return;
  panel = document.getElementById('retry-panel');
  panel.hidden = false;
  document.body.classList.add('has-retries');
  document.querySelector('.retry-entry')?.setAttribute('aria-expanded', 'true');
  document.addEventListener('keydown', onEsc);
  panel.querySelector('button').focus({ preventScroll: true });
  panel.scrollTop = 0;
  panel.querySelector('#retry-list').innerHTML = '<p role="status">Checking retries…</p>';
  // Initial loads are already requested by Missing. On reopen, don't offer
  // actions against the earlier count snapshot while the fresh one loads.
  if (items || error) refreshRetries();
}

export function hide() {
  if (!panel) return;
  closeDialog(document.getElementById('retry-detail'));
  document.removeEventListener('keydown', onEsc);
  document.body.classList.remove('has-retries');
  panel.hidden = true;
  panel.querySelector('#retry-list').replaceChildren();
  panel = null;
  const entry = document.querySelector('.retry-entry');
  entry?.setAttribute('aria-expanded', 'false');
  if (state.route.name === 'missing') entry?.focus({ preventScroll: true });
}

function showDetail(file) {
  const dialog = document.getElementById('retry-detail');
  dialog.dataset.id = file.id;
  dialog.innerHTML = detailHTML(file);
  covers(dialog);
  const button = dialog.querySelector('[data-action="retry.one"]');
  if (button) button.disabled = saving;
  openDialog(dialog);
}

async function queueFiles(button, files) {
  if (saving || !files.length) return;
  saving = true;
  setBusy(button, true);
  if (button.dataset.action === 'retry.one') {
    closeDialog(document.getElementById('retry-detail'));
    const all = panel.querySelector('[data-action="retry.all"]');
    if (all) all.disabled = true;
  }
  let failed = 0, message;
  for (const file of files) {
    try {
      await apiRearmFile(file.id);
    } catch (err) {
      failed++;
      message = err.message;
    }
  }
  const count = files.length - failed;
  toast(failed ? (files.length === 1 ? message : `Queued ${fmt(count)}. ${fmt(failed)} failed. Refresh retries and try again.`)
    : `Queued ${plural(count, 'file', 'files')} for the next check.`, { type: failed ? 'error' : 'success' });
  if (state.route.base === 'missing') await refreshRetries();
  saving = false;
  setBusy(button, false);
  for (const el of document.querySelectorAll('[data-action="retry.all"], [data-action="retry.one"]')) setBusy(el, false);
}

registerActions({
  'retry.close': closePanel,
  'retry.dismiss': () => closeDialog(document.getElementById('retry-detail')),
  'retry.refresh': async el => {
    setBusy(el, true);
    await refreshRetries();
    setBusy(el, false);
  },
  'retry.file': el => showDetail(items.find(file => file.id === Number(el.dataset.id))),
  'retry.one': el => queueFiles(el, items.filter(file => file.id === Number(el.dataset.id) && !file.due)),
  'retry.all': el => queueFiles(el, items.filter(file => file.terminal)),
});
