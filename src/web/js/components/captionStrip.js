import { fmt } from '../utils.js';

function label(withSubs, total) {
  return `${fmt(withSubs)} of ${fmt(total)} with subtitles`;
}

// Lists and narrow title views use one track. No track for binary states.
export function captionStrip(m) {
  const total = m.total_count;
  const count = m.subtitles_count || 0;
  if (m.type !== 'series' || !total || count >= total) return '';
  return `<span class="caption-strip" role="img" aria-label="${label(count, total)}" style="--coverage:${100 * count / total}%"></span>`;
}

// Each button has equal tap space; its fill represents just that season.
export function seasonStrip(groups, fresh) {
  return groups.map(g => {
    const text = `${g.label}: ${label(g.withSubs, g.files.length)}`;
    const gained = fresh.size && g.files.some(f => fresh.has(f.id));
    return `<button type="button" class="season-jump${gained ? ' is-fresh' : ''}" data-action="title.season" data-season="${g.key}" title="${text}" aria-label="${text}" style="--coverage:${100 * g.withSubs / g.files.length}%"></button>`;
  }).join('');
}
