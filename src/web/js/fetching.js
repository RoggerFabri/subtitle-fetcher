import { state } from './state.js';
import { emit } from './events.js';
import { apiFetchMedia, apiFetchSeason, apiFetchFile } from './api.js';
import { refreshReport, loadFiles, findMedia } from './data.js';
import { registerActions } from './actions.js';
import { toast, setBusy, plural } from './utils.js';

export const busyKey = {
  title: (id) => `title:${id}`,
  season: (id, season) => `season:${id}:${season}`,
  file: (id) => `file:${id}`,
};

export function isBusy(key) {
  return state.busy.has(key);
}

// A title fetch covers its seasons and files, so those buttons lock too.
export function blockedBy(key, mediaId) {
  return state.busy.has(key) || state.busy.has(busyKey.title(mediaId));
}

function keyFor(el) {
  const id = Number(el.dataset.id);
  switch (el.dataset.action) {
    case 'fetch-title': return { key: busyKey.title(id), mediaId: id };
    case 'fetch-season': return { key: busyKey.season(id, el.dataset.season), mediaId: id };
    case 'fetch-file': return { key: busyKey.file(el.dataset.file), mediaId: id };
    default: return null;
  }
}

// Re-renders replace buttons; this puts the busy state back on the new ones.
export function applyBusy(root) {
  if (!root) return;
  for (const el of root.querySelectorAll('[data-action^="fetch-"]')) {
    const k = keyFor(el);
    if (k) setBusy(el, blockedBy(k.key, k.mediaId));
  }
}

function resultToast(name, { downloaded = 0, failed = 0 }) {
  const who = `"${name}"`;
  if (downloaded > 0 && failed > 0) {
    toast(`${who}: ${plural(downloaded, 'subtitle', 'subtitles')} downloaded, ${failed} not found`);
  } else if (downloaded > 0) {
    toast(`${who}: ${plural(downloaded, 'subtitle', 'subtitles')} downloaded`);
  } else {
    toast(`${who}: No subtitles found. Try Choose… to search by hand, or check the IMDb id.`, { type: 'error' });
  }
}

async function run(key, mediaId, call, { quiet = false } = {}) {
  // Same fetch already running (e.g. the queue and a click): don't start it twice.
  if (blockedBy(key, mediaId)) return { downloaded: 0, failed: 0, skipped: true };
  const name = findMedia(mediaId)?.name || 'This title';
  state.busy.add(key);
  emit('busy', key);
  let result = { downloaded: 0, failed: 0 };
  try {
    result = await call();
    if (result.error) {
      // The server answered but refused, e.g. no provider configured.
      if (!quiet) toast(`"${name}": Couldn't fetch. ${result.error}`, { type: 'error' });
    } else {
      if (!quiet) resultToast(name, result);
      if (result.downloaded > 0) state.justFilled.add(mediaId);
    }
  } catch (err) {
    result = { downloaded: 0, failed: 0, error: err.message };
    if (!quiet) toast(`"${name}": Fetch failed. Check that the server is running.`, { type: 'error' });
  }
  // Stay busy until the refreshed counts are on screen, so the button can't
  // be pressed again against stale data.
  try {
    const hadFiles = state.filesById.has(mediaId);
    await refreshReport();
    if (hadFiles) await loadFiles(mediaId, { force: true }).catch(() => {});
  } finally {
    state.busy.delete(key);
    emit('busy', key);
  }
  return result;
}

export function fetchTitle(id, opts) {
  return run(busyKey.title(id), id, () => apiFetchMedia(id, opts?.batch), opts);
}

export function fetchSeason(id, season) {
  return run(busyKey.season(id, season), id, () => apiFetchSeason(id, season));
}

export function fetchFile(fileId, mediaId) {
  return run(busyKey.file(fileId), mediaId, () => apiFetchFile(fileId));
}

registerActions({
  'fetch-title': (el) => fetchTitle(Number(el.dataset.id)),
  'fetch-season': (el) => fetchSeason(Number(el.dataset.id), Number(el.dataset.season)),
  'fetch-file': (el) => fetchFile(Number(el.dataset.file), Number(el.dataset.id)),
});
