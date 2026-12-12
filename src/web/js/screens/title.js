// The Title view: header, episodes/file, matching and details. It is a
// right-hand panel (≥ 1024px) over the list, or a full-screen sheet below,
// opening over the screen it came from. Closing always goes through the
// router (closeTitle), so history and the underlying screen's scroll survive.
import { state } from '../state.js';
import { on } from '../events.js';
import { findMedia, loadFiles, refreshReport } from '../data.js';
import { applyBusy } from '../fetching.js';
import { closeTitle } from '../router.js';
import { registerActions } from '../actions.js';
import { openDialog, closeDialog, confirmDialog } from '../components/dialog.js';
import { captionStrip, fileStrip } from '../components/captionStrip.js';
import { coverageSentence } from '../components/titleRow.js';
import { esc, toast, setBusy, episodeCode, middleTruncate } from '../utils.js';
import { icon } from '../icons.js';
import { apiGetNfo, apiBackfillNfo, apiDeleteSubtitle } from '../api.js';
import { groupBySeason } from './titleData.js';
import { detailsHTML } from './titleDetails.js';
import { openPicker } from '../dialogs/picker.js';
import { openImdbPicker } from '../dialogs/imdb.js';
import { openPreview } from '../dialogs/preview.js';

const WIDE = window.matchMedia('(min-width: 1024px)');

let openId = null;
let mode = 'panel';          // 'panel' (wide) or 'sheet' (dialog), fixed at open
let offs = [];               // event subscriptions for the open view
let seenFiles = false;       // has the per-file strip rendered once for this title
let prevSubs = new Map();    // fileId → has_subtitle at the previous render (for "fresh")
let openSeasons = new Set(); // season <details> keys left open
let seasonsSeeded = false;
let nfo = { status: 'idle', data: null, error: '' };  // idle | loading | ready | error
let artIndex = 0;
let backfilling = false;

// Esc or a backdrop click closes the sheet natively; keep the route in step so
// the same title can be reopened and back doesn't close something else.
document.getElementById('title-sheet').addEventListener('close', () => {
  if (state.route.name === 'title') closeTitle();
});

function hostEl() {
  return mode === 'panel' ? document.getElementById('title-panel') : document.getElementById('title-sheet');
}

// The element that actually scrolls: the panel itself, or the view inside the sheet.
function scrollHost(el) {
  return mode === 'panel' ? el : el.querySelector('.title-view');
}

// Desktop panel is not a dialog, so Esc needs a handler of its own. Overlays
// (picker, preview, confirm) keep their native Esc; this only closes the title.
function onEsc(event) {
  if (event.key !== 'Escape' || openId === null) return;
  if (document.querySelector('dialog[open]')) return;
  closeTitle();
}

// Files that gained a subtitle since the previous render animate in the strip.
function freshIds(files) {
  const fresh = new Set();
  if (seenFiles) {
    for (const f of files) {
      if (f.has_subtitle && !prevSubs.get(f.id)) fresh.add(f.id);
    }
  }
  prevSubs = new Map(files.map(f => [f.id, f.has_subtitle]));
  seenFiles = true;
  if (state.justFilled.has(openId)) state.justFilled.delete(openId);
  return fresh;
}

function headHTML(m, isSeries, files) {
  const meta = [`<span>${isSeries ? 'Series' : 'Movie'}</span>`];
  if (isSeries && m.year) meta.push(`<span>${esc(String(m.year))}</span>`);
  if (isSeries && m.air_status) meta.push(`<span>${esc(m.air_status)}</span>`);
  const strip = files
    ? fileStrip(files, { fresh: freshIds(files) })
    : captionStrip({ total: m.total_count || 0, withSubs: m.subtitles_count || 0 });
  const fetch = m.status === 'complete' ? ''
    : `<button type="button" class="button button--primary" data-action="fetch-title" data-id="${m.id}">${isSeries ? 'Fetch missing' : 'Fetch'}</button>`;
  return `<header class="tv-head">
    <div class="tv-head-top">
      <button type="button" class="icon-button tv-close" data-action="title.close" aria-label="Close">${icon(mode === 'panel' ? 'close' : 'back')}</button>
      <h2 class="tv-name">${esc(m.name)}</h2>
    </div>
    <p class="tv-meta">${meta.join('')}</p>
    <p class="tv-coverage">${esc(coverageSentence(m))}</p>
    <div class="tv-strip">${strip}</div>
    ${fetch ? `<div class="tv-head-actions">${fetch}</div>` : ''}
  </header>`;
}

function fileRow(m, f) {
  const code = episodeCode(f.season, f.episode);
  const name = `<span class="tv-file-name" title="${esc(f.name)}">${esc(middleTruncate(f.name, 44))}</span>`;
  let actions;
  if (f.has_subtitle) {
    const sub = f.subtitle_name || '';
    actions = `<span class="tv-file-sub" title="${esc(sub)}">${esc(sub)}</span>
      <button type="button" class="button button--small button--quiet" data-action="title.preview" data-file="${f.id}" data-name="${esc(sub)}">Preview</button>
      <button type="button" class="button button--small button--quiet" data-action="title.delete" data-file="${f.id}" data-name="${esc(sub)}">Delete</button>`;
  } else {
    actions = `<button type="button" class="button button--small" data-action="fetch-file" data-id="${m.id}" data-file="${f.id}">Fetch</button>
      <button type="button" class="button button--small button--quiet" data-action="title.choose" data-id="${m.id}" data-file="${f.id}">Choose…</button>`;
  }
  return `<div class="tv-file${f.has_subtitle ? ' is-have' : ''}">
    ${code ? `<span class="tv-file-code num">${code}</span>` : ''}
    ${name}
    <span class="tv-file-actions">${actions}</span>
  </div>`;
}

function seasonBlock(m, g) {
  const missing = g.files.some(f => !f.has_subtitle);
  const action = (g.number !== null && missing)
    ? `<button type="button" class="button button--small" data-action="fetch-season" data-id="${m.id}" data-season="${g.number}">Fetch season</button>`
    : '';
  const note = g.number === null ? '<span class="tv-season-note">Rescan to sort these into seasons.</span>' : '';
  return `<details class="tv-season" data-season-key="${g.key}"${openSeasons.has(g.key) ? ' open' : ''}>
    <summary class="tv-season-head">
      <span class="tv-season-title">${esc(g.label)}</span>
      <span class="tv-season-count num">${g.withSubs} of ${g.files.length}</span>
      ${action}${note}
    </summary>
    <div class="tv-season-body">${g.files.map(f => fileRow(m, f)).join('')}</div>
  </details>`;
}

function episodesHTML(m, isSeries, files) {
  const heading = isSeries ? 'Episodes' : 'File';
  if (!files) {
    return `<section class="tv-section"><h3>${heading}</h3><p class="text-dim">Loading files…</p></section>`;
  }
  const groups = groupBySeason(files);
  if (!isSeries) {
    const rows = groups.flatMap(g => g.files).map(f => fileRow(m, f)).join('');
    return `<section class="tv-section"><h3>${heading}</h3><div class="tv-files">${rows}</div></section>`;
  }
  if (!seasonsSeeded) {
    seasonsSeeded = true;
    for (const g of groups) if (g.files.some(f => !f.has_subtitle)) openSeasons.add(g.key);
  }
  return `<section class="tv-section"><h3>${heading}</h3>${groups.map(g => seasonBlock(m, g)).join('')}</section>`;
}

function matchingHTML(m) {
  const body = m.imdb_id
    ? `<p>IMDb id <a href="https://www.imdb.com/title/tt${encodeURIComponent(m.imdb_id)}/" target="_blank" rel="noopener">tt${esc(m.imdb_id)}</a></p>
       <button type="button" class="button button--small button--quiet" data-action="title.imdb" data-id="${m.id}">Change…</button>`
    : `<p class="text-dim">No IMDb id yet. Providers match by file name only.</p>
       <button type="button" class="button button--small" data-action="title.imdb" data-id="${m.id}">Set IMDb id</button>`;
  return `<section class="tv-section"><h3>Matching</h3>${body}</section>`;
}

function detailsSectionHTML(m) {
  let body;
  if (m.has_nfo) {
    if (nfo.status === 'error') {
      body = `<p class="text-dim">${esc(nfo.error)}</p>
        <button type="button" class="button button--small" data-action="title.nfo-retry" data-id="${m.id}">Try again</button>`;
    } else if (nfo.status === 'ready') {
      body = detailsHTML(m.id, nfo.data, artIndex);
    } else {
      body = '<p class="text-dim">Loading…</p>';
    }
  } else if ((state.settings?.tmdb_api_key || '') !== '') {
    body = `<p class="text-dim">No details yet.</p>
      <button type="button" class="button button--small" data-action="title.backfill" data-id="${m.id}"${backfilling ? ' disabled' : ''}>Download details from TMDB</button>`;
  } else {
    body = `<p class="text-dim">No details yet.</p>
      <p class="text-dim">Add a TMDB key in Settings to download details. <a href="#/settings/library">Open settings</a></p>`;
  }
  return `<section class="tv-section"><h3>Details</h3>${body}</section>`;
}

function viewHTML(m) {
  const isSeries = m.type === 'series';
  const files = state.filesById.get(openId);
  return `<div class="title-view">
    ${headHTML(m, isSeries, files)}
    ${episodesHTML(m, isSeries, files)}
    ${matchingHTML(m)}
    ${detailsSectionHTML(m)}
  </div>`;
}

// innerHTML can't carry behaviour: season toggles and broken art need listeners.
function wire(el) {
  for (const d of el.querySelectorAll('details[data-season-key]')) {
    d.addEventListener('toggle', () => {
      const k = d.dataset.seasonKey;
      if (d.open) openSeasons.add(k); else openSeasons.delete(k);
    });
  }
  for (const img of el.querySelectorAll('.tv-art-img')) {
    img.addEventListener('error', () => img.classList.add('is-broken'), { once: true });
  }
}

function render() {
  if (openId === null) return;
  const el = hostEl();
  if (!el) return;
  const m = findMedia(openId);
  const top = scrollHost(el)?.scrollTop || 0;
  el.innerHTML = m ? viewHTML(m) : '<div class="title-view"><p class="text-dim">Loading…</p></div>';
  const sh = scrollHost(el);
  if (sh) sh.scrollTop = top;
  if (m) wire(el);
  applyBusy(el);
}

async function loadNfo(id) {
  nfo = { status: 'loading', data: null, error: '' };
  try {
    const data = await apiGetNfo(id);
    if (openId !== id) return;
    nfo = { status: 'ready', data, error: '' };
    artIndex = 0;
  } catch (err) {
    if (openId !== id) return;
    nfo = { status: 'error', data: null, error: `Couldn't load the details. ${err?.message || ''}`.trim() };
  }
  render();
}

function onData() {
  if (openId === null) return;
  if (state.loaded && !findMedia(openId)) {
    toast('That title is no longer in your library.', { type: 'error' });
    closeTitle();
    return;
  }
  render();
}

function onFiles(mediaId) {
  if (openId !== null && mediaId === openId) render();
}

function onBusy() {
  if (openId !== null) applyBusy(hostEl());
}

function artStep(step) {
  const art = nfo.data?.art || [];
  if (art.length < 2) return;
  artIndex = (artIndex + step + art.length) % art.length;
  render();
}

async function backfill(el) {
  const id = Number(el.dataset.id);
  if (backfilling) return;
  backfilling = true;
  setBusy(el, true);
  try {
    await apiBackfillNfo(id);
    toast('Details downloaded');
    await refreshReport();
    if (openId === id) await loadNfo(id);
  } catch (err) {
    toast(`Couldn't download details. ${err?.message || ''}`.trim(), { type: 'error' });
  } finally {
    backfilling = false;
    if (openId === id) render();
  }
}

async function deleteSubtitle(el) {
  const fileId = Number(el.dataset.file);
  const name = el.dataset.name || '';
  const ok = await confirmDialog({
    title: 'Delete this subtitle?',
    body: name ? `${esc(name)} will be removed from disk.` : 'The subtitle will be removed from disk.',
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  setBusy(el, true);
  try {
    await apiDeleteSubtitle(fileId);
    toast('Subtitle deleted');
    await refreshReport();
    if (openId !== null) await loadFiles(openId, { force: true }).catch(() => {});
  } catch (err) {
    toast(`Couldn't delete the subtitle. ${err?.message || ''}`.trim(), { type: 'error' });
  } finally {
    setBusy(el, false);
  }
}

export function openTitle(id) {
  const same = openId === id;
  openId = id;
  mode = WIDE.matches ? 'panel' : 'sheet';
  if (!same) {
    seenFiles = false;
    prevSubs = new Map();
    openSeasons = new Set();
    seasonsSeeded = false;
    artIndex = 0;
    nfo = { status: 'idle', data: null, error: '' };
    backfilling = false;
    for (const off of offs) off();
    offs = [on('data', onData), on('files', onFiles), on('busy', onBusy)];
  }
  const el = hostEl();
  if (mode === 'panel') {
    closeDialog(document.getElementById('title-sheet'));
    document.getElementById('title-panel').hidden = false;
    document.body.classList.add('has-panel');
    document.addEventListener('keydown', onEsc);
  } else {
    document.getElementById('title-panel').hidden = true;
    document.body.classList.remove('has-panel');
    openDialog(el);
  }
  render();
  if (!same) {
    const sh = scrollHost(el);
    if (sh) sh.scrollTop = 0;
    el.querySelector('.tv-close')?.focus();
  }
  loadFiles(id).catch(err => {
    toast(`Couldn't load files. ${err?.message || ''}`.trim(), { type: 'error' });
  });
  const m = findMedia(id);
  if (m?.has_nfo && nfo.status === 'idle') loadNfo(id);
}

export function closeTitleView() {
  openId = null;
  for (const off of offs) off();
  offs = [];
  seenFiles = false;
  prevSubs = new Map();
  openSeasons = new Set();
  seasonsSeeded = false;
  nfo = { status: 'idle', data: null, error: '' };
  artIndex = 0;
  backfilling = false;
  document.removeEventListener('keydown', onEsc);
  closeDialog(document.getElementById('title-sheet'));
  document.getElementById('title-panel').hidden = true;
  document.body.classList.remove('has-panel');
}

export function isTitleOpen() {
  return openId !== null;
}

registerActions({
  'title.close': () => closeTitle(),
  'title.choose': (el) => openPicker(Number(el.dataset.file), Number(el.dataset.id)),
  'title.preview': (el) => openPreview(Number(el.dataset.file), el.dataset.name || ''),
  'title.delete': (el) => deleteSubtitle(el),
  'title.imdb': (el) => openImdbPicker(Number(el.dataset.id)),
  'title.art': (el) => artStep(Number(el.dataset.step)),
  'title.backfill': (el) => backfill(el),
  'title.nfo-retry': (el) => loadNfo(Number(el.dataset.id)),
});