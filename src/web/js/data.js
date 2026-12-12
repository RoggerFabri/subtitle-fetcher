import { state } from './state.js';
import { emit } from './events.js';
import { apiGetSettings, apiGetReport, apiGetMediaFiles } from './api.js';
import { toast } from './utils.js';

export function mediaStatus(m) {
  if (!m.total_count) return 'missing';
  if (m.subtitles_count >= m.total_count) return 'complete';
  return m.subtitles_count > 0 ? 'partial' : 'missing';
}

export function summarize(media) {
  const s = { titles: 0, movies: 0, series: 0, files: 0, withSubs: 0, missingFiles: 0, coverage: 0 };
  for (const m of media) {
    if (!m.total_count) continue;
    s.titles++;
    if (m.type === 'series') s.series++; else s.movies++;
    s.files += m.total_count;
    s.withSubs += m.subtitles_count || 0;
  }
  s.missingFiles = s.files - s.withSubs;
  s.coverage = s.files ? Math.round((s.withSubs / s.files) * 100) : 0;
  return s;
}

export function findMedia(id) {
  return state.media.find(m => m.id === id);
}

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

function setMedia(list) {
  const prev = new Map(state.media.map(m => [m.id, m]));
  state.media = (Array.isArray(list) ? list : []).map(m => ({ ...m, status: mediaStatus(m) }));
  // Cached file lists go stale when a title's counts change.
  for (const m of state.media) {
    const old = prev.get(m.id);
    if (old && (old.total_count !== m.total_count || old.subtitles_count !== m.subtitles_count)) {
      state.filesById.delete(m.id);
    }
  }
}

export async function loadAll() {
  try {
    const [settings, health, report] = await Promise.all([
      apiGetSettings(),
      getJSON('/api/health'),
      apiGetReport(),
    ]);
    state.settings = settings;
    state.health = health;
    setMedia(report);
    state.loadError = null;
  } catch (err) {
    state.loadError = err?.message || 'Unknown error';
  }
  state.loaded = true;
  emit('data');
}

// Later refreshes keep the data on screen and report a failure as a toast;
// only the first load (loadAll) swaps the screen for an error.
export async function refreshReport() {
  try {
    setMedia(await apiGetReport());
  } catch (err) {
    toast(`Couldn't refresh the library. ${err?.message || ''}`.trim(), { type: 'error' });
    return;
  }
  emit('data');
}

export async function loadFiles(mediaId, { force = false } = {}) {
  if (!force && state.filesById.has(mediaId)) return state.filesById.get(mediaId);
  const files = await apiGetMediaFiles(mediaId);
  state.filesById.set(mediaId, files);
  emit('files', mediaId);
  return files;
}
