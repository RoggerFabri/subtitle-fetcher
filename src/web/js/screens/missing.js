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
import { createQueue } from '../queue.js';

const TYPE_KEY = 'sf.missing.type';
const TYPES = ['all', 'movies', 'series'];
const TYPE_LABELS = { all: 'All', movies: 'Movies', series: 'Series' };

let root = null;
let offs = [];
let type = 'all';
let queue = null;   // the running fetch-all queue, if any
let running = false;

function readType() {
  try {
    const t = localStorage.getItem(TYPE_KEY);
    if (TYPES.includes(t)) type = t;
  } catch { /* private mode: keep the default */ }
}

// Incomplete titles for the current filter, new content first.
function listed(media) {
  const items = media.filter(m =>
    (m.total_count || 0) > 0 && m.status !== 'complete' &&
    (type === 'all' || (type === 'movies' ? m.type !== 'series' : m.type === 'series')));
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

function rowHtml(m) {
  const html = titleRow(m);
  if (m.type === 'series') return html;
  // Movies get a secondary Choose… next to Fetch, for picking a subtitle by hand.
  const choose = `<button type="button" class="button button--quiet" data-action="missing.choose" data-id="${m.id}">Choose…</button>`;
  return html.replace(/<\/div>\s*<\/article>$/, `${choose}</div>\n</article>`);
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

async function fetchAll() {
  if (running) return;
  const ids = listed(state.media).map(m => m.id);
  if (ids.length === 0) return;

  let body = `<p>This fetches subtitles for ${fmt(ids.length)} titles, two at a time. Keep this tab open until it finishes.</p>`;
  if (state.health?.providers?.opensubtitles?.enabled) {
    // The quota line is a courtesy: any failure just leaves it out.
    try {
      const r = await apiTestProvider('opensubtitles');
      if (r && !r.error && Number.isFinite(r.downloads_remaining)) {
        body += `<p>OpenSubtitles allows ${fmt(r.downloads_remaining)} more downloads today. Other providers have no daily limit.</p>`;
      }
    } catch { /* omit the line */ }
  }
  const ok = await confirmDialog({ title: 'Fetch all missing subtitles?', body, confirmLabel: 'Fetch all' });
  if (!ok) return;

  running = true;
  queue = createQueue({
    ids,
    run: (id) => fetchTitle(id, { quiet: true }),
    onProgress: ({ done, total }) => {
      setStatus('queue', {
        text: `Fetching ${fmt(done)} of ${fmt(total)} titles`,
        progress: total ? done / total : 0,
        actionLabel: 'Stop',
        action: () => queue?.stop(),
      });
      update();
    },
  });
  update();
  const res = await queue.start();
  running = false;
  queue = null;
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
  offs = [on('busy', () => applyBusy(root))];
  update();
}

export function update() {
  if (!root) return;
  if (!state.loaded) {
    root.innerHTML = '<p class="lead">Loading…</p>';
    return;
  }
  const steps = setupSteps(state.health, state.media);
  if (!steps.done) {
    root.innerHTML = setupList(steps);
    applyBusy(root);
    return;
  }
  const { missingFiles } = summarize(state.media);
  const items = missingFiles > 0 ? listed(state.media) : [];
  const rows = items.map(rowHtml).join('');
  const hero = missingFiles > 0
    ? `<p class="subtitle-text">${fmt(missingFiles)} ${missingFiles === 1 ? 'file is' : 'files are'} waiting for subtitles.</p>
       <button type="button" class="button button--primary" data-action="missing.fetch-all"${running ? ' disabled' : ''}>${running ? 'Fetching…' : 'Fetch all missing'}</button>`
    : '<p class="subtitle-text">Every file has subtitles.</p>';
  root.innerHTML = `
    <div class="missing-hero">${hero}</div>
    ${items.length > 0 ? `<div class="missing-filter">${typeToggle()}</div><div class="title-list">${rows}</div>` : ''}`;
  applyBusy(root);
}

export function unmount() {
  for (const off of offs) off();
  offs = [];
  root = null;
}
