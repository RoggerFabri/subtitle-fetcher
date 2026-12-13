// The server owns the backoff. Its next_due is RFC3339 UTC; group by the
// same calendar day we display, independent of the browser's time zone.
import { fmt } from '../utils.js';

export function retrySummary(items) {
  let stopped = 0, queued = 0, day = null, mixed = false;
  for (const file of items) {
    if (file.terminal) stopped++;
    else if (file.due) queued++;
    else {
      const date = file.next_due.slice(0, 10);
      day ??= date;
      if (day !== date) mixed = true;
    }
  }
  const scheduled = items.length - stopped - queued;
  const label = stopped ? `${fmt(stopped)} stopped`
    : queued ? `${fmt(queued)} queued` : scheduled ? `${fmt(scheduled)} scheduled` : 'None scheduled';
  return { stopped, queued, scheduled, day: mixed ? null : day, label };
}

export function groupByMedia(items) {
  const byId = new Map();
  for (const file of items) {
    const { media_id, media_name, media_type } = file;
    let group = byId.get(media_id);
    if (!group) {
      group = { media_id, media_name, media_type, files: [] };
      byId.set(media_id, group);
    }
    group.files.push(file);
  }
  return [...byId.values()].sort((a, b) => b.files.length - a.files.length || a.media_name.localeCompare(b.media_name));
}
