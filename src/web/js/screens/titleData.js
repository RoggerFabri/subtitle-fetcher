// Groups a title's files into seasons for the Title view. Pure: no DOM, no
// fetch; importable from tests. Seasons sort ascending with 0 as "Specials";
// files without a season ("Other files") go last so movies — every file
// season-less — form the single group the view renders without a header.

function seasonOf(file) {
  return Number.isInteger(file.season) ? file.season : null;
}

// Episodes ascending; files without an episode number go last, by name.
function byEpisode(files) {
  return [...files].sort((a, b) => {
    const ea = Number.isInteger(a.episode) ? a.episode : null;
    const eb = Number.isInteger(b.episode) ? b.episode : null;
    if (ea !== eb) {
      if (ea === null) return 1;
      if (eb === null) return -1;
      return ea - eb;
    }
    return String(a.name).localeCompare(String(b.name));
  });
}

export function groupBySeason(files) {
  const list = Array.isArray(files) ? files : [];
  const bySeason = new Map();
  for (const file of list) {
    const s = seasonOf(file);
    if (!bySeason.has(s)) bySeason.set(s, []);
    bySeason.get(s).push(file);
  }
  const numbers = [...bySeason.keys()].sort((a, b) => {
    if (a === null) return 1;
    if (b === null) return -1;
    return a - b;
  });
  return numbers.map(number => {
    const groupFiles = byEpisode(bySeason.get(number));
    return {
      key: number === null ? 'other' : `s${number}`,
      number,
      label: number === null ? 'Other files' : number === 0 ? 'Specials' : `Season ${number}`,
      files: groupFiles,
      withSubs: groupFiles.filter(f => f.has_subtitle).length,
    };
  });
}

// fileId → has_subtitle, the snapshot the next render compares against.
export function subtitleSnapshot(files) {
  return new Map((files || []).map(f => [f.id, !!f.has_subtitle]));
}

// Files that gained a subtitle since `prev` (a snapshot). No snapshot yet
// (the first render of a title) means nothing is fresh.
export function freshFileIds(prev, files) {
  const fresh = new Set();
  if (!prev) return fresh;
  for (const f of files || []) {
    if (f.has_subtitle && !prev.get(f.id)) fresh.add(f.id);
  }
  return fresh;
}

// The list to draw: the cached one when present, else the last one drawn for
// this title (so a count change doesn't blank the list while it reloads).
export function filesToShow(cached, lastRendered) {
  return cached || lastRendered || null;
}
