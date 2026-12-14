// The Missing screen: a first-run checklist until a provider is set and the
// library has been scanned, then the missing count with a fetch-all queue over the
// incomplete titles. The queue lives at module level so navigating away and
// back shows it still running.
import { state } from '../state.js';
import { on } from '../events.js';
import { titleRow } from '../components/titleRow.js';
import { applyBusy, fetchTitle } from '../fetching.js';
import { summarize } from '../data.js';
import { pageHeader, updatePageAction } from '../components/pageHeader.js';
import { registerActions } from '../actions.js';
import { setStatus, clearStatus } from '../status.js';
import { startScan, isScanning } from '../scan.js';
import { navigate } from '../router.js';
import { confirmDialog } from '../components/dialog.js';
import { apiTestProvider } from '../api.js';
import { toast, fmt, plural } from '../utils.js';
import { setupSteps } from './setup.js';
import { retryEntry, refreshRetries, clearRetries } from './retry.js';
import { createQueue, queueStatusText } from '../queue.js';
import { currentView } from '../components/viewSwitcher.js';
import { mountTitleToolbar } from '../components/titleToolbar.js';
import { createLazyGrid } from './views/lazyGrid.js';
import { postersHTML, hydratePosters } from './views/posters.js';
import { bannersHTML, hydrateBanners } from './views/banners.js';
import { overviewHTML, hydrateOverview } from './views/overview.js';

let root = null;
let offs = [];
let toolbar = null;
let hasMissing = false;
let queue = null;      // the running fetch-all queue, if any
let running = false;
let pending = false;   // a fetch-all is at the confirm/quota stage
let stopping = false;  // Stop was pressed; in-flight titles finish
let progress = { done: 0, total: 0, downloaded: 0, activeIds: [], doneIds: [] };
let queueIds = [];        // the queue's own id list — marks come from here only
const NO_MARKS = { queued: new Set(), active: new Set() };
const grid = createLazyGrid();    // lazy-reveal bookkeeping for the card views

// Which queue ids are in flight and which are still waiting. Pure and
// set-based: the queue completes out of order, so positions mean nothing, and
// ids outside the queue's own list are ignored — a title fetched by hand can
// never corrupt the marks.
export function marksFor(ids, doneIds, activeIds) {
  const known = new Set(ids);
  const done = new Set(doneIds.filter(id => known.has(id)));
  const active = new Set(activeIds.filter(id => known.has(id)));
  const queued = new Set(ids.filter(id => !done.has(id) && !active.has(id)));
  return { queued, active };
}

// Fetch all always queues every incomplete title, new content first,
// independent of the visible filters and sort order.
function incomplete(media) {
  const items = media.filter(m => (m.total_count || 0) > 0 && m.status !== 'complete');
  const isNew = m => m.is_new || (m.new_episodes || 0) > 0;
  items.sort((a, b) => {
    if (isNew(a) !== isNew(b)) return isNew(a) ? -1 : 1;
    const la = Date.parse(a.last_added || '') || 0;
    const lb = Date.parse(b.last_added || '') || 0;
    if (la !== lb) return lb - la;
    return String(a.name).localeCompare(String(b.name));
  });
  return items;
}

// One line for the whole queue: progress while running, "stopping" once Stop
// was pressed (with the button dropped), called right after createQueue too so
// the line exists before the first title finishes.
function renderQueueStatus() {
  if (stopping) {
    setStatus('queue', { text: 'Stopping after the current titles…' });
    return;
  }
  setStatus('queue', {
    text: queueStatusText(progress.done, progress.total, progress.downloaded),
    progress: progress.total ? progress.done / progress.total : 0,
    actionLabel: 'Stop',
    action: () => { stopping = true; queue?.stop(); renderQueueStatus(); },
  });
}

// Queue marks follow each title across layout changes.
function listView(items, marks) {
  const view = currentView();
  const markFor = (m) => (marks.active.has(m.id) ? 'is-fetching' : marks.queued.has(m.id) ? 'is-queued' : '');
  if (view === 'posters') return postersHTML(items, { markFor });
  if (view === 'banners') return bannersHTML(items, { markFor });
  if (view === 'overview') return overviewHTML(items, { markFor });
  return `<div class="title-list">${items.map(m => titleRow(m, { mark: markFor(m) })).join('')}</div>`;
}

function setupList(steps) {
  const step = (n, label, done, action, actionLabel) => `
    <li class="setup-step">
      ${done
        ? '<span class="setup-check" role="img" aria-label="Done">✓</span>'
        : `<span class="setup-num" aria-hidden="true">${n}</span>`}
      <span class="setup-label">${label}</span>
      <button type="button" class="button page-action" data-action="${action}">${actionLabel}</button>
    </li>`;
  return `<h1>Set up subtitle-fetcher</h1>
    <ol class="setup-list">
      ${step(1, 'Add a subtitle provider', steps.provider, 'missing.add-provider', 'Add provider')}
      ${step(2, 'Find movies and series', steps.scanned, 'missing.scan', 'Scan library')}
    </ol>`;
}

function updateSetupScan() {
  const button = root.querySelector('[data-action="missing.scan"]');
  if (button) updatePageAction(button, 'Scan library', 'Scanning…', isScanning());
}

function updateFetchAction() {
  if (!toolbar) return;
  const button = root.querySelector('.page-action');
  button.hidden = !hasMissing && !running;
  updatePageAction(button, 'Fetch all', running ? 'Fetching…' : 'Checking…', running || pending);
}

// quotaNote is the fetch-all confirm's quota sentence. SubDL and Wyzie impose
// daily request limits too (both have answered 429 daily_limit in production),
// so the old "Other providers have no daily limit" claim is gone.
export function quotaNote(remaining) {
  return `OpenSubtitles allows ${fmt(remaining)} more downloads today. SubDL and Wyzie also have daily request limits.`;
}

async function fetchAll() {
  if (running || pending) return;
  const ids = incomplete(state.media).map(m => m.id);
  if (ids.length === 0) return;
  pending = true; // a second click must not open another confirm mid-await
  updateFetchAction();

  let body = `<p>This searches ${plural(ids.length, 'incomplete title', 'incomplete titles')}, including any hidden by filters. Searches run two at a time. Keep this tab open until they finish.</p>`;
  if (state.health?.providers?.opensubtitles?.enabled) {
    // The quota line is a courtesy: any failure just leaves it out.
    try {
      const r = await apiTestProvider('opensubtitles');
      if (r?.ok && Number.isFinite(r.remaining_downloads)) {
        body += `<p>${quotaNote(r.remaining_downloads)}</p>`;
      }
    } catch { /* omit the line */ }
  }
  const ok = await confirmDialog({ title: 'Fetch all missing subtitles?', body, confirmLabel: 'Fetch all' });
  pending = false;
  if (!ok) {
    updateFetchAction();
    root?.querySelector('.page-action')?.focus({ preventScroll: true });
    return;
  }

  running = true;
  stopping = false;
  queueIds = ids;
  progress = { done: 0, total: ids.length, downloaded: 0, activeIds: [], doneIds: [] };
  renderQueueStatus();
  const batch = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  queue = createQueue({
    ids,
    run: (id) => fetchTitle(id, { quiet: true, batch }),
    onProgress: (p) => {
      progress = { done: p.done, total: p.total, downloaded: p.downloaded, activeIds: p.activeIds, doneIds: p.doneIds };
      renderQueueStatus();
      update();
    },
  });
  update();
  const res = await queue.start();
  running = false;
  queue = null;
  queueIds = [];
  clearStatus('queue');
  update();
  if (res.stoppedReason === 'empty') {
    toast('Stopped after 5 titles in a row found nothing. A provider may be out of downloads for today.', { type: 'error' });
  } else if (res.stoppedReason === 'user') {
    toast(`Stopped. ${plural(res.downloaded, 'subtitle', 'subtitles')} downloaded.`);
  } else {
    toast(`Finished. ${plural(res.downloaded, 'subtitle', 'subtitles')} downloaded.`);
  }
}

registerActions({
  'missing.add-provider': () => navigate('#/settings/providers'),
  'missing.scan': () => startScan(),
  'missing.fetch-all': fetchAll,
  'missing.reset-filters': () => toolbar.reset(),
});

export function mount(el) {
  root = el;
  offs = [on('busy', () => applyBusy(root)), on('data', refreshRetries), on('scan', updateSetupScan)];
  update();
  if (state.loaded) refreshRetries();
}

export function update() {
  if (!root) return;
  const steps = state.loaded ? setupSteps(state.health, state.media) : null;
  if (!steps?.done) {
    grid.stop();
    toolbar?.destroy();
    toolbar = null;
    root.innerHTML = steps
      ? setupList(steps) + retryEntry()
      : '<p class="lead">Loading…</p>';
    updateSetupScan();
    applyBusy(root);
    return;
  }
  if (!toolbar) {
    root.innerHTML = `${pageHeader('Missing', 'missing.fetch-all')}
      <div data-toolbar></div>
      ${retryEntry()}
      <div data-missing-list></div>`;
    toolbar = mountTitleToolbar(root.querySelector('[data-toolbar]'), 'missing', renderResults);
  }
  const { missingFiles } = summarize(state.media);
  hasMissing = missingFiles > 0;
  root.querySelector('.page-summary').textContent = hasMissing
    ? `${plural(missingFiles, 'file needs', 'files need')} subtitles`
    : 'Every file has subtitles.';
  updateFetchAction();
  renderResults();
}

// A delayed search must not replace the header after focus has moved to it.
function renderResults() {
  const seq = grid.begin();
  const items = hasMissing ? toolbar.visible() : [];
  const list = root.querySelector('[data-missing-list]');
  list.innerHTML = items.length
    ? listView(items, running ? marksFor(queueIds, progress.doneIds, progress.activeIds) : NO_MARKS)
    : hasMissing ? `<div class="title-results-empty">
        <p>No titles match these filters.</p>
        <button type="button" class="button" data-action="missing.reset-filters">Reset filters</button>
      </div>` : '';
  applyBusy(root);
  const view = currentView();
  const card = view === 'posters' ? [postersHTML, hydratePosters]
    : view === 'banners' ? [bannersHTML, hydrateBanners]
    : view === 'overview' ? [overviewHTML, hydrateOverview]
    : null;
  if (card && items.length > 0) {
    const gridEl = root.querySelector('.view-grid');
    // Observe from first paint: cards in sight shimmer while their art list
    // is still resolving, and each hydrator's pumpArt starts an img the
    // moment its data-src lands. A newer update (or unmount) wins; its own
    // render owns the observer from then on.
    grid.settle(seq, gridEl, root);
    card[1](gridEl, items);
  }
}

export function unmount() {
  for (const off of offs) off();
  offs = [];
  grid.stop();
  clearRetries();
  toolbar?.destroy();
  toolbar = null;
  root = null;
}
