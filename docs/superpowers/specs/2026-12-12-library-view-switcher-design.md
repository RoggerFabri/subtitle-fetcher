# Library view switcher — design

Date: 2026-12-12
Status: approved by Rogger (local art only, one switcher shared by both screens, Library becomes the first view)

## What changes

Library and Missing grow a four-way view switcher a la HolyArrs
(`/library?kind=movie`): **Rows**, **Banners**, **Posters**, **Overview**.
The app opens on Library instead of Missing; nav order becomes
Library, Missing, Settings.

- **Rows** — today's list renderer, unchanged, becomes the default view.
- **Banners** — backdrop/fanart art (≈5.4:1) as wide cards in a responsive
  grid, name + type + status under or over the image.
- **Posters** — portrait 2:3 poster grid, name + year-ish trailing text under
  each card, auto-fill columns ~150-190px.
- **Overview** — wide row per title: poster thumb left, name, type, coverage
  status (Library) or missing count + Fetch (Missing), added date right.
  HolyArrs' overview also shows plot/quality/size; this app has none of
  those fields, so the row shows what exists and no fake column is invented.

## Art source: local folder art only

`discoverArt()` (src/nfo.go) already finds `poster.*`, `fanart.*`,
`backdrop.*` etc. in a media folder, ranked by `artLabelAndRank`.
`GET /api/media/{id}/art?name=<file>` serves them safely today, but the
*list* of art is only reachable through `GET /api/media/{id}/nfo`, which
404s when the folder has no NFO — and scene folders usually don't.
So the backend gains a listing mode that needs no NFO:
`GET /api/media/{id}/art?list=1` returns `[]artItem` for the media folder
(404 only when the media id doesn't exist).

No TMDB, no external keys, no proxying (Rogger's call, 2026-12-12).

Titles with no usable art get a **fallback tile**: the title's initials on a
gradient whose hue is derived from a hash of the name, so a title keeps the
same colour everywhere and a library of art-less titles still looks composed.
Banners fall back to the poster art when there is no backdrop; posters and
overview fall back to the tile.

## Switcher state

One choice, shared by Library and Missing (Rogger's call): settings key
`library.view` ∈ `rows|banners|posters|overview`, default `rows`, persisted
through the existing settings API (same path the appearance theme uses).
The switcher is a small segmented control in each screen's toolbar
(icon + label under 700px stays labelled; the control wraps to its own line
rather than overflowing).

## Scroll / loading effect

Each image card is observed with one shared `IntersectionObserver`; on first
intersection the `<img loading="lazy">` src is set and the card plays a short
fade + 8px rise (`prefers-reduced-motion: reduce` skips the transform).
Art lists are fetched per card at intersection time and cached in a module
Map keyed by media id, so scrolling back never refetches. This keeps a
1,084-title library from issuing thousands of requests up front.

## Missing screen parity

Missing renders the same four views over its title list. Rows keeps the
per-title Fetch button; Banners, Posters and Overview put a small Fetch
button in the card's corner (always visible on touch, hover-revealed with
keyboard focus on pointer devices) so the screen's primary action survives
the view change. Cards are links to the title view in every view.

## Out of scope

TMDB/external metadata, per-screen view memory, view switcher on the
Settings or Title screens, virtualised scrolling (the observer + lazy src is
enough at this library size).