// The caption strip: one short bar per file, filled when the file has a
// subtitle. List rows only know counts, so they get an aggregate strip; the
// Title view knows every file and draws them in order.

export function aggregateSegments(total, withSubs, max = 40) {
  if (!total) return [];
  const length = Math.min(total, max);
  let filled = Math.round((withSubs / total) * length);
  if (withSubs > 0) filled = Math.max(filled, 1);
  if (withSubs < total) filled = Math.min(filled, length - 1);
  return Array.from({ length }, (_, i) => i < filled);
}

function label(withSubs, total) {
  return `${withSubs.toLocaleString('en')} of ${total.toLocaleString('en')} with subtitles`;
}

// freshIndex ≥ 0 animates the segment, staggered by its position among fresh ones.
function seg(on, freshIndex = -1) {
  const fresh = freshIndex >= 0;
  const cls = `cs-seg ${on ? 'is-on' : 'is-off'}${fresh ? ' is-fresh' : ''}`;
  return `<i class="${cls}"${fresh ? ` style="--i:${freshIndex}"` : ''}></i>`;
}

export function captionStrip({ total, withSubs }) {
  const segs = aggregateSegments(total, withSubs).map(on => seg(on)).join('');
  return `<span class="caption-strip" role="img" aria-label="${label(withSubs, total)}">${segs}</span>`;
}

export function fileStrip(files, { fresh = new Set() } = {}) {
  const withSubs = files.filter(f => f.has_subtitle).length;
  let freshIndex = 0;
  const segs = files.map(f => {
    if (!f.has_subtitle || !fresh.has(f.id)) return seg(f.has_subtitle);
    return seg(true, freshIndex++);
  }).join('');
  return `<span class="caption-strip caption-strip--files" role="img" aria-label="${label(withSubs, files.length)}">${segs}</span>`;
}
