// The Retry screen: a window on the retry queue (src/retry.go's sweep state)
// plus re-arm for the next sweep. The server computes next_due/due/terminal;
// this only renders and posts.
import { apiGetRetryQueue, apiRearmFile } from '../api.js';
import { groupByMedia, sortRetryItems, outcomeLabel } from './retryModel.js';
import { esc, relTime, setBusy, toast } from '../utils.js';

let root = null;
let terminalIds = [];
let loadId = 0;

export function mount(el) {
  root = el;
  root.innerHTML = `
    <h1>Retry queue</h1>
    <p class="text-dim" style="margin-bottom: var(--s-5)">
      Failed fetches retry on the hourly scan with an escalating backoff (24 h → 30 d).
      Re-arming gives a file one more attempt at the next sweep.
    </p>
    <div style="display: flex; gap: var(--s-3); margin-bottom: var(--s-5)">
      <button type="button" class="button button--primary" data-act="rearm-all" hidden>Re-arm all terminal</button>
      <button type="button" class="button" data-act="refresh">Refresh</button>
    </div>
    <div data-body>Loading…</div>`;
  root.addEventListener('click', onClick);
  load();
}

export function unmount() {
  loadId++;
  root = null;
  terminalIds = [];
}

async function load() {
  const body = root?.querySelector('[data-body]');
  if (!body) return;
  const id = ++loadId;
  try {
    const { items } = await apiGetRetryQueue();
    if (id === loadId) render(items);
  } catch (err) {
    if (id !== loadId) return;
    terminalIds = [];
    root.querySelector('[data-act="rearm-all"]').hidden = true;
    body.innerHTML = `<p class="text-dim">${esc(err.message)}</p>`;
  }
}

function render(items) {
  const body = root.querySelector('[data-body]');
  terminalIds = items.filter(it => it.terminal).map(it => it.id);
  root.querySelector('[data-act="rearm-all"]').hidden = terminalIds.length === 0;

  if (!items.length) {
    body.innerHTML = '<p class="text-dim">The retry queue is empty — no fetch is waiting on a backoff.</p>';
    return;
  }

  let html = '';
  for (const group of groupByMedia(sortRetryItems(items))) {
    html += `
      <h2>${esc(group.media_name)} <span class="text-dim">(${group.files.length})</span></h2>
      <div class="table-scroll">
      <table class="retry-table">
        <thead><tr><th>File</th><th>Attempts</th><th>Last attempt</th><th>Outcome</th><th>Next</th><th></th></tr></thead>
        <tbody>${group.files.map(rowHTML).join('')}</tbody>
      </table>
      </div>`;
  }
  body.innerHTML = html;
}

function rowHTML(it) {
  const next = it.terminal
    ? '<span class="text-dim">terminal</span>'
    : esc(relTime(it.next_due));
  const rearm = it.terminal || !it.due
    ? `<button type="button" class="button button--quiet" data-act="rearm" data-id="${it.id}">Re-arm</button>`
    : '<span class="text-dim">queued</span>';
  return `
    <tr>
      <td>${esc(it.file)}</td>
      <td>${it.attempts}</td>
      <td>${esc(relTime(it.last_attempt))}</td>
      <td>${esc(outcomeLabel(it.outcome))}</td>
      <td>${next}</td>
      <td>${rearm}</td>
    </tr>`;
}

async function onClick(e) {
  const btn = e.target.closest('button[data-act]');
  if (!btn || !root) return;
  if (btn.dataset.act === 'refresh') {
    await load();
    return;
  }
  setBusy(btn, true);
  try {
    if (btn.dataset.act === 'rearm-all') {
      const ids = terminalIds;
      let failed = 0;
      for (const id of ids) {
        try {
          await apiRearmFile(id);
        } catch {
          failed++;
        }
      }
      toast(failed ? `Re-armed ${ids.length - failed}, ${failed} failed`
        : `Re-armed ${ids.length} file(s) for the next sweep`, { type: failed ? 'error' : 'success' });
    } else {
      await apiRearmFile(Number(btn.dataset.id));
      toast('Re-armed for the next sweep');
    }
  } catch (err) {
    toast(err.message, { type: 'error' });
  } finally {
    setBusy(btn, false);
  }
  await load();
}
