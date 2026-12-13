import { apiActivity } from '../api.js';
import { registerActions } from '../actions.js';
import { openDialog, closeDialog } from '../components/dialog.js';
import { closePanel, navigate } from '../router.js';
import { findMedia } from '../data.js';
import { esc } from '../utils.js';
import { hydrateCovers } from './views/kit.js';
import { activityHeader, groupRuns, historyHTML, runHTML, runHeading, resultHTML } from './activityView.js';

const panel = document.getElementById('activity-panel');
const header = panel.querySelector('header');
const body = panel.querySelector('.av-body');
const detail = document.getElementById('activity-detail');
const toggle = document.getElementById('activity-toggle');
let filter = 'all';
let mediaId = null;
let rows = [];
let files = [];
let selected = null;
let scroll = 0;
let timer, pending;
let loaded = false;

function draw() {
  const runs = groupRuns(rows, filter, mediaId);
  const run = runs.find(r => r.id === selected);
  const top = panel.scrollTop;
  const active = document.activeElement;
  const focusKey = active.dataset.run || active.dataset.file;
  const expanded = new Map([...body.querySelectorAll('details')].map(el => [el.dataset.media, el.open]));
  if (!run) selected = null;
  const heading = activityHeader(run, filter);
  if (header.innerHTML !== heading) header.innerHTML = heading;
  if (!loaded) {
    body.innerHTML = '<p role="status">Loading activity…</p>';
    return;
  }
  if (run) {
    body.innerHTML = runHeading(run) + runHTML(files, filter, mediaId);
    for (const el of body.querySelectorAll('details')) {
      if (expanded.has(el.dataset.media)) el.open = expanded.get(el.dataset.media);
    }
  } else {
    const title = mediaId ? `<div class="av-scope"><b>${esc(findMedia(mediaId)?.name || rows.find(r => r.media_id === mediaId)?.media_name || 'Title')}</b>
      <button class="button button--quiet" data-action="activity.all">All titles</button></div>` : '';
    body.innerHTML = title + historyHTML(runs, new Date(), !!mediaId || filter !== 'all');
  }
  hydrateCovers(body);
  panel.scrollTop = top;
  if (focusKey && !active.isConnected) {
    body.querySelector(`[data-run="${focusKey}"], [data-file="${focusKey}"]`)?.focus({ preventScroll: true });
  }
}

// Check only while visible. Run details are immutable except for newly
// completed files or retention, so a change in the count invalidates them.
async function refresh() {
  clearTimeout(timer);
  pending?.abort();
  const request = new AbortController();
  pending = request;
  try {
    const next = await apiActivity(null, request.signal);
    if (request.signal.aborted) return;
    if (selected) {
      const total = next.reduce((n, r) => n + (r.run === selected ? r.downloaded + r.none + r.error : 0), 0);
      if (total !== files.length) {
        const results = await apiActivity(selected, request.signal);
        if (request.signal.aborted) return;
        files = results;
      }
    }
    const changed = !loaded || next.length !== rows.length || next.some((r, i) => {
      const prev = rows[i];
      return r.run !== prev.run || r.media_id !== prev.media_id || r.at !== prev.at || r.downloaded !== prev.downloaded || r.none !== prev.none || r.error !== prev.error;
    });
    rows = next;
    loaded = true;
    if (changed || (selected && !body.querySelector('details'))) draw();
  } catch (err) {
    if (request.signal.aborted) return;
    loaded = false;
    body.innerHTML = `<p role="alert">${esc(err.message)}</p><button class="button" data-action="activity.refresh">Try again</button>`;
  } finally {
    if (!request.signal.aborted) timer = setTimeout(refresh, 15000);
  }
}

function visibility() {
  if (document.hidden) {
    clearTimeout(timer);
    pending?.abort();
  } else refresh();
}

function back() {
  if (!selected) return closePanel();
  pending?.abort();
  const previous = selected;
  files = [];
  selected = null;
  draw();
  panel.scrollTop = scroll;
  body.querySelector(`[data-run="${previous}"]`)?.focus({ preventScroll: true });
  refresh();
}

function keydown(event) {
  if (event.key === 'Escape' && !document.querySelector('dialog[open]')) back();
}

export function show(id) {
  filter = 'all';
  mediaId = id || null;
  selected = null;
  panel.hidden = false;
  document.body.classList.add('has-activity');
  toggle.setAttribute('aria-expanded', 'true');
  document.addEventListener('keydown', keydown);
  document.addEventListener('visibilitychange', visibility);
  draw();
  panel.scrollTop = 0;
  header.querySelector('button').focus({ preventScroll: true });
  refresh();
}

export function hide() {
  if (panel.hidden) return;
  clearTimeout(timer);
  pending?.abort();
  closeDialog(detail);
  document.removeEventListener('keydown', keydown);
  document.removeEventListener('visibilitychange', visibility);
  document.body.classList.remove('has-activity');
  panel.hidden = true;
  body.replaceChildren();
  rows = [];
  files = [];
  loaded = false;
  toggle.setAttribute('aria-expanded', 'false');
  toggle.focus({ preventScroll: true });
}

registerActions({
  'activity.open': el => panel.hidden ? navigate(el.dataset.id ? `#/activity/${el.dataset.id}` : '#/activity') : closePanel(),
  'activity.back': back,
  'activity.refresh': refresh,
  'activity.all': () => navigate('#/activity'),
  'activity.filter': el => {
    filter = el.dataset.filter;
    draw();
    panel.scrollTop = 0;
    header.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
  },
  'activity.run': el => {
    selected = el.dataset.run;
    scroll = panel.scrollTop;
    panel.scrollTop = 0;
    header.innerHTML = activityHeader(rows.find(r => r.run === selected), filter);
    header.querySelector('button').focus({ preventScroll: true });
    body.innerHTML = '<p role="status">Loading results…</p>';
    refresh();
  },
  'activity.file': el => {
    const file = files.find(f => f.id === Number(el.dataset.file));
    detail.innerHTML = resultHTML(file);
    hydrateCovers(detail);
    openDialog(detail);
  },
  'activity.dismiss': () => closeDialog(detail),
});
