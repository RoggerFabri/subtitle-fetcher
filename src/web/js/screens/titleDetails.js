// The Details section of the Title view: the art carousel, parsed NFO
// metadata, cast and the raw-XML toggle. Pure — returns HTML from the
// nfoResponse; title.js owns the carousel index and fetch state.
import { esc } from '../utils.js';
import { icon } from '../icons.js';

// One row per present field, in the spec's order. Values are API strings.
function facts(data) {
  const rows = [];
  const add = (label, value) => {
    if (value !== '' && value != null) rows.push([label, String(value)]);
  };
  add('Premiered', data.premiered);
  add('Ended', data.end_date);
  if (Number.isFinite(data.runtime) && data.runtime > 0) add('Runtime', `${data.runtime} min`);
  if (Number.isFinite(data.rating) && data.rating > 0) add('Rating', data.rating.toFixed(1));
  if (data.directors?.length) add('Director', data.directors.join(', '));
  if (data.studios?.length) add('Studio', data.studios.join(', '));
  if (data.collection?.name) add('Collection', data.collection.name);
  return rows;
}

export function artHTML(id, art, index) {
  if (!art.length) return '';
  const i = Math.min(Math.max(index, 0), art.length - 1);
  const item = art[i];
  // The art name goes into the query string encoded; the label is display text.
  const src = `/api/media/${id}/art?name=${encodeURIComponent(item.name)}`;
  const nav = art.length > 1
    ? `<div class="tv-art-bar">
         <button type="button" class="icon-button tv-art-prev" data-action="title.art" data-step="-1" aria-label="Previous image">${icon('chevron')}</button>
         <span class="tv-art-cap num">${i + 1} of ${art.length}</span>
         <button type="button" class="icon-button tv-art-next" data-action="title.art" data-step="1" aria-label="Next image">${icon('chevron')}</button>
       </div>`
    : '';
  // Dots stay in the DOM next to the bar; CSS shows one set per layout.
  const dots = art.length > 1
    ? `<div class="tv-art-dots">${art.map((_, n) =>
        `<button type="button" class="tv-art-dot${n === i ? ' is-active' : ''}" data-action="title.art-go" data-index="${n}" aria-label="Image ${n + 1}"${n === i ? ' aria-current="true"' : ''}></button>`).join('')}</div>`
    : '';
  return `<figure class="tv-art">
    <div class="tv-art-frame"><img class="tv-art-img" src="${src}" alt="${esc(item.label)}" loading="lazy"></div>
    ${nav}${dots}
  </figure>`;
}

function castHTML(actors) {
  if (!actors?.length) return '';
  const items = actors.slice(0, 12).map(a => `<li class="tv-cast-item">
    <span class="tv-cast-name">${esc(a.name)}</span>
    ${a.role ? `<span class="tv-cast-role">${esc(a.role)}</span>` : ''}
  </li>`).join('');
  return `<div class="tv-cast"><h4>Cast</h4><ul class="tv-cast-list">${items}</ul></div>`;
}

function rawHTML(raw, open) {
  if (!raw) return '';
  return `<details class="tv-raw"${open ? ' open' : ''}>
    <summary><span class="tv-chev" aria-hidden="true">${icon('chevron')}</span>Show NFO file</summary>
    <pre class="tv-raw-pre">${esc(raw)}</pre>
  </details>`;
}

export function detailsHTML(id, nfo, artIndex, rawOpen = false) {
  const data = nfo?.data;
  if (!data) return rawHTML(nfo?.raw || '', rawOpen); // unparseable NFO: still offer the raw file
  const rows = facts(data);
  const genres = data.genres?.length ? `<p class="tv-genres">${esc(data.genres.join(', '))}</p>` : '';
  return `${artHTML(id, nfo.art || [], artIndex)}
    ${data.plot ? `<p class="tv-plot">${esc(data.plot)}</p>` : ''}
    ${data.tagline ? `<p class="tv-tagline">${esc(data.tagline)}</p>` : ''}
    ${genres}
    ${rows.length ? `<dl class="tv-facts">${rows.map(([k, v]) => `<div class="tv-fact"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
    ${castHTML(data.actors)}
    ${rawHTML(nfo.raw || '', rawOpen)}`;
}