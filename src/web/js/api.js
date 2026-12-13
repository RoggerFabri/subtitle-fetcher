export async function apiGetSettings() {
  const res = await fetch('/api/settings');
  if (!res.ok) throw new Error("Failed to load settings");
  return res.json();
}

export async function apiGetReport() {
  const res = await fetch('/api/report');
  if (!res.ok) throw new Error("Failed to load report");
  return res.json();
}

export async function apiGetRetryQueue() {
  const res = await fetch('/api/retry-queue');
  if (!res.ok) throw new Error('Failed to load retry queue');
  return res.json();
}

export async function apiRearmFile(id) {
  const res = await fetch(`/api/files/${id}/rearm`, { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Failed to re-arm file');
  }
  return res.json();
}

export async function apiMarkSeen() {
  const res = await fetch('/api/seen', { method: 'POST' });
  if (!res.ok) throw new Error("Failed to mark library seen");
  return res.json();
}

export async function apiGetMediaFiles(id) {
  const res = await fetch(`/api/media/${id}/files`);
  if (!res.ok) throw new Error("Failed to load files");
  return res.json();
}

export async function apiGetNfo(id) {
  const res = await fetch(`/api/media/${id}/nfo`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Failed to load NFO");
  }
  return res.json();
}

// The folder's art inventory, served without an NFO: [{ name, label }].
export async function apiGetArtList(id) {
  const res = await fetch(`/api/media/${id}/art?list=1`);
  if (!res.ok) throw new Error("Failed to load art list");
  return (await res.json()).items || [];
}

export async function apiPostScan() {
  const res = await fetch('/api/scan', { method: 'POST' });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || "Scan failed to start");
  }
  return res;
}

export async function apiGetScanStatus() {
  const res = await fetch('/api/scan/status');
  if (!res.ok) throw new Error("Failed to get scan status");
  return res.json();
}

export async function apiActivity(run, signal) {
  const res = await fetch(run ? `/api/activity/${encodeURIComponent(run)}` : '/api/activity', { signal });
  if (!res.ok) throw new Error('Could not load activity.');
  return res.json();
}

export async function apiFetchMedia(id, batch) {
  const headers = batch ? { 'X-Fetch-Batch': batch } : undefined;
  const res = await fetch(`/api/fetch/media/${id}`, { method: 'POST', headers });
  if (!res.ok) throw new Error("Failed to fetch media");
  return res.json();
}

export async function apiFetchSeason(id, season) {
  const res = await fetch(`/api/fetch/season/${id}/${season}`, { method: 'POST' });
  if (!res.ok) throw new Error("Failed to fetch season");
  return res.json();
}

export async function apiFetchFile(id) {
  const res = await fetch(`/api/fetch/file/${id}`, { method: 'POST' });
  if (!res.ok) throw new Error("Failed to fetch file");
  return res.json();
}

export async function apiBackfillNfo(id) {
  const res = await fetch(`/api/nfo/media/${id}`, { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "NFO backfill failed");
  }
  return res.json();
}

export async function apiBackfillAllNfo() {
  const res = await fetch('/api/nfo/backfill', { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "NFO backfill failed");
  }
  return res.json();
}

export async function apiDeleteSubtitle(id) {
  const res = await fetch(`/api/subtitle/${id}`, { method: 'DELETE' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Delete failed");
  return data;
}

export async function apiSearchFile(fileId, query = "") {
  let url = `/api/search/file/${fileId}`;
  if (query) {
    url += `?q=${encodeURIComponent(query)}`;
  }
  const res = await fetch(url, { method: 'POST' });
  if (!res.ok) throw new Error("Search failed");
  return res.json();
}

export async function apiDownloadFile(fileId, token) {
  const res = await fetch(`/api/download/file/${fileId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token })
  });
  return res.json();
}

export async function apiAutoIMDB() {
  const res = await fetch('/api/imdb/auto', { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Auto IMDB failed');
  }
  return res.json();
}

export async function apiAutoIMDBStatus() {
  const res = await fetch('/api/imdb/auto/status');
  if (!res.ok) throw new Error('Failed to get status');
  return res.json();
}

export async function apiImdbSearch(val) {
  const res = await fetch(`/api/imdb/search?q=${encodeURIComponent(val)}`);
  if (!res.ok) throw new Error("Search failed");
  return res.json();
}

export async function apiSetImdbId(mediaId, imdbId) {
  const res = await fetch(`/api/media/${mediaId}/imdb`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ imdb_id: imdbId })
  });
  return res.json();
}

export async function apiSaveSettings(payload) {
  const res = await fetch('/api/settings', { 
    method: 'POST', 
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload) 
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'The server refused the settings.');
  }
}

export async function apiExport() {
  const res = await fetch('/api/export');
  if (!res.ok) throw new Error("Export failed");
  return res.blob();
}

export async function apiImport(json) {
  const res = await fetch('/api/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: json
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Import failed");
  return data;
}

export async function apiSubtitlePreview(fileId) {
  const res = await fetch(`/api/subtitle/${fileId}/preview`);
  if (!res.ok) throw new Error('Failed to load subtitle');
  return res.text();
}

export async function apiTestProvider(name) {
  const res = await fetch(`/api/health/provider-test?provider=${name}`, { method: 'POST' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    return { error: data.error || 'Connection failed' };
  }
  return res.json();
}
