// The Title view: header, a rows card (file, matching, details, plot), the
// series episode block, and the Fetch button at the top and in a sticky bar.
// It is a right-hand panel (≥ 1024px) over the list, or a full-screen sheet
// below, opening over the screen it came from. Closing always goes through
// the router (closeTitle), so history and the underlying screen's scroll
// survive.
import { state } from '../state.js';
import { on } from '../events.js';
import { findMedia, loadFiles, refreshReport } from '../data.js';
import { applyBusy } from '../fetching.js';
import { closeTitle } from '../router.js';
import { registerActions } from '../actions.js';
import { openDialog, closeDialog, confirmDialog } from '../components/dialog.js';
import { captionStrip, fileStrip } from '../components/captionStrip.js';
import { coverageSentence } from '../components/titleRow.js';
import { esc, toast, setBusy, middleTruncate } from '../utils.js';
import { icon } from '../icons.js';
import { apiGetNfo, apiGetArtList, apiBackfillNfo, apiDeleteSubtitle } from '../api.js';
import { groupBySeason, freshFileIds, subtitleSnapshot, filesToShow } from './titleData.js';
import { artHTML, plotHTML, detailsBitsHTML } from './titleDetails.js';
import { episodesHTML, fileActions } from './titleFiles.js';
import { openPicker } from '../dialogs/picker.js';
import { openImdbPicker } from '../dialogs/imdb.js';
import { openPreview } from '../dialogs/preview.js';

const WIDE = window.matchMedia('(min-width: 1024px)');

let openId = null;
let mode = 'panel';          // 'panel' (wide) or 'sheet' (dialog), fixed at open
let offs = [];               // event subscriptions for the open view
let lastFiles = null;        // the list last drawn for this title; kept while a reload lands
let prevSubs = null;         // subtitle snapshot at the previous render (for "fresh")
let loadingFiles = false;    // a loadFiles started from onData is in flight
let rawOpen = false;         // "Show NFO file" left open
let openSeasons = new Set(); // season <details> keys left open
let seasonsSeeded = false;
let nfo = { status: 'idle', data: null, error: '' };  // idle | loading | ready | error
// Folder art fallback: /api/media/{id}/art?list=1 lists the folder's images
// with or without an NFO, so a title whose tvshow.nfo is missing (or whose NFO
// carries no art) still shows its poster art. idle | loading | ready | empty.
let folderArt = { status: 'idle', items: [] };
let artIndex = 0;
let backfilling = false;
let artTouchOff = null;     // removes the current frame's swipe listeners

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

// Files that gained a subtitle since the previous render animate in the strip,
// but only when an action of ours (state.justFilled) caused it.
function freshIds(files) {
  const fresh = state.justFilled.has(openId) ? freshFileIds(prevSubs, files) : new Set();
  prevSubs = subtitleSnapshot(files);
  if (fresh.size) state.justFilled.delete(openId);
  return fresh;
}

function headHTML(m, isSeries, files, fresh) {
  const meta = [`<span>${isSeries ? 'Series' : 'Movie'}</span>`];
  if (isSeries && m.year) meta.push(`<span>${esc(String(m.year))}</span>`);
  if (isSeries && m.air_status) meta.push(`<span>${esc(m.air_status)}</span>`);
  const strip = files
    ? fileStrip(files, { fresh })
    : captionStrip({ total: m.total_count || 0, withSubs: m.subtitles_count || 0 });
  return `<header class="tv-head">
    <div class="tv-head-top">
      <button type="button" class="icon-button tv-close" data-action="title.close" aria-label="Close">${icon(mode === 'panel' ? 'close' : 'back')}</button>
      <h2 class="tv-name">${esc(m.name)}</h2>
    </div>
    <p class="tv-meta">${meta.join('')}</p>
    <p class="tv-coverage">${esc(coverageSentence(m))}</p>
    <div class="tv-strip">${strip}</div>
  </header>`;
}

// The Fetch action, rendered twice while the title is incomplete: once under
// the header and once in the sticky .tv-foot. Both are hidden exactly when
// the title is complete.
function fetchButton(m) {
  return `<button type="button" class="button button--primary" data-action="fetch-title" data-id="${m.id}">Fetch</button>`;
}

function fetchBar(m) {
  return m.status === 'complete' ? '' : `<div class="tv-head-actions">${fetchButton(m)}</div>`;
}

function footBar(m) {
  return m.status === 'complete' ? '' : `<div class="tv-foot">${fetchButton(m)}</div>`;
}

// One card row: label left, value right, trailing actions. Rows without
// actions (Plot) omit the third span.
function rowHTML(label, value, actions = '') {
  return `<div class="tv-row">
    <span class="tv-row-label">${label}</span>
    <span class="tv-row-value">${value}</span>
    ${actions ? `<span class="tv-row-actions">${actions}</span>` : ''}
  </div>`;
}

function fileCardRow(m, f, label) {
  const sub = f.subtitle_name || '';
  const subLine = f.has_subtitle && sub
    ? `<span class="tv-file-sub" title="${esc(sub)}">${esc(middleTruncate(sub, 44))}</span>` : '';
  return rowHTML(label,
    `<span class="tv-file-name" title="${esc(f.name)}">${esc(middleTruncate(f.name, 44))}</span>${subLine}`,
    fileActions(m, f));
}

function matchingRow(m) {
  const value = m.imdb_id
    ? `<a href="https://www.imdb.com/title/tt${encodeURIComponent(m.imdb_id)}/" target="_blank" rel="noopener">tt${esc(m.imdb_id)}</a>`
    : '<span class="text-dim">No IMDb id yet. Providers match by file name only.</span>';
  const actions = m.imdb_id
    ? `<button type="button" class="button button--small button--quiet" data-action="title.imdb" data-id="${m.id}">Change…</button>`
    : `<button type="button" class="button button--small" data-action="title.imdb" data-id="${m.id}">Set IMDb id</button>`;
  return rowHTML('Matching', value, actions);
}

function detailsRow(m, resp) {
  if (m.has_nfo) {
    if (nfo.status === 'error') {
      return rowHTML('Details', `<span class="text-dim">${esc(nfo.error)}</span>`,
        `<button type="button" class="button button--small" data-action="title.nfo-retry" data-id="${m.id}">Try again</button>`);
    }
    if (nfo.status === 'ready') return rowHTML('Details', detailsBitsHTML(resp, rawOpen));
    return rowHTML('Details', '<span class="text-dim">Loading…</span>');
  }
  if ((state.settings?.tmdb_api_key || '') !== '') {
    return rowHTML('Details', '<span class="text-dim">No details yet.</span>',
      `<button type="button" class="button button--small" data-action="title.backfill" data-id="${m.id}"${backfilling ? ' disabled' : ''}>Download details from TMDB</button>`);
  }
  return rowHTML('Details', '<span class="text-dim">No details yet. Add a TMDB key in Settings to download details. <a href="#/settings/library">Open settings</a></span>');
}

// The one card that replaces the headed File/Matching/Details sections.
// Movie files get a row each (the label only on the first); series files live
// in the season block below. `resp` is the NFO API response, or null.
function rowsCardHTML(m, files, resp) {
  const rows = [];
  if (m.type !== 'series') {
    if (!files) rows.push(rowHTML('File', '<span class="text-dim">Loading…</span>'));
    else files.forEach((f, i) => rows.push(fileCardRow(m, f, i === 0 ? 'File' : '')));
  }
  rows.push(matchingRow(m));
  rows.push(detailsRow(m, resp));
  const plot = resp ? plotHTML(resp) : '';
  if (plot) {
    rows.push(`<div class="tv-row tv-row--plot"><span class="tv-row-label">Plot</span><span class="tv-row-value">${plot}</span></div>`);
  }
  return `<div class="tv-rows">${rows.join('')}</div>`;
}

export function viewHTML(m, files, fresh) {
  const isSeries = m.type === 'series';
  const groups = files ? groupBySeason(files) : null;
  if (groups && isSeries && !seasonsSeeded) {
    seasonsSeeded = true;
    for (const g of groups) if (g.files.some(f => !f.has_subtitle)) openSeasons.add(g.key);
  }
  // nfo.data is the API response ({ data, art, raw }); "ready" gates the art
  // overlay, the parsed bits and the plot row.
  const resp = nfo.status === 'ready' ? nfo.data : null;
  const art = currentArt(resp);
  const artSlot = art.length
    ? artHTML(m.id, art, artIndex)
    : folderArt.status === 'loading' ? '<div class="tv-art-loading" aria-hidden="true"></div>' : '';
  return `<div class="title-view">
    ${headHTML(m, isSeries, files, fresh)}
    ${fetchBar(m)}
    ${artSlot}
    ${rowsCardHTML(m, files, resp)}
    ${isSeries ? episodesHTML(m, groups, openSeasons) : ''}
    ${footBar(m)}
  </div>`;
}

// The art the carousel shows: the NFO response when it carries art of its
// own, else the folder's inventory from loadFolderArt.
function currentArt(resp) {
  if (resp?.art?.length) return resp.art;
  return folderArt.status === 'ready' ? folderArt.items : [];
}

// innerHTML can't carry behaviour: season toggles and broken art need listeners.
function wire(el) {
  for (const d of el.querySelectorAll('details[data-season-key]')) {
    d.addEventListener('toggle', () => {
      const k = d.dataset.seasonKey;
      if (d.open) openSeasons.add(k); else openSeasons.delete(k);
    });
  }
  el.querySelector('details.tv-raw')?.addEventListener('toggle', (e) => { rawOpen = e.target.open; });
  for (const img of el.querySelectorAll('.tv-art-img')) {
    img.addEventListener('error', () => img.classList.add('is-broken'), { once: true });
  }
  bindArtSwipe(el);
}

// Swipe on the frame pages the art through the same title.art step as the
// chevrons. One frame is live at a time; the old listener goes before the
// new one binds, and every remover lands in offs so closing the view drops it.
function bindArtSwipe(el) {
  if (artTouchOff) {
    const i = offs.indexOf(artTouchOff); // replace, don't accumulate
    if (i !== -1) offs.splice(i, 1);
    artTouchOff();
    artTouchOff = null;
  }
  const frame = el.querySelector('.tv-art-frame');
  if (!frame) return;
  let sx = null, sy = null;   // set by touchstart; a touchend without one is ignored
  const start = (e) => {
    const t = e.touches[0];
    if (t) { sx = t.clientX; sy = t.clientY; }
  };
  const end = (e) => {
    const t = e.changedTouches[0];
    if (!t || sx === null) return;
    const dx = t.clientX - sx;
    const dy = t.clientY - sy;
    sx = null; sy = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) artStep(dx < 0 ? 1 : -1);
  };
  frame.addEventListener('touchstart', start, { passive: true });
  frame.addEventListener('touchend', end, { passive: true });
  artTouchOff = () => {
    frame.removeEventListener('touchstart', start);
    frame.removeEventListener('touchend', end);
  };
  offs.push(artTouchOff);
}

// A re-render replaces the buttons; remember which one had focus by its
// action and ids, and focus its replacement.
function focusSelector(el) {
  const a = document.activeElement;
  if (!a || !el.contains(a) || !a.dataset?.action) return '';
  let sel = `[data-action="${CSS.escape(a.dataset.action)}"]`;
  for (const k of ['id', 'file', 'season', 'step', 'index']) {
    if (a.dataset[k] !== undefined) sel += `[data-${k}="${CSS.escape(a.dataset[k])}"]`;
  }
  return sel;
}

function restoreFocus(el, sel) {
  if (sel) el.querySelector(sel)?.focus({ preventScroll: true });
}

function render() {
  if (openId === null) return;
  const el = hostEl();
  if (!el) return;
  const m = findMedia(openId);
  const top = scrollHost(el)?.scrollTop || 0;
  const focus = focusSelector(el);
  const files = filesToShow(state.filesById.get(openId), lastFiles);
  let fresh = new Set();
  if (m && files) { fresh = freshIds(files); lastFiles = files; }
  el.innerHTML = m ? viewHTML(m, files, fresh) : '<div class="title-view"><p class="text-dim">Loading…</p></div>';
  const sh = scrollHost(el);
  if (sh) sh.scrollTop = top;
  if (m) wire(el);
  applyBusy(el);
  restoreFocus(el, focus);
  // Deep links open before the library arrives; fetch details once it has.
  if (m?.has_nfo && nfo.status === 'idle') loadNfo(openId);
  // No NFO at all: the folder's art inventory is the only art source left.
  else if (m && !m.has_nfo) loadFolderArt(openId);
}

// Fetch the folder's art inventory once per open title. The NFO response stays
// authoritative whenever it carries art, so this only ever fills the gap; a
// failed or empty list leaves the view without a frame, as before.
async function loadFolderArt(id) {
  if (folderArt.status !== 'idle') return;
  folderArt = { status: 'loading', items: [] };
  render(); // shimmer band while the list is in flight
  try {
    const items = await apiGetArtList(id);
    if (openId !== id) return;
    folderArt = { status: items.length ? 'ready' : 'empty', items };
  } catch {
    if (openId !== id) return;
    folderArt = { status: 'empty', items: [] };
  }
  render();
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
  // NFO missing (404) or parsed without art: fall back to the folder's own
  // inventory, which the art endpoint serves without an NFO. The openId check
  // keeps a stale load from pinning the currently open title's shimmer.
  if (openId === id && !nfo.data?.art?.length) loadFolderArt(id);
}

function onData() {
  if (openId === null) return;
  if (state.loaded && !state.loadError && state.media.length && !findMedia(openId)) {
    toast('That title is no longer in your library.', { type: 'error' });
    closeTitle();
    return;
  }
  render();
  // A count change drops the cached list; reload it while the old one stays up.
  if (findMedia(openId) && !state.filesById.has(openId) && !loadingFiles) {
    const id = openId;
    loadingFiles = true;
    loadFiles(id)
      .catch((err) => toast(`Couldn't refresh the file list. ${err?.message || ''}`.trim(), { type: 'error' }))
      .finally(() => { loadingFiles = false; });
  }
}

function onFiles(mediaId) {
  if (openId !== null && mediaId === openId) render();
}

function onBusy() {
  if (openId !== null) applyBusy(hostEl());
}

// Replace the figure in place and rebind what innerHTML can't carry; the
// chevrons, dots and swipe all page through this one path.
function rerenderArt(el) {
  const art = currentArt(nfo.status === 'ready' ? nfo.data : null);
  const figure = el?.querySelector('.tv-art');
  if (!figure) return render();
  const focus = focusSelector(figure);
  figure.outerHTML = artHTML(openId, art, artIndex);
  const fresh = el.querySelector('.tv-art');
  for (const img of fresh.querySelectorAll('.tv-art-img')) {
    img.addEventListener('error', () => img.classList.add('is-broken'), { once: true });
  }
  bindArtSwipe(fresh);
  restoreFocus(fresh, focus);
}

function artStep(step) {
  const art = currentArt(nfo.status === 'ready' ? nfo.data : null);
  if (art.length < 2) return;
  artIndex = (artIndex + step + art.length) % art.length;
  rerenderArt(hostEl());
}

function artGo(index) {
  const art = currentArt(nfo.status === 'ready' ? nfo.data : null);
  if (index < 0 || index >= art.length) return;
  artIndex = index;
  rerenderArt(hostEl());
}

async function backfill(el) {
  const id = Number(el.dataset.id);
  if (backfilling) return;
  backfilling = true;
  setBusy(el, true);
  try {
    await apiBackfillNfo(id);
    toast('Details downloaded');
    await refreshReport(); // has_nfo flips on; render() then loads the details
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
  } catch (err) {
    toast(`Couldn't delete the subtitle. ${err?.message || ''}`.trim(), { type: 'error' });
    setBusy(el, false);
    return;
  }
  toast('Subtitle deleted');
  // The delete is done; a failed refresh reports itself and must not read as one.
  await refreshReport();
  if (openId !== null) await loadFiles(openId, { force: true }).catch(() => {});
  // Both refreshes can fail silently; without this the button stays busy forever.
  setBusy(el, false);
}

export function openTitle(id) {
  const same = openId === id;
  openId = id;
  mode = WIDE.matches ? 'panel' : 'sheet';
  if (!same) {
    lastFiles = null;
    prevSubs = null;
    loadingFiles = false;
    rawOpen = false;
    openSeasons = new Set();
    seasonsSeeded = false;
    artIndex = 0;
    nfo = { status: 'idle', data: null, error: '' };
    folderArt = { status: 'idle', items: [] };
    backfilling = false;
    artTouchOff = null;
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
}

export function closeTitleView() {
  openId = null;
  for (const off of offs) off();
  offs = [];
  lastFiles = null;
  prevSubs = null;
  loadingFiles = false;
  rawOpen = false;
  openSeasons = new Set();
  seasonsSeeded = false;
  nfo = { status: 'idle', data: null, error: '' };
  folderArt = { status: 'idle', items: [] };
  artIndex = 0;
  backfilling = false;
  artTouchOff = null;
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
  'title.art-go': (el) => artGo(Number(el.dataset.index)),
  'title.backfill': (el) => backfill(el),
  'title.nfo-retry': (el) => loadNfo(Number(el.dataset.id)),
});