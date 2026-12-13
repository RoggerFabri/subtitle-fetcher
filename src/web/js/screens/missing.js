// The Missing screen: a first-run checklist until a provider is set and the
// library has been scanned, then the hero count with a fetch-all queue over the
// incomplete titles. The queue lives at module level so navigating away and
// back shows it still running.
import { state } from '../state.js';
import { on } from '../events.js';
import { titleRow } from '../components/titleRow.js';
import { applyBusy, fetchTitle } from '../fetching.js';
import { loadFiles, summarize } from '../data.js';
import { registerActions } from '../actions.js';
import { setStatus, clearStatus } from '../status.js';
import { startScan } from '../scan.js';
import { navigate } from '../router.js';
import { confirmDialog } from '../components/dialog.js';
import { apiTestProvider } from '../api.js';
import { toast, setBusy, fmt } from '../utils.js';
import { setupSteps } from './setup.js';
import { retryEntry, refreshRetries, clearRetries } from './retry.js';
import { createQueue, queueStatusText } from '../queue.js';
import { viewSwitcherHTML, bindViewSwitcher, currentView } from '../components/viewSwitcher.js';
import { createLazyGrid } from './views/lazyGrid.js';
import { postersHTML, hydratePosters } from './views/posters.js';
import { bannersHTML, hydrateBanners } from './views/banners.js';
import { overviewHTML, hydrateOverview } from './views/overview.js';

const TYPE_KEY = 'sf.missing.type';
const TYPES = ['all', 'movies', 'series'];
const TYPE_LABELS = { all: 'All', movies: 'Movies', series: 'Series' };

let root = null;
let offs = [];
let type = 'all';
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

function readType() {
  try {
    const t = localStorage.getItem(TYPE_KEY);
    if (TYPES.includes(t)) type = t;
  } catch { /* private mode: keep the default */ }
}

// Every incomplete title, new content first. The queue and the list share this
// order; the type toggle only narrows the list, never what "Fetch all" fetches.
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

function listed(media) {
  return incomplete(media).filter(m =>
    type === 'all' || (type === 'movies' ? m.type !== 'series' : m.type === 'series'));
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

function rowHtml(m, mark = '') {
  if (m.type === 'series') return titleRow(m, { mark });
  // Movies get a secondary Choose… next to Fetch, for picking a subtitle by hand.
  const choose = `<button type="button" class="button button--quiet" data-action="missing.choose" data-id="${m.id}">Choose…</button>`;
  return titleRow(m, { secondary: choose, mark });
}

// The list area for the current view. Posters, banners and overview get the
// fetch-action grids; every other view gets the rows list. While a queue runs,
// each row/card carries is-fetching (in flight) or is-queued (waiting).
function listView(items, marks) {
  const view = currentView();
  const markFor = (m) => (marks.active.has(m.id) ? 'is-fetching' : marks.queued.has(m.id) ? 'is-queued' : '');
  if (view === 'posters') return postersHTML(items, { actions: 'fetch', markFor });
  if (view === 'banners') return bannersHTML(items, { actions: 'fetch', markFor });
  if (view === 'overview') return overviewHTML(items, { actions: 'fetch', markFor });
  return `<div class="title-list">${items.map(m => rowHtml(m, markFor(m))).join('')}</div>`;
}

function setupList(steps) {
  const step = (n, label, done, action, actionLabel) => `
    <li class="setup-step">
      ${done
        ? '<span class="setup-check" role="img" aria-label="Done">✓</span>'
        : `<span class="setup-num" aria-hidden="true">${n}</span>`}
      <span class="setup-label">${label}</span>
      <button type="button" class="button" data-action="${action}">${actionLabel}</button>
    </li>`;
  return `<h1>Set up subtitle-fetcher</h1>
    <ol class="setup-list">
      ${step(1, 'Add a subtitle provider', steps.provider, 'missing.add-provider', 'Add provider')}
      ${step(2, 'Scan your library', steps.scanned, 'missing.scan', 'Scan now')}
    </ol>`;
}

function typeToggle() {
  return `<div class="segmented missing-types" role="group" aria-label="Show titles">
    ${TYPES.map(t => `<button type="button" data-action="missing.type" data-type="${t}" aria-pressed="${t === type}">${TYPE_LABELS[t]}</button>`).join('')}
  </div>`;
}

// quotaNote is the fetch-all confirm's quota sentence. SubDL and Wyzie impose
// daily request limits too (both have answered 429 daily_limit in production),
// so the old "Other providers have no daily limit" claim is gone.
export function quotaNote(remaining) {
  return `OpenSubtitles allows ${fmt(remaining)} more downloads today. SubDL and Wyzie also have daily request limits.`;
}

async function fetchAll() {
  if (running || pending) return;
  // "Fetch all" means all: the type toggle narrows the list, not the queue.
  const ids = incomplete(state.media).map(m => m.id);
  if (ids.length === 0) return;
  pending = true; // a second click must not open another confirm mid-await

  let body = `<p>This fetches subtitles for ${fmt(ids.length)} titles, two at a time. Keep this tab open until it finishes.</p>`;
  if (state.health?.providers?.opensubtitles?.enabled) {
    // The quota line is a courtesy: any failure just leaves it out.
    try {
      const r = await apiTestProvider('opensubtitles');
      if (r?.ok && Number.isFinite(r.remaining_downloads)) {
        body += `<p>${quotaNote(r.remaining_downloads)}</p>`;
      }
    } catch { /* omit the line */ }
  }
  const ok = await confirmDialog({ title: 'Fetch all missing subtitles?', body, confirmLabel: 'Fetch' });
  pending = false;
  if (!ok) return;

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
    toast(`Stopped. ${fmt(res.downloaded)} subtitles downloaded.`);
  } else {
    toast(`Finished. ${fmt(res.downloaded)} subtitles downloaded.`);
  }
}

registerActions({
  'missing.add-provider': () => navigate('#/settings/providers'),
  'missing.scan': () => startScan(),
  'missing.fetch-all': fetchAll,
  'missing.type': (el) => {
    const t = el.dataset.type;
    if (!TYPES.includes(t) || t === type) return;
    type = t;
    try { localStorage.setItem(TYPE_KEY, t); } catch { /* not fatal */ }
    update();
  },
  'missing.choose': async (el) => {
    const id = Number(el.dataset.id);
    let openPicker;
    try {
      ({ openPicker } = await import('../dialogs/picker.js'));
    } catch {
      toast('Not available yet', { type: 'info' });
      return;
    }
    setBusy(el, true);
    try {
      const files = await loadFiles(id);
      const file = files.find(f => !f.has_subtitle) || files[0];
      if (file) openPicker(file.id, id);
      else toast('No files found for this title.', { type: 'error' });
    } catch (err) {
      toast(`Couldn't load files. ${err?.message || ''}`.trim(), { type: 'error' });
    } finally {
      setBusy(el, false);
    }
  },
});

export function mount(el) {
  root = el;
  readType();
  bindViewSwitcher(root, () => update());
  offs = [on('busy', () => applyBusy(root)), on('data', refreshRetries)];
  update();
  if (state.loaded) refreshRetries();
}

export function update() {
  if (!root) return;
  const seq = grid.begin();
  if (!state.loaded) {
    root.innerHTML = '<p class="lead">Loading…</p>';
    return;
  }
  const steps = setupSteps(state.health, state.media);
  if (!steps.done) {
    root.innerHTML = setupList(steps) + retryEntry();
    applyBusy(root);
    return;
  }
  const { missingFiles } = summarize(state.media);
  const items = missingFiles > 0 ? listed(state.media) : [];
  const message = missingFiles > 0
    ? `${fmt(missingFiles)} ${missingFiles === 1 ? 'file needs' : 'files need'} subtitles`
    : 'Every file has subtitles.';
  const hero = `<div><h1>Missing</h1><p class="text-dim">${message}</p></div>
    ${missingFiles ? `<button type="button" class="button button--primary" data-action="missing.fetch-all"${running ? ' disabled' : ''}>${running ? 'Fetching…' : 'Fetch'}</button>` : ''}`;
  // The view switcher stays on the screen even when nothing is missing; the
  // type toggle only makes sense with incomplete titles. listView() picks the
  // renderer (posters, banners and overview render cards).
  const filterRow = `<div class="missing-filter">
    ${viewSwitcherHTML(currentView())}
    ${missingFiles > 0 ? typeToggle() : ''}
  </div>`;
  const below = missingFiles > 0
    ? `${filterRow}
       ${items.length > 0
         ? listView(items, running ? marksFor(queueIds, progress.doneIds, progress.activeIds) : NO_MARKS)
         : `<p class="lead missing-empty">${type === 'series' ? 'No series' : 'No movies'} are missing subtitles.</p>`}`
    : filterRow;
  root.innerHTML = `<div class="missing-hero">${hero}</div>${retryEntry()}${below}`;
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
  root = null;
}
