// Pure list logic for the Retry screen (no DOM, so node --test can drive it).
// The server already computed next_due/due/terminal (src/server_retry.go);
// this only orders and groups what it returned.

export function sortRetryItems(items) {
  return [...items].sort((a, b) => {
    if (a.next_due == null || b.next_due == null) {
      return a.next_due == null ? (b.next_due == null ? 0 : 1) : -1;
    }
    return a.next_due < b.next_due ? -1 : a.next_due > b.next_due ? 1 : 0;
  });
}

export function groupByMedia(items) {
  const groups = [];
  const byId = new Map();
  for (const it of items) {
    let g = byId.get(it.media_id);
    if (!g) {
      g = { media_id: it.media_id, media_name: it.media_name, files: [] };
      byId.set(it.media_id, g);
      groups.push(g);
    }
    g.files.push(it);
  }
  return groups;
}

export function outcomeLabel(outcome) {
  if (outcome === 'none') return 'nothing found';
  if (outcome === 'error') return 'provider error';
  return outcome;
}
