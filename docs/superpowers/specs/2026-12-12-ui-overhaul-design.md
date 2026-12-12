# UI/UX overhaul — design

Date: 2026-12-12. Status: draft, awaiting approval.

## Intent

subtitle-fetcher is going public as a self-hosted project: strangers will clone it, run the
Docker image against their own media folder and judge it in the first two minutes in the web
UI. Today's UI grew feature by feature: five header buttons, ~20 filter pills in five groups,
up to six badges and buttons per row, inline styles, no phone layout. The overhaul makes the
UI streamlined, mobile friendly and obvious to a first-time user, built around the job people
open it for: **see what has no subtitles and fix it.**

## Audience and primary job

- Self-hosters with a Jellyfin/Plex/Kodi library on a NAS or home server, often checking from
  a phone on the couch, sometimes from a desktop.
- Primary job: find the files missing subtitles and get them, in bulk or one by one.
- Secondary jobs: browse coverage per title, fix a wrong match (IMDb id, pick a specific
  subtitle), preview or delete a subtitle, configure providers, rescan.

## Goals

1. A **Missing** screen as home: everything lacking subtitles, a one-tap "Fetch all missing",
   per-title fetch.
2. A **Library** screen for browsing every title, with one search field and one filter sheet
   replacing the five pill groups.
3. A **Title** view (full-screen sheet on phones, side panel on desktop) holding everything
   per-title: seasons, episodes, subtitle files, preview, delete, choose, IMDb id, NFO
   metadata and art.
4. **Settings** reorganised into Providers, Library (scan, auto-scan, workers, TMDB key,
   bulk IMDb/NFO tools) and Backup (export/import), plus a **first-run path** for a fresh
   install with no provider and/or no scan.
5. Mobile first: works from 360 px wide, touch targets ≥ 44 px, bottom navigation on phones,
   safe-area insets respected.
6. Quality floor for a public project: keyboard reachable, visible focus, `prefers-reduced-motion`
   respected, WCAG AA contrast, every interpolated string HTML-escaped (media names come from
   the filesystem).

## Non-goals

- Backend or API changes. Every route in `src/server_routes.go` is used as-is. If a screen
  needs data the API lacks, the UI does without it.
- Authentication, multi-user, credential storage changes (README already warns; project is
  self-hosted on a trusted network).
- i18n, PWA/offline, README screenshots.
- New product features beyond reshuffling existing ones, with one exception: "Fetch all
  missing" (on the TODO list), done client-side by queueing the existing per-title endpoint.

## Anti-goals (fails even if it works)

- Looks like every other dark *arr dashboard (stat-card row, pill soup, badge soup).
- Anything that regresses the primary job: more taps than today to fetch a title's subtitles.
- A build step, Node toolchain or framework added to a Go repo.

## Constraints

- Plain HTML/CSS/ES modules in `src/web/`, embedded with `//go:embed web` (`src/ui.go`). No
  bundler, no npm, no CDN: fonts and icons ship in the repo (self-hosted users may be offline,
  and third-party requests leak their library browsing).
- Hot reload (`/api/hot-reload` SSE block in `main.js`) must keep working unchanged.
- Fetch endpoints are synchronous and can take minutes for a series; the UI must stay usable
  while several run.
- Library size: the author's instance has ~1,120 titles / 6,700 files. Rendering must stay
  fast at that size (no per-row network requests on list screens).
- Poster art is sparse: on the author's library only 46 of 932 movie folders contain
  `poster.jpg`, and art is only discoverable through `GET /api/media/{id}/nfo` (which 404s
  without an NFO). **Lists are therefore text-first; art appears only in the Title view.**

## Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | Re-skin the current single list | Cheapest; keeps the clutter's cause (everything on screen at once) and the filter-then-click flow | Rejected |
| B | Restructure around the primary job (Missing / Library / Title / Settings), same no-build stack | Rewrite of `src/web/`, `api.js` mostly kept | **Chosen by Rogger** |
| C | B on Preact/Lit with a bundler | Nicer components; adds Node + build step to a Go repo for ~2k lines of UI | Rejected |

## Information architecture

```
Missing (home)      Library             Settings
  │                   │                   ├─ Providers
  ├─ title rows ──────┴── Title view ◄────┤   (order, enable, keys, test)
  │   (missing only)       ├─ seasons     ├─ Library
  └─ Fetch all missing     ├─ episodes    │   (scan, auto-scan, workers, TMDB,
                           ├─ subtitle    │    find IMDb ids, download NFOs)
                           ├─ IMDb id     └─ Backup (export / import)
                           └─ details (NFO + art)
```

Hash routes so the phone back button works and views are linkable:
`#/missing` (default), `#/library`, `#/title/{id}`, `#/settings`, `#/settings/{section}`.
The Title view opens over the screen it came from; back closes it.

Mapping of today's features (nothing is dropped):

| Today | New home |
|---|---|
| Stats row (files, movies, series, coverage, missing) | One-line summary under the Library heading; the missing count is the Missing hero |
| `N new` badge, Mark all seen, Recently Added strip | Library: "New since your last visit" filter + "Mark all as seen"; Recently added = Library sort "Recently added" |
| Auto IMDB, + NFOs header buttons | Settings → Library → Tools |
| Scan button | Library header + Settings → Library; running scan shown in the global status area |
| Type / Status / IMDB / NFO / Sort pills | Library filter sheet: Type, Subtitles (all / complete / partial / none), Details (has IMDb id, has NFO, each tri-state), Sort (name, recently added, lowest coverage, new first) |
| Row: badge, NEW, air status, n/m, dot, IMDb chip, NFO, Fetch, Choose | Row: title + year, caption strip, one action. Everything else in the Title view |
| Picker, IMDb, NFO, preview modals | Native `<dialog>`s, full-screen on phones; picker rows become two-line cards on phones |

## Screens

### Shell

Desktop (≥ 900 px): top bar with app name left, nav (Missing, Library, Settings) and a status
area right (scan progress, fetch queue progress). Phone: slim top bar (screen title + status
area), bottom tab bar with the three destinations, `env(safe-area-inset-bottom)` padding.

```
desktop                                         phone
┌──────────────────────────────────────────┐    ┌───────────────────┐
│ subtitle-fetcher  Missing Library Settings│   │ Missing     ◔ 4/120│
│                                ◔ scanning │   ├───────────────────┤
├──────────────────────────────────────────┤    │                   │
│                                          │    │  (screen)         │
│  (screen, max 1100 px, left aligned)     │    │                   │
│                                          │    ├───────────────────┤
└──────────────────────────────────────────┘    │ Missing Library ⚙ │
                                                └───────────────────┘
```

### Missing (home)

Hero: the count, written as a film subtitle (see Visual design). Copy:
- some missing: "619 files are waiting for subtitles." + button **Fetch all missing**
- none missing: "Every file has subtitles." (no button)
- first run: see First-run below.

Below: titles with at least one missing file, sorted new-first then by name, each row:
title + year, "12 of 40 episodes missing" / "No subtitle", caption strip, action
(**Fetch** for both types; a secondary **Choose…** for movies opens the picker). Tapping the
row opens the Title view filtered to missing episodes. A small type toggle (All / Movies /
Series) sits above the list; no other filters here.

"Fetch all missing" runs a client-side queue over the listed titles calling
`POST /api/fetch/media/{id}`, two at a time (server-side `workers` still bounds downloads).
Progress lives in the status area ("Fetching 4 of 120 titles", Stop). Stop lets in-flight
requests finish and drops the rest. The queue lives in the tab: closing the tab stops it,
and the confirmation copy says so. Rows update as each title completes.

Quota (designer's call): before starting, if OpenSubtitles is enabled, the confirmation reads
its `downloads_remaining` from `POST /api/health/provider-test?provider=opensubtitles` and
states it ("OpenSubtitles allows 18 more downloads today. Other providers have no daily
limit."). The API gives no distinct quota error, so the queue auto-stops after 5 titles in a
row return `downloaded: 0`, with the message "Stopped after 5 titles in a row found nothing.
A provider may be out of downloads for today." The user can resume.

### Library

Heading row: "Library", summary line ("1,122 titles · 6,667 files · 91% with subtitles"),
**Scan library** button. Search field (keeps `/` shortcut) + **Filters** button showing the
active-filter count; active filters also show as removable chips under the search field.
Filters and search persist in `localStorage` (new key; old `sf-filters` ignored).

List rows as on Missing but for every title, with a compact NEW / "+3 new episodes" marker.
Rendering: build rows from `state.mediaData` in one `innerHTML` pass per change, debounce
search at 120 ms. At 1,100 titles this is fast enough; no virtualization.

### Title view

Header: title, year, type, air status (series), coverage sentence, caption strip,
primary action **Fetch missing** (hidden when complete).
Sections:
1. **Episodes / File**: seasons as collapsible groups (missing-first ordering is not used;
   keep season order) with per-season "Fetch season"; each file row shows episode code,
   file name (truncated middle), state; missing → **Fetch** and **Choose…**; present →
   subtitle filename, **Preview**, **Delete** (two-step confirm kept).
2. **Matching**: IMDb id with link, **Change…** (IMDb picker). If none: "No IMDb id yet —
   providers match by file name only." + **Set IMDb id**.
3. **Details**: when `has_nfo`, NFO metadata (plot, genres, rating, runtime…) and the art
   carousel from `GET /api/media/{id}/nfo`, raw XML behind "Show NFO file". When not:
   "No details yet." + **Download details from TMDB** (only if a TMDB key is set, else a
   link to Settings → Library).

Desktop: right-hand panel (~560 px) over the list, list stays scrollable. Phone: full-screen
sheet sliding up, close button + back gesture.

### Subtitle picker

Opens from Choose… for one file. Search field prefilled empty (current behaviour), results
as rows: release name (primary), provider · language · format · downloads (secondary).
Desktop keeps a table-like alignment; phone stacks into two lines. Keyboard: arrows + Enter
(kept). Tapping a result downloads it, shows progress inside the row, closes on success and
updates the Title view.

### Settings

Sections as a left list on desktop, stacked on phone:
- **Providers**: one card per provider in priority order; enable switch, reorder (up/down
  buttons, no drag-and-drop), fields, **Test connection** with inline result, link to where
  to get a key for each provider. Save is explicit per page with an unsaved-changes bar.
- **Library**: Scan library now, auto-scan interval, parallel downloads (workers), TMDB key,
  Tools: **Find missing IMDb ids** (`/api/imdb/auto`, progress polled from
  `/api/imdb/auto/status`), **Download missing details from TMDB** (`/api/nfo/backfill`,
  which has no status endpoint: busy state until it returns, then the
  created/skipped/failed result).
- **Backup**: Export settings, Import settings, with the existing warning that the export
  file contains provider credentials in plain text.

### First-run

Derived from data, no new API: `GET /api/health` → no provider `configured && enabled`;
`/api/report` empty → no scan yet. Missing screen shows a two-step checklist instead of the
hero list:

```
Set up subtitle-fetcher
 ① Add a subtitle provider        [Add provider]   (✓ when configured)
 ② Scan your library              [Scan now]       (✓ when report non-empty)
```

Step 2 is enabled once step 1 is done (scan works without providers, but fetching would
fail, so the order is advisory only: both buttons work).

### Feedback

- Toasts for results, `role="status"` live region, bottom on phone (above tab bar), top-right
  on desktop; errors stay until dismissed, successes 4 s.
- Errors say what failed and what to do, within what the API returns. Fetch endpoints return
  only `{downloaded, failed}` (reasons are in server logs), so fetch results read
  "2 subtitles downloaded, 1 not found." and, when everything fails, "No subtitles found.
  Try Choose… to search by hand, or check the IMDb id." Endpoints that return `error`
  (provider test, import, NFO, scan start) show that text verbatim after a plain lead-in.
- Busy buttons keep their label and gain a spinner; no "…" label swaps.

## Visual design

Subject vernacular: film subtitles. The canonical image is yellow or white text with a dark
outline, centred near the bottom of a dark frame, a line or two at a time. Subtitles are
also an accessibility feature, which drives the typeface choice.

### Color

| Token | Hex | Role |
|---|---|---|
| `--auditorium` | `#231A28` | page background: the dark of a cinema, aubergine not black |
| `--seat` | `#30253A` | raised surfaces: rows, sheets, inputs |
| `--aisle` | `#4A3D53` | borders, dividers, empty caption bars |
| `--projector` | `#F1ECE4` | primary text and primary buttons (projected light) |
| `--dim` | `#A99FAE` | secondary text (AA on both backgrounds) |
| `--caption` | `#F2CF3B` | subtitle yellow: "has subtitle", focus ring, the hero caption |
| `--cue-miss` | `#FF8C7A` | errors and destructive actions only |

Missing state is shown as an empty (outlined) caption bar, not red: absence, not alarm. Red is
reserved for failures and Delete.

### Type

One family: **Atkinson Hyperlegible Next** (Braille Institute, OFL), variable weight, self-
hosted woff2 in `src/web/fonts/`. Designed for legibility at small sizes, on-theme for an
accessibility tool, uncommon in dashboards. Tabular figures (`font-variant-numeric:
tabular-nums`) for counts and episode codes; no monospace face.

Scale (base 16 px, ratio ~1.25, sentence case everywhere, no all-caps labels):
14 secondary · 16 body · 20 section · 25 screen title · 31–48 hero caption (clamp).
Body line-height 1.5, max line length ~70ch.

### Layout and principles

- Left-aligned content column, max 1100 px; the hero caption is the only centred element.
- Rows are separated by space and a hairline, not boxed into cards; one radius (8 px) for
  interactive surfaces, sheets 16 px top corners on phone.
- **The memorable thing: subtitle typography and the caption strip.** The Missing hero is set
  like a subtitle: `--caption` yellow, weight 600, black outline via `text-shadow`/`paint-order`,
  centred in a letterboxed band. The caption strip is a row of short horizontal bars, one per
  file, filled `--caption` when a subtitle exists, outlined `--aisle` when missing; it
  replaces the n/m count, coverage dot and coverage bar. Everything else is quiet.
  Data: list rows only have `total_count`/`subtitles_count` from `/api/report`, so list strips
  are aggregate: min(total, 40) segments, filled proportionally (filled first), with the exact
  count as accessible text ("28 of 40 with subtitles"). The Title view has per-file data
  (`/api/media/{id}/files`) and draws one bar per file in true order, per season.
- Motion: one moment. When a fetch completes, newly filled bars fade from outline to yellow
  (200 ms, staggered 15 ms) — it answers the user's action. Sheets slide in (180 ms). All
  motion off under `prefers-reduced-motion`.
- Icons: a small inline SVG set (≈10 icons: search, filter, close, back, chevron, refresh,
  download, trash, eye, external link, check) in one `icons.js`, 1.5 px stroke.
- Focus: 2 px `--caption` outline, 2 px offset, on every interactive element.

### Review against generic defaults

- Dark UI + one bright accent is a common default. Kept on purpose for a media tool, but moved
  away from neutral near-black to a saturated aubergine and made the yellow *semantic* (it
  means "subtitle present"), not decoration; primary buttons are warm white, not yellow.
- Dropped the stat-card row (generic dashboard) for a sentence-shaped hero.
- Dropped uppercase type badges and tracked-out labels; type shows as a plain word in the
  secondary line.
- No monospace "data label" face despite the timecode theme; tabular figures do the job.

## Themes (added 2026-12-12 at Rogger's request)

Rogger asked for several themes the user can choose from, light and dark, with variants of
each. Choices made by the designer:

| Theme | Kind | auditorium | seat | aisle | projector | dim | caption | cue-miss |
|---|---|---|---|---|---|---|---|---|
| Cinema (default) | dark | `#231A28` | `#30253A` | `#4A3D53` | `#F1ECE4` | `#A99FAE` | `#F2CF3B` | `#FF8C7A` |
| Ink | dark | `#121A26` | `#1B2636` | `#2E3D52` | `#EEF1F5` | `#9AA7B8` | `#F2CF3B` | `#FF8C7A` |
| Black (for OLED phones) | dark | `#000000` | `#141414` | `#333333` | `#F5F5F5` | `#A3A3A3` | `#F2CF3B` | `#FF8C7A` |
| Daylight | light | `#F2F0F5` | `#FFFFFF` | `#D3CCDA` | `#231A28` | `#5E5566` | `#8A6100` | `#B3261E` |
| High contrast | light | `#FFFFFF` | `#F0F0F0` | `#767676` | `#000000` | `#3A3A3A` | `#6B4700` | `#A30000` |

Plus **Match my device**: Cinema or Daylight, following `prefers-color-scheme`. It is the
default for a browser that has never chosen a theme.

Every pair used for text passes WCAG AA (checked: text ≥ 12.3:1, dim ≥ 5.7:1, caption on
light ≥ 4.9:1, cue-miss ≥ 6.4:1). Light themes use a dark amber for "has subtitle"
because yellow on white fails contrast. The Missing hero keeps real-subtitle styling in every
theme: yellow text with a black outline on a dark letterbox band, using two theme-independent
tokens `--subtitle` (`#F2CF3B`) and `--letterbox` (`#120D14`).

The choice is per browser (`localStorage`), applied before first paint so the page never
flashes the wrong theme, and it lives in a new Settings section **Appearance**. Each option is
a radio card with a small preview of that theme (background, a title line, a caption strip).
Picking one applies immediately; there is nothing to save. `<meta name="theme-color">`
follows the theme.

## Code structure

```
src/web/
  index.html            shell: top bar, <main>, bottom nav, toast region, <dialog>s
  fonts/                Atkinson Hyperlegible Next woff2 + OFL.txt
  css/tokens.css        colors, type scale, spacing, radii, motion
  css/base.css          reset, typography, buttons, inputs, focus, shell, nav, toasts, sheet/dialog
  css/missing.css  css/library.css  css/title.css  css/settings.css  css/picker.css
  js/main.js            boot, router, hot reload (moved as-is), global keys
  js/router.js          hash routing
  js/api.js             unchanged (plus nothing)
  js/state.js           shared state
  js/utils.js           esc(), toast(), formatters, busy-button helper
  js/icons.js           inline SVG strings
  js/components/        captionStrip.js, sheet.js (dialog open/close/back), titleRow.js
  js/screens/           missing.js, library.js, title.js, settings.js
  js/dialogs/           picker.js, imdb.js, preview.js
  js/queue.js           fetch-all queue
```

Conventions: event delegation with `data-action` attributes instead of inline `onclick`
strings and `window.app`; all text through `esc()`; one CSS file per screen, selectors
scoped under the screen root class to avoid cross-file specificity fights; tokens only from
`tokens.css` (no raw hex outside it). Old `style.css` and `components/*.js` are deleted.

## Verification

- `make build`, `make vet`, `make test` (Go side unchanged, must stay green).
- Driven in the browser against the author's live instance data (read-only where possible)
  at 1440 px and 390 px widths: every screen, first-run states (simulated by a local run with
  an empty `DB_PATH`), picker, delete confirm, fetch-all start/stop, keyboard-only pass,
  reduced-motion pass. Screenshots of each screen at both widths attached to the PR.

## Decided by Rogger

- Public means other people self-host it; no login; scope is UI/UX only (2026-12-12).
- Approach B (2026-12-12).
- Implementation slices may be delegated to Qwen workers.

## Calls made by the designer (correct if wrong)

- Missing is the home screen.
- Text-first lists, art only in the Title view (sparse posters, no list art API).
- Fetch-all runs in the browser tab, two titles at a time.
- Aubergine/projector/caption-yellow palette as the default theme; Atkinson Hyperlegible Next.
- Reorder providers with buttons, not drag-and-drop.
- Fetch-all quota warning and auto-stop after 5 empty titles in a row.
- Fetch errors use generic copy; per-file reasons stay in server logs (no API change).
- List-row caption strips are aggregate; per-file strips only in the Title view.

## Left to the builder

Exact spacing values, icon drawings, breakpoint fine-tuning, copy for secondary strings in
the voice above, how per-file strips wrap for long series in the Title view.
