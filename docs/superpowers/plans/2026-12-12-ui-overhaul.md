# UI/UX Overhaul Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the subtitle-fetcher web UI with the Missing / Library / Title / Settings design, mobile first, with no backend changes.

**Architecture:** Plain ES modules and CSS in `src/web/`, served from disk in dev (`src/server_routes.go` serves `src/web` when run from the repo root) and embedded in release builds. A foundation task builds tokens, the shell, routing, data loading, shared components and the fetch/scan helpers; each later task adds one screen as `js/screens/<name>.js` + `css/<name>.css` against those interfaces. Pure logic lives in DOM-free modules tested with `node --test`.

**Tech Stack:** HTML, CSS (custom properties, `<dialog>`), vanilla ES modules, Go 1.22+ backend (unchanged), Node ≥ 20 for `node --test` only.

**Spec:** `docs/superpowers/specs/2026-12-12-ui-overhaul-design.md`

## Global Constraints

- No backend changes: nothing under `src/*.go` changes. Use only routes listed in `src/server_routes.go`.
- No bundler, npm package, CDN or third-party request. Fonts self-hosted in `src/web/fonts/`.
- Node is a test-only dependency: tests live in `test/web/*.test.mjs`, run with `make test-web` (`node --test test/web/`). `make build` must not need Node.
- Modules imported by tests must not touch `document`/`window` at import time.
- Every string from the API reaches HTML through `esc()` (from `js/utils.js`) or `textContent`. No inline `onclick`/`oninput` attributes, no `window.app`. Clicks go through `data-action` delegation (`js/actions.js`).
- Colors only via tokens in `css/tokens.css` (and per-theme overrides in `css/themes.css`, Task 7); no raw hex elsewhere except theme swatch/meta data in `js/theme.js`. Never assume a dark background: anything drawn must use tokens so all five themes work. Tokens: `--auditorium #231A28`, `--seat #30253A`, `--aisle #4A3D53`, `--projector #F1ECE4`, `--dim #A99FAE`, `--caption #F2CF3B`, `--cue-miss #FF8C7A`.
- Type: Atkinson Hyperlegible Next, weights 400/600/700; scale 14 / 16 / 20 / 25 / hero `clamp(31px, 5vw, 48px)`; body line-height 1.5; `tabular-nums` for counts; no monospace face; sentence case; no all-caps labels; no `' · '` joined meta strings; no `→` appended to buttons.
- One radius `--radius: 8px` for interactive surfaces; phone sheets `16px` top corners. Rows separated by space + hairline (`--aisle`), not boxed cards.
- Breakpoints: `< 720px` phone (bottom tab bar, full-screen sheets); `≥ 720px` top nav; Title view is a right panel (560px) at `≥ 1024px`, a full-screen sheet below.
- Touch targets ≥ 44px on phone. Focus: `2px solid var(--caption)`, `outline-offset: 2px` on every interactive element. All motion disabled under `prefers-reduced-motion: reduce`.
- Copy in the spec's voice: plain verbs, sentence case, errors say what failed and what to do. Exact strings the spec fixes are repeated in the task that uses them.
- CSS per screen is scoped under the screen root class (`.screen-missing …`, `.screen-library …`, `.title-view …`, `.screen-settings …`, `.picker …`).
- Each screen file stays under ~450 lines; split helpers into the same folder if it grows past that and say so in the report.

## Review Focus

1. Names with `<`, `>`, `&`, `"` and `'` (filesystem names) must render as text everywhere and every action on that title must still work. Tests: `utils.test.mjs` (`esc`), `titleRow.test.mjs` (Task 1), demo library includes `Tom & Jerry's "Big" <Day> (2020)` (Task 1).
2. Phone back button with the Title view open closes it and returns to the screen underneath, keeping that screen's scroll position. Test: `router.test.mjs` base-route cases (Task 1); browser check in Task 4.
3. Two fetches at once (a title fetch while "Fetch all missing" runs, or two titles back to back) keep each button's busy state correct across re-renders and navigation. Test: `fetching.test.mjs` busy-key cases (Task 1); queue concurrency test (Task 2).
4. Large libraries (~1,200 titles / 7,000 files) keep search typing responsive and make no per-row network requests on list screens. Check: demo library `--large` in the browser (Task 3).
5. Server unreachable or an endpoint failing shows a plain message with a retry, never a blank screen. Test: `data.test.mjs` load-error case (Task 1); each screen's empty/error state (Tasks 2–5).

---

## File map

```
src/web/index.html                 shell markup + dialogs (Task 1)
src/web/fonts/*.woff2, OFL.txt     Atkinson Hyperlegible Next 400/600/700, latin + latin-ext (Task 1)
src/web/css/tokens.css             tokens (Task 1)
src/web/css/base.css               reset, type, buttons, inputs, focus, shell, nav, status, toasts, dialogs, title rows, caption strip (Task 1)
src/web/css/missing.css            Task 2
src/web/css/library.css            Task 3
src/web/css/title.css, picker.css  Task 4
src/web/css/settings.css           Task 5
src/web/js/main.js                 boot, shell wiring, hot reload (moved verbatim), global keys (Task 1)
src/web/js/router.js               hash routing (Task 1)
src/web/js/events.js               tiny event bus (Task 1)
src/web/js/state.js                shared state (Task 1)
src/web/js/data.js                 loading report/settings/health/files (Task 1)
src/web/js/actions.js              data-action click delegation (Task 1)
src/web/js/utils.js                esc, toast, setBusy, formatters, debounce (Task 1)
src/web/js/icons.js                inline SVG icons (Task 1)
src/web/js/status.js               top-bar status area (Task 1)
src/web/js/scan.js                 start scan, poll, auto-scan monitor (Task 1)
src/web/js/fetching.js             fetchTitle/fetchSeason/fetchFile + busy keys (Task 1)
src/web/js/api.js                  kept as-is (all calls already exist)
src/web/js/components/captionStrip.js  (Task 1)
src/web/js/components/titleRow.js      (Task 1)
src/web/js/components/dialog.js        open/close/confirm helpers (Task 1)
src/web/js/screens/missing.js + setup.js + queue.js   Task 2
src/web/js/screens/library.js + libraryFilters.js     Task 3
src/web/js/screens/title.js + titleData.js            Task 4
src/web/js/dialogs/picker.js, imdb.js, preview.js     Task 4
src/web/js/screens/settings.js + settingsModel.js     Task 5
dev/demo-library.sh                fake library generator (Task 1)
Makefile                           test-web, demo targets (Task 1)
test/web/*.test.mjs                node tests
Deleted in Task 1: src/web/style.css, src/web/js/components/{mediaList,settings,actions,modals}.js
```

---

### Task 1: Foundation — tokens, shell, routing, data, shared components, demo library

Owner: controller (inline), reviewed like any task.

**Files:** everything marked Task 1 in the file map; delete the old files listed.

**Interfaces (Produces):**

- `js/events.js`: `on(name: string, fn): () => void` (returns unsubscribe), `emit(name: string, payload?)`. Event names: `'data'` (report/settings/health changed), `'files'` (payload mediaId), `'route'`, `'busy'` (payload busy key), `'scan'`, `'queue'`.
- `js/state.js`: `export const state = { media: [], filesById: new Map(), settings: null, health: null, loadError: null, route: {name:'missing', params:{}, base:'missing'}, scan: {running:false, current:0, total:0, source:''}, busy: new Set(), justFilled: new Set() }`. `media[i]` is an `apiMedia` (see `src/server_report.go`) plus `status: 'complete'|'partial'|'missing'`.
- `js/data.js`:
  - `mediaStatus(m): 'complete'|'partial'|'missing'` (pure; total 0 → `'missing'`).
  - `summarize(media): {titles, movies, series, files, withSubs, missingFiles, coverage}` (pure; `coverage` integer percent, 0 when no files; titles with `total_count === 0` are excluded everywhere).
  - `loadAll(): Promise<void>` — settings, health, report in parallel; sets `state.loadError` to a message string on failure (and clears it on success); emits `'data'`.
  - `refreshReport(): Promise<void>` — report only; drops `filesById` entries whose counts changed; emits `'data'`.
  - `loadFiles(mediaId, {force=false}={}): Promise<apiFile[]>` — cached in `state.filesById`; emits `'files'`.
  - `findMedia(id): apiMedia|undefined`.
- `js/router.js`:
  - `parseHash(hash: string): {name, params}` (pure). `''`, `'#'`, `'#/'`, unknown → `{name:'missing', params:{}}`. `'#/library'`, `'#/settings'` → `{name:'settings', params:{section:'providers'}}`, `'#/settings/backup'` → section `'backup'` (allowed: providers, library, backup; else providers). `'#/title/12'` → `{name:'title', params:{id:12}}`; non-numeric id → missing.
  - `nextRoute(prev: route, parsed): route` (pure): for `title`, keeps `base` = previous non-title route name (default `'missing'`); for others `base = name`.
  - `startRouter(): void` (listens to `hashchange`, sets `state.route`, emits `'route'`), `navigate(hash: string): void`, `closeTitle(): void` (`history.back()` when the previous history entry was in-app, else `navigate('#/' + state.route.base)`).
- `js/actions.js`: `registerActions(map: Record<string, (el: HTMLElement, event: Event) => void>)`; one document-level `click` listener dispatching on the closest `[data-action]`; `data-id`, `data-season`, `data-file` attributes carry ids. Action names are namespaced per screen (`missing.fetch-all`, `library.open-filters`, …); shared ones: `fetch-title`, `fetch-season`, `fetch-file`, `nav`.
- `js/utils.js`: `esc(s)`, `toast(message, {type='success'|'error'|'info', timeout})` (errors persist until dismissed; success/info 4000 ms; container `#toasts` is `role="status"` / `aria-live="polite"`), `setBusy(button, busy: boolean)` (adds `.is-busy` + `aria-busy`, disables, keeps label, spinner via CSS), `plural(n, one, many)`, `fmt(n)` (`toLocaleString('en')`), `episodeCode(season, episode)` → `'S01E03'` (`season` null → `'E03'`; both null → `''`), `debounce(fn, ms)`, `middleTruncate(s, max)`.
- `js/icons.js`: `icon(name, {label}={})` → inline SVG string, `aria-hidden="true"` unless `label`. Names: `search, filter, close, back, chevron, refresh, download, trash, eye, external, check, spinner`.
- `js/components/captionStrip.js`:
  - `aggregateSegments(total, withSubs, max=40): boolean[]` (pure): length `min(total, max)`; filled count `= round(withSubs/total*length)`, but at least 1 when `withSubs > 0` and at most `length-1` when `withSubs < total`; filled first. `total 0` → `[]`.
  - `captionStrip({total, withSubs}): string` → `<span class="caption-strip" role="img" aria-label="28 of 40 with subtitles">` + one `<i class="cs-seg is-on|is-off"></i>` per segment.
  - `fileStrip(files: apiFile[], {fresh=new Set()}={}): string` → one segment per file in given order; a file id in `fresh` gets class `is-fresh` (fill animation).
- `js/components/titleRow.js`: `coverageSentence(m): string` (pure, exported, the single owner of this wording) and `titleRow(m, {action=true, showNew=true}={}): string` (pure). Markup: `<article class="title-row" data-id>`; link `<a class="title-row-link" href="#/title/{id}">` with name (series get ` <span class="title-year">{year}</span>` when year set; movies already carry year in name); secondary line `<p class="title-row-meta">` = type word (`Movie`/`Series`) + coverage sentence; NEW marker `<span class="title-new">New</span>` when `is_new`, `<span class="title-new">+N new episodes</span>` when `new_episodes > 0` (only when `showNew`); caption strip; when `action` and status ≠ complete, button `data-action="fetch-title" data-id` labelled `Fetch` (movies) / `Fetch missing` (series). Coverage sentence: movie missing → `No subtitle`; movie complete → `Has subtitles`; series → `12 of 40 episodes missing` / `All 40 episodes have subtitles`.
- `js/components/dialog.js`: `openDialog(el: HTMLDialogElement)`, `closeDialog(el)`, backdrop click closes, `confirmDialog({title, body, confirmLabel, danger=false}): Promise<boolean>` using `#confirm-dialog`.
- `js/status.js`: `setStatus(key: 'scan'|'queue'|'tool', {text, progress?: number 0..1, actionLabel?, action?}): void`, `clearStatus(key)`. Renders into `#status` (top bar) as one line per key.
- `js/scan.js`: `startScan(): Promise<void>` (POST `/api/scan`, poll `/api/scan/status` every 1000 ms, status text `Scanning {current} of {total}`, `toast('Scan finished')` then `refreshReport()`; error toast `Couldn't start the scan. {error}`), `startAutoScanMonitor()` (5 s poll; shows status `Auto-scan running` for `source === 'autoscan'`, refreshes when it ends), `isScanning()`.
- `js/fetching.js`:
  - Busy keys (pure helpers, tested): `busyKey.title(id)` → `'title:12'`, `busyKey.season(id, s)` → `'season:12:1'`, `busyKey.file(id)` → `'file:99'`; `isBusy(key)`; `blockedBy(key, mediaId)` returns true when `key` itself or `title:{mediaId}` is in `state.busy` (a title fetch locks its seasons and files).
  - `fetchTitle(id): Promise<{downloaded, failed}>`, `fetchSeason(id, season)`, `fetchFile(fileId, mediaId)`. Each: add key to `state.busy`, emit `'busy'`, call API, update `state.justFilled` with the media id when `downloaded > 0`, `refreshReport()` and `loadFiles(id,{force:true})` if files were cached, remove key, emit `'busy'`. Toast copy (exact): `"{name}": {n} subtitle(s) downloaded` / `"{name}": {d} subtitles downloaded, {f} not found` / `"{name}": No subtitles found. Try Choose… to search by hand, or check the IMDb id.` (error type). Network/HTTP failure: `"{name}": Fetch failed. Check that the server is running.`
  - `fetchTitle` accepts `{quiet=true}` to skip the toast (used by the queue).
  - Registers shared actions `fetch-title`, `fetch-season`, `fetch-file`.
  - `applyBusy(root: Element)`: after any render, sets busy state on every `[data-action^="fetch-"]` button inside `root` from `state.busy` (via `setBusy`), so re-renders keep it.
- `index.html`: top bar `<header class="topbar">` (brand `subtitle-fetcher`, `<nav class="nav">` with links `#/missing` Missing, `#/library` Library, `#/settings` Settings, `#status`), `<main id="screen">`, `<nav class="tabbar">` (same three links with icons, phone only), `<aside id="title-panel">` host, `<div id="toasts">`, dialogs: `#title-sheet` (`<dialog class="sheet">`, used below 1024px), `#picker-dialog`, `#imdb-dialog`, `#preview-dialog`, `#confirm-dialog`. Active nav link has `aria-current="page"`.
- `main.js`: registers screens `{missing, library, settings}` each exporting `mount(root, params)`, `update()`, `unmount()`; on `'route'` unmounts/mounts the base screen only when the base changes (so opening a title keeps the list mounted and scrolled); title route calls `openTitle(id)` / `closeTitleView()` from `screens/title.js`. Until Tasks 2–5 land, screens are stub modules exporting the interface and rendering a heading. Keeps the hot-reload IIFE verbatim. `/` focuses `[data-search]` in the current screen. Load error renders `Couldn't reach subtitle-fetcher. {error}` with a `Try again` button calling `loadAll()`.

**Demo library — `dev/demo-library.sh DIR [--large]`:** creates `DIR/Movies/<Title (Year)>/<Title (Year)>.mkv` and `DIR/Series/<Show>/Season N/<Show> - S0NE0M.mkv` empty files; some with sibling `.srt` (same stem); a few movies with `movie.nfo` + `poster.jpg` (copy `src/web/favicon.svg`? no: write a tiny valid JPEG via `printf` of a 1×1 JPEG). Default: 18 movies, 6 series (2–3 seasons, 6–10 episodes), mix of complete/partial/none, including `Tom & Jerry's "Big" <Day> (2020)`. `--large`: 900 movies + 220 series (synthetic names) for performance checks. Makefile: `demo` target → `DEMO=$${TMPDIR:-/tmp}/sf-demo`; recreate library, `rm -rf $DEMO/data`, `go build -o $DEMO/sf ./src`, `DB_PATH=$DEMO/data $DEMO/sf --serve $DEMO/library --port 9292` run from the repo root so `src/web` is served from disk. Also `test-web` target.

- [ ] **Step 1: Write failing tests** `test/web/utils.test.mjs` (esc of `<a href="x">&'` → `&lt;a href=&quot;x&quot;&gt;&amp;&#39;`; `episodeCode(1,3)` `'S01E03'`, `(null,3)` `'E03'`, `(null,null)` `''`; `plural`), `router.test.mjs` (every parse case above; `nextRoute` from library → title keeps base `library`; title → title keeps base; missing → settings base `settings`), `captionStrip.test.mjs` (`aggregateSegments(40,28)` 40 long with 28 true first; `(100,1)` length 40 with exactly 1 true; `(100,99)` length 40 with 39 true; `(3,0)` three false; `(0,0)` empty), `data.test.mjs` (`mediaStatus`; `summarize` excludes zero-file titles and computes coverage), `titleRow.test.mjs` (name with `<script>` renders escaped and no `<script` substring; series meta `12 of 40 episodes missing`; complete movie has no fetch button), `fetching.test.mjs` (`busyKey` formats; `blockedBy('file:9', 12)` true when `'title:12'` is in `state.busy`, false otherwise; true when `'file:9'` itself is busy), `data.test.mjs` also covers `loadAll` with a stubbed `globalThis.fetch` rejecting → `state.loadError` set, `'data'` emitted.
- [ ] **Step 2:** `make test-web` → FAIL (modules missing).
- [ ] **Step 3:** Implement the modules, shell, CSS, fonts, demo script, Makefile targets; delete old files.
- [ ] **Step 4:** `make test-web` → all pass; `go vet ./... && go test -short ./...` → ok; `make demo` serves; `curl -s localhost:9292/ | grep -c tabbar` ≥ 1; browser: shell renders at 1440 and 390 widths, nav switches stub screens, toasts and focus ring visible.
- [ ] **Step 5:** Commit `feat(ui): new shell, tokens, routing and shared components`.

---

### Task 2: Missing screen, first-run checklist, fetch-all queue

**Files:** Create `src/web/js/screens/missing.js`, `src/web/js/screens/setup.js`, `src/web/js/queue.js`, `src/web/css/missing.css`, `test/web/queue.test.mjs`, `test/web/setup.test.mjs`. Modify `src/web/index.html` (stylesheet link only).

**Interfaces:** Consumes Task 1 (`state`, `on`, `registerActions`, `titleRow`, `fetchTitle`, `applyBusy`, `setStatus/clearStatus`, `confirmDialog`, `startScan`, `navigate`, `esc`, `toast`, `summarize`, `api.apiTestProvider`). Produces `screens/missing.js` `mount/update/unmount`; `queue.js` `createQueue`; `setup.js` `setupSteps`.

- `setupSteps(health, media): {provider: boolean, scanned: boolean, done: boolean}` (pure): `provider` = some provider in `health.providers` with `configured && enabled`; `scanned` = some media with `total_count > 0`; `done` = both.
- `createQueue({ids: number[], run: (id) => Promise<{downloaded:number}>, concurrency=2, emptyStopAfter=5, onProgress: ({done,total,downloaded,running}) => void}) → {start(): Promise<{done,total,downloaded,stoppedReason: null|'user'|'empty'}>, stop(): void}`. Runs ids in order with at most `concurrency` in flight; `stop()` lets in-flight finish and starts no more; after `emptyStopAfter` consecutive *completed* results with `downloaded === 0` it stops with `'empty'`; a rejected `run` counts as empty; `onProgress` after each completion.

Screen behaviour (spec §Missing, §First-run):
- Not `done` → render checklist heading `Set up subtitle-fetcher`, steps `Add a subtitle provider` (button `Add provider` → `#/settings/providers`; shows check when done) and `Scan your library` (button `Scan now` → `startScan()`; check when done). Both buttons always work.
- Hero band (letterboxed, centred, subtitle-styled text): missing files > 0 → `{n} files are waiting for subtitles.` (`1 file is waiting for subtitles.`) + primary button `Fetch all missing`; 0 → `Every file has subtitles.` and no list.
- Type toggle above the list: `All`, `Movies`, `Series` (segmented control, `aria-pressed`), persisted in `localStorage['sf.missing.type']`.
- List: titles with `status !== 'complete'`, new-content first (`is_new || new_episodes > 0`, then `last_added` desc), then name; rendered with `titleRow(m)`; movies get an extra secondary button `Choose…` (`data-action="missing.choose" data-id`) that loads files (`loadFiles`) and opens the picker via `openPicker(fileId, mediaId)` from `dialogs/picker.js` (Task 4 — until then import lazily with `import()` and toast `Not available yet` if the module is missing).
- Fetch all: `confirmDialog` title `Fetch all missing subtitles?`, body: `This fetches subtitles for {n} titles, two at a time. Keep this tab open until it finishes.` plus, when OpenSubtitles is enabled, the result of `apiTestProvider('opensubtitles')`: `OpenSubtitles allows {r} more downloads today. Other providers have no daily limit.` (omit the line if the test errors). Confirm label `Fetch all`. While running: status `Fetching {done} of {total} titles` with progress and action `Stop`; the hero button becomes disabled `Fetching…`. End toasts: done → `Finished. {downloaded} subtitles downloaded.`; `'user'` → `Stopped. {downloaded} subtitles downloaded.`; `'empty'` → error toast `Stopped after 5 titles in a row found nothing. A provider may be out of downloads for today.`. `run` = `fetchTitle(id, {quiet:true})`. The list re-renders on `'data'`.
- Error state: `state.loadError` → message + `Try again` (Task 1 shell may already cover it; don't duplicate).

- [ ] **Step 1: Failing tests** `queue.test.mjs`: (a) 5 ids, fake run resolving after a tick, observes max 2 concurrent; (b) `stop()` after first completion → no new starts, in-flight finishes, reason `'user'`; (c) 8 ids all `downloaded:0`, `emptyStopAfter 5` → stops with `'empty'` after 5 completions (+ at most 1 more in flight completing), never starts id #8; (d) a success resets the empty counter; (e) rejected run counts as empty and does not throw. `setup.test.mjs`: provider configured but disabled → `provider:false`; zero-file titles don't count as scanned.
- [ ] **Step 2:** `make test-web` → new tests FAIL.
- [ ] **Step 3:** Implement `setup.js`, `queue.js`, `screens/missing.js`, `css/missing.css`; link CSS in `index.html`.
- [ ] **Step 4:** `make test-web` passes; `make demo` → browser at 1440 and 390: checklist on a fresh demo DB with no provider, hero + list after scan, Fetch all confirm opens, Stop works (providers unset → fetches fail fast → auto-stop after 5 shows the error toast).
- [ ] **Step 5:** Commit `feat(ui): missing screen with setup checklist and fetch-all queue`.

---

### Task 3: Library screen and filter sheet

**Files:** Create `src/web/js/screens/library.js`, `src/web/js/screens/libraryFilters.js`, `src/web/css/library.css`, `test/web/libraryFilters.test.mjs`. Modify `index.html` (stylesheet link).

**Interfaces:** Consumes Task 1 (`titleRow`, `summarize`, `startScan`, `isScanning`, `applyBusy`, `registerActions`, `openDialog/closeDialog`, `debounce`, `apiMarkSeen` from `api.js`, `refreshReport`). Produces `mount/update/unmount` and:

- `defaultFilters()` → `{q:'', type:'all', subs:'all', imdb:'any', nfo:'any', newOnly:false, sort:'name'}`; `type ∈ all|movie|series`; `subs ∈ all|complete|partial|none`; `imdb`, `nfo ∈ any|yes|no`; `sort ∈ name|recent|coverage|new`.
- `applyFilters(media, f): media[]` (pure): drops `total_count === 0`; `q` case-insensitive substring on name (trimmed); `subs:'none'` = `subtitles_count === 0`, `partial` = `0 < subs < total`, `complete`; `newOnly` = `is_new || new_episodes > 0`; sorts: `name` (localeCompare, `sensitivity:'base'`), `recent` (`last_added` desc, empty last), `coverage` (ratio asc, then name), `new` (new-content first, then `last_added` desc, then name). Does not mutate input.
- `activeFilterCount(f): number` (fields differing from default, excluding `q` and `sort`).
- `loadFilters(storage)` / `saveFilters(storage, f)` with key `sf.library.filters`; corrupt JSON → defaults; unknown values → defaults per field.

Screen behaviour (spec §Library):
- Heading `Library`, summary line `{titles} titles, {files} files, {coverage}% with subtitles` (no middle dots), button `Scan library` (busy while `isScanning()`).
- Search input (`data-search`, placeholder `Search titles`, clear button with `icon('close',{label:'Clear search'})`), debounced 120 ms; `Filters` button with count badge when > 0. Active filters render as removable chips (`Movies ✕`, `No subtitles ✕`, `Has IMDb id ✕`, `No NFO ✕`, `New since your last visit ✕` …) under the search.
- Filter sheet: `<dialog>` (bottom sheet on phone, popover-like panel on desktop) with radio groups Type (`All`, `Movies`, `Series`), Subtitles (`All`, `Complete`, `Some missing`, `None`), IMDb id (`Any`, `Has IMDb id`, `No IMDb id`), Details file (`Any`, `Has NFO`, `No NFO`), checkbox `Only new since your last visit`, Sort (`Name`, `Recently added`, `Lowest coverage`, `New first`); buttons `Reset` and `Show {n} titles`. Applying writes `localStorage`.
- When any title has new content: line `{n} titles have new files since your last visit.` with buttons `Show them` (sets `newOnly` + sort `new`) and `Mark all as seen` (`apiMarkSeen` → `refreshReport` → toast `Marked everything as seen`).
- List: `titleRow(m)` for each filtered title, one `innerHTML` assignment per render; empty results: `No titles match these filters.` + `Reset filters`; empty library: `No titles yet. Scan your library to find your movies and series.` + `Scan library`.
- Re-render on `'data'` and `'busy'` (busy → `applyBusy` only, no full render).

- [ ] **Step 1: Failing tests** in `libraryFilters.test.mjs`: each filter dimension; `subs:'none'` excludes partial; `newOnly`; each sort including empty `last_added` last and stable name tiebreak; input array unchanged; `activeFilterCount` ignores q/sort; `loadFilters` with corrupt JSON and with `{type:'bogus'}` → defaults for that field.
- [ ] **Step 2:** `make test-web` → FAIL.
- [ ] **Step 3:** Implement the module, screen and CSS; link CSS.
- [ ] **Step 4:** `make test-web` passes; browser at 1440 and 390 on the default demo; then `dev/demo-library.sh --large` demo: typing in search stays responsive (no visible lag), Network panel shows no per-row requests.
- [ ] **Step 5:** Commit `feat(ui): library screen with search and filter sheet`.

---

### Task 4: Title view, subtitle picker, IMDb picker, preview

**Files:** Create `src/web/js/screens/title.js`, `src/web/js/screens/titleData.js`, `src/web/js/dialogs/picker.js`, `src/web/js/dialogs/imdb.js`, `src/web/js/dialogs/preview.js`, `src/web/css/title.css`, `src/web/css/picker.css`, `test/web/titleData.test.mjs`. Modify `index.html` (stylesheet links).

**Interfaces:** Consumes Task 1 (`loadFiles`, `findMedia`, `fileStrip`, `captionStrip`, `fetchTitle/fetchSeason/fetchFile`, `applyBusy`, `closeTitle`, `openDialog/closeDialog/confirmDialog`, `episodeCode`, `middleTruncate`, `esc`, `toast`, `icon`, api: `apiGetNfo`, `apiBackfillNfo`, `apiDeleteSubtitle`, `apiSearchFile`, `apiDownloadFile`, `apiImdbSearch`, `apiSetImdbId`, `apiSubtitlePreview`). Produces:

- `screens/title.js`: `openTitle(id: number): void`, `closeTitleView(): void`, `isTitleOpen(): boolean`. Renders into `#title-panel` (≥ 1024px, right panel 560px, list stays visible and scrollable) or `#title-sheet` dialog (< 1024px, full-screen). Close button (`icon('back')` on phone, `icon('close')` on desktop, label `Close`) and Esc call `closeTitle()` from router (so history stays consistent).
- `titleData.js` (pure): `groupBySeason(files): {key, number, label, files, withSubs}[]` — season order ascending, `0` → label `Specials`, `null` → `Other files` last (for movies, which have null seasons, render the single group without a season header), episodes ascending (null episode last, then name). Coverage wording comes from `coverageSentence` in `components/titleRow.js`.
- `dialogs/picker.js`: `openPicker(fileId: number, mediaId: number): void`. Title = file name (middle-truncated); search input (placeholder `Search by title or release name`, 400 ms debounce, initial search empty); states: `Searching providers…`, `No subtitles found. Try another search.`, `Search failed. Check your provider settings.`; result rows as `<button class="picker-row">`: release name (primary) + secondary line provider, language (uppercase code allowed: it's data), format, `{n} downloads` (omit when 0) — separated by spacing, not middle dots. Arrow keys move focus between rows, Enter downloads. Downloading: row shows spinner + `Downloading…`, other rows disabled, Esc blocked; success → close, toast `Subtitle downloaded`, `refreshReport()` + `loadFiles(mediaId,{force:true})` + `state.justFilled.add(mediaId)`; failure → toast `Download failed. {error}` (error type), rows re-enabled.
- `dialogs/imdb.js`: `openImdbPicker(mediaId)`; input prefilled with the title name, 320 ms debounce; rows: title, year, type, `tt…` id, external link icon (label `Open on IMDb`); choose → `apiSetImdbId` → toast `IMDb id set to tt{id}` → `refreshReport()`; failure toast `Couldn't save the IMDb id.`.
- `dialogs/preview.js`: `openPreview(fileId, subtitleName)`; `<pre>` with text, `Loading…`, failure `Couldn't load this subtitle file.`.

Title view content (spec §Title view):
- Header: name, year (series), type word, air status (series, as plain text e.g. `Continuing`), coverage sentence, `fileStrip(files, {fresh})` once files load (`captionStrip` until then), primary `Fetch missing` (`data-action="fetch-title"`; hidden when complete).
- Episodes/File section: series → one `<details>` per season (open when the season has missing files), summary `Season 1` + `{withSubs} of {n}` + `Fetch season` (`data-action="fetch-season"`, only when the season has missing files and number ≠ null; `Other files` shows `Rescan to sort these into seasons.` instead). Rows: `episodeCode` + middle-truncated file name; missing → `Fetch` (`fetch-file`) + `Choose…` (`title.choose` → `openPicker`); present → subtitle file name + `Preview` (`title.preview`) + `Delete` (`title.delete` → `confirmDialog({title:'Delete this subtitle?', body:'{subtitle name} will be removed from disk.', confirmLabel:'Delete', danger:true})` → `apiDeleteSubtitle` → toast `Subtitle deleted` → refresh; failure `Couldn't delete the subtitle. {error}`). Movies: same rows without seasons.
- Matching section: with IMDb id → `IMDb id tt{id}` link (`target="_blank" rel="noopener"`) + `Change…`; without → `No IMDb id yet. Providers match by file name only.` + `Set IMDb id`.
- Details section: `has_nfo` → load `apiGetNfo(id)`: art carousel (first image shown, prev/next buttons labelled `Previous image`/`Next image` when > 1, `{i} of {n}` caption, broken image hidden), plot, tagline, genres as plain comma list, rows Premiered/Ended/Runtime/Rating/Director/Studio/Collection when present, cast (first 12, name + role), `<details>` `Show NFO file` with raw XML in `<pre>`. Without NFO: `No details yet.` + `Download details from TMDB` (`apiBackfillNfo`; busy; success toast `Details downloaded` and reload section; error toast `Couldn't download details. {error}`) — only when `state.settings.tmdb_api_key` is non-empty, else text `Add a TMDB key in Settings to download details.` with link `#/settings/library`.
- Re-render the open view on `'data'` and `'files'` for its id; `applyBusy` on `'busy'`. If the id no longer exists after refresh → close and toast `That title is no longer in your library.`.
- Opening animation 180 ms slide (none under reduced motion); newly filled segments animate per the spec (`is-fresh`, 200 ms, 15 ms stagger), then `state.justFilled.delete(id)`.

- [ ] **Step 1: Failing tests** `titleData.test.mjs`: seasons 2,0,1,null → order 0(Specials),1,2,Other files; episodes sorted, null episode last; `withSubs` counts; movie files (season null) → one group.
- [ ] **Step 2:** `make test-web` → FAIL.
- [ ] **Step 3:** Implement; replace the Task 1 title stub; wire `Choose…` in Missing (Task 2's lazy import now resolves).
- [ ] **Step 4:** `make test-web` passes; browser on demo at 1440 (panel; list scroll kept) and 390 (sheet; phone back closes and restores list scroll): open series, expand seasons, Choose opens picker (no providers → `No subtitles found…` or `Search failed…`), Preview shows an `.srt`, Delete confirm + delete works on a demo `.srt`, IMDb picker searches (network permitting), NFO title shows art + metadata, special-character title opens and acts.
- [ ] **Step 5:** Commit `feat(ui): title view with picker, IMDb and preview dialogs`.

---

### Task 5: Settings

**Files:** Create `src/web/js/screens/settings.js`, `src/web/js/screens/settingsModel.js`, `src/web/css/settings.css`, `test/web/settingsModel.test.mjs`. Modify `index.html` (stylesheet link).

**Interfaces:** Consumes Task 1 (`state.settings`, `state.health`, `loadAll`, `startScan`, `isScanning`, `setStatus/clearStatus`, `confirmDialog`, `navigate`, `toast`, `setBusy`, api: `apiSaveSettings`, `apiTestProvider`, `apiExport`, `apiImport`, `apiAutoIMDB`, `apiAutoIMDBStatus`, `apiBackfillAllNfo`). Produces `mount/update/unmount` and pure `settingsModel.js`:

- `PROVIDERS` = `{opensubtitles: {label:'OpenSubtitles', fields:[username 'Username', password 'Password' (secret), apiKey 'API key'], keyUrl:'https://www.opensubtitles.com/en/consumers', note:'Free accounts get a daily download limit.'}, subdl: {label:'SubDL', fields:[apiKey 'API key'], keyUrl:'https://subdl.com/panel/api'}, wyzie: {label:'Wyzie', fields:[apiKey 'API key'], keyUrl:'https://sub.wyzie.io/redeem', note:'Needs an IMDb id to find subtitles.'}}`.
- Server contract (from `src/server_settings.go`, verified): `GET /api/settings` returns `provider_order: string[]`, `workers: number`, `auto_scan_interval: string`, `tmdb_api_key: string`, and per provider `{enabled, api_key}` (+ OpenSubtitles `username`, `password: ""` always). `POST` expects per provider `{enabled: bool, api_key}` for subdl/wyzie and `{enabled, username, password, openSubtitles_api_key}` for OpenSubtitles; **any empty string is ignored** (keeps the stored value, so fields cannot be cleared — acceptable, show no "clear" affordance).
- `toDraft(settings): Draft` and `toPayload(draft): object` — round-trip of `provider_order`, `workers`, `auto_scan_interval`, `tmdb_api_key`, per-provider fields + `enabled`, mapping OpenSubtitles `api_key` (GET) → `openSubtitles_api_key` (POST). `hasPassword` cannot be read from the API (always `""`); show placeholder `Saved` when `health.providers.opensubtitles.configured` is true.
- `moveProvider(order, name, dir): string[]` (pure, no-op at ends), `isDirty(a, b): boolean`.
- `AUTO_SCAN_OPTIONS` = `['0','15m','30m','1h','2h','6h','12h','24h']` labelled `Off, Every 15 minutes, …, Every 24 hours`; an unknown current value is inserted after `Off` with its raw label.

Screen behaviour (spec §Settings):
- Section nav: `Providers`, `Library`, `Backup` (left list ≥ 720px, segmented control on phone), driven by route `#/settings/{section}`.
- Providers: intro `Providers are tried in this order. The first one that finds a subtitle wins.`; one card per provider: rank number (it IS an order), name, enable switch (`role="switch"`), `Move up`/`Move down` icon buttons with labels, fields (password type for secrets, placeholder `Saved` when a password exists and the field is empty), `Get a key` link, note, `Test connection` → inline result (`Connected. {r} downloads left today.` / `Connected.` / `Couldn't connect: {error}`).
- Library: `Scan library now` (busy while scanning), Auto-scan select (help: `Checks for new files and fetches missing subtitles on a schedule. Use this for network shares, where file watching doesn't work.`), `Parallel downloads` number 1–50, `TMDB API key` (help: `Used to download posters and details. Get a free key at themoviedb.org.` link `https://www.themoviedb.org/settings/api`). Tools: `Find missing IMDb ids` (POST then poll status every 1000 ms, status area `Finding IMDb ids {current} of {total}`, end toast `Found {matched} IMDb ids, skipped {skipped}.`), `Download missing details from TMDB` (busy until return, toast `Details: {created} downloaded, {skipped} skipped, {failed} failed.`; disabled with hint when no TMDB key).
- Backup: `Export settings` (download `subtitle-fetcher-settings.json`), warning `The file includes your provider passwords and keys in plain text. Keep it private.`, `Import settings` (file input, result line `Imported {settings_applied} settings and {imdb_applied} of {imdb_total} IMDb ids.` / error `Import failed. {error}`), then `loadAll()`.
- Save model: Providers and Library edits change a draft; a sticky bar `You have unsaved changes` with `Discard` and `Save changes` appears when dirty (bottom, above the tab bar on phone); save → `apiSaveSettings(toPayload)` → `loadAll()` → toast `Settings saved`; failure toast `Couldn't save settings. {error}`. Navigating away with unsaved changes → `confirmDialog({title:'Discard unsaved changes?', confirmLabel:'Discard', danger:true})`; implement by intercepting `nav` clicks while dirty (hash already changed is acceptable to restore via `navigate`).

- [ ] **Step 1: Failing tests** `settingsModel.test.mjs`: `toPayload(toDraft(sample))` keeps order/workers/interval/tmdb, enabled flags and provider keys; OpenSubtitles GET `api_key` comes out as POST `openSubtitles_api_key`; `moveProvider` up/down/ends; `isDirty` false after round-trip, true after a field change.
- [ ] **Step 2:** `make test-web` → FAIL.
- [ ] **Step 3:** Implement; link CSS.
- [ ] **Step 4:** `make test-web` passes; browser on demo at 1440 and 390: enter a fake SubDL key → dirty bar → Save → reload page → value persists; reorder persists; Test shows an error line for a fake key; export downloads; import of that file succeeds; first-run checklist on Missing ticks `Add a subtitle provider` once a provider is configured and enabled.
- [ ] **Step 5:** Commit `feat(ui): settings with providers, library tools and backup`.

---

### Task 7: Themes (added at Rogger's request; runs after Task 5)

**Files:** Create `src/web/css/themes.css`, `src/web/js/theme.js`, `src/web/js/theme-boot.js`, `test/web/theme.test.mjs`. Modify `src/web/css/tokens.css` (add `--subtitle: #F2CF3B; --letterbox: #120D14;` to `:root`), `src/web/css/base.css` (`.subtitle-text` color → `var(--subtitle)`), `src/web/css/missing.css` (hero band background → `var(--letterbox)`), `src/web/index.html` (`<script src="js/theme-boot.js"></script>` as the first child of `<head>` after the meta tags, before stylesheets; `<link rel="stylesheet" href="css/themes.css">` right after tokens.css), `src/web/js/router.js` (`SETTINGS_SECTIONS` gains `'appearance'`), `test/web/router.test.mjs` (`#/settings/appearance` case), `src/web/js/screens/settings.js` + `src/web/css/settings.css` (new Appearance section).

**Interfaces:** Produces:
- `theme.js` (pure except `applyTheme`):
  - `THEMES` = ordered list `[{id:'system', label:'Match my device', kind:null}, {id:'cinema', label:'Cinema', kind:'dark'}, {id:'ink', label:'Ink', kind:'dark'}, {id:'black', label:'Black', kind:'dark', note:'Saves battery on OLED phones.'}, {id:'daylight', label:'Daylight', kind:'light'}, {id:'contrast', label:'High contrast', kind:'light'}]`, each concrete theme also carrying `meta` = its auditorium hex (for `<meta name="theme-color">`) and `swatch` = `{bg, surface, text, caption}` hexes for the preview card.
  - `THEME_KEY = 'sf.theme'`.
  - `resolveTheme(pref: string|null, prefersDark: boolean): string` — unknown/missing pref → `'system'`; `'system'` → `prefersDark ? 'cinema' : 'daylight'`; otherwise the pref.
  - `readPref(storage): string` (default `'system'`; storage errors → `'system'`), `writePref(storage, id)`.
  - `applyTheme(pref)`: resolves with `matchMedia('(prefers-color-scheme: dark)')`, sets `document.documentElement.dataset.theme` (omit/`'cinema'` both fine — `:root` is Cinema), sets `meta[name=theme-color]` content, stores nothing. `watchSystemTheme()` re-applies on `prefers-color-scheme` change while the pref is `'system'`.
- `theme-boot.js`: classic (non-module) script, no imports, ~15 lines: reads `localStorage['sf.theme']` in try/catch, resolves exactly like `resolveTheme`, sets `document.documentElement.dataset.theme`. It runs before CSS so there is no flash. (It duplicates the tiny resolve rule on purpose because modules load after first paint; the test asserts both agree.)
- `themes.css`: one block per non-default theme, `:root[data-theme="ink"] { … }` etc., setting `--auditorium --seat --aisle --projector --dim --caption --cue-miss` to the spec's table values and `color-scheme: light` for `daylight` and `contrast`. Cinema stays in `tokens.css` `:root`. Values (exact):
  - ink: `#121A26 #1B2636 #2E3D52 #EEF1F5 #9AA7B8 #F2CF3B #FF8C7A`
  - black: `#000000 #141414 #333333 #F5F5F5 #A3A3A3 #F2CF3B #FF8C7A`
  - daylight: `#F2F0F5 #FFFFFF #D3CCDA #231A28 #5E5566 #8A6100 #B3261E`
  - contrast: `#FFFFFF #F0F0F0 #767676 #000000 #3A3A3A #6B4700 #A30000`
  (order: auditorium, seat, aisle, projector, dim, caption, cue-miss). Derived tokens (`--seat-hover`, `--bar-off`, `--scrim`) already derive from these via `color-mix` and need no per-theme value.
- Settings → **Appearance** section (nav label `Appearance`, route `#/settings/appearance`): heading `Appearance`, line `Choose how subtitle-fetcher looks in this browser.`; a radio group (`role="radiogroup"`, real `<input type="radio" name="theme">` inside `<label class="theme-card">`) with one card per `THEMES` entry: preview swatch (a small box in the theme's bg with a surface strip, a text line and four caption segments, colors from `swatch` as inline `style` custom properties — this is data, not styling, so inline `style="--bg:…"` is allowed here), label, kind word (`Dark` / `Light` / for system `Follows your device setting`), note when present. Changing the radio calls `writePref` + `applyTheme` immediately; it does NOT touch the settings draft or the unsaved-changes bar. Cards: 2 columns on phone, 3 on desktop.

- [ ] **Step 1: Failing tests** `theme.test.mjs`: `resolveTheme(null,true)` `'cinema'`; `(null,false)` `'daylight'`; `('system',false)` `'daylight'`; `('bogus',true)` `'cinema'`; `('ink',false)` `'ink'`; `readPref` with a throwing storage → `'system'`; every non-system theme id has a `:root[data-theme="<id>"]` block in `src/web/css/themes.css` except `cinema` (read the file with `fs`); `theme-boot.js` resolves the same as `resolveTheme` for each THEMES id × prefersDark (evaluate the boot script with `vm` against fake `localStorage`, `matchMedia`, `document.documentElement`). Router test: `#/settings/appearance` → section `appearance`.
- [ ] **Step 2:** `make test-web` → FAIL.
- [ ] **Step 3:** Implement; wire `applyTheme(readPref(localStorage))` + `watchSystemTheme()` from `main.js` at startup (one import line + one call).
- [ ] **Step 4:** `make test-web` passes; controller browser-checks every theme on Missing, Library, Title and Settings at 1440 and 390.
- [ ] **Step 5:** Commit `feat(ui): selectable light and dark themes`.

---

### Task 6: Integration pass and docs

Owner: controller.

- [ ] Full browser pass on demo at 1440 and 390: every screen, keyboard-only (Tab through nav, rows, dialogs; Esc closes), reduced motion (DevTools emulation or `prefers-reduced-motion` CSS check), contrast spot-check of `--dim` on `--seat`.
- [ ] Read-only check against the real library: copy production `subtitles.db` to a temp dir, set `auto_scan_interval` to `0` in the copy, serve it from the worktree with a non-existent media root, browse Missing/Library/Title at both widths (no fetches, no scans).
- [ ] Update `README.md` (Web UI section: Missing / Library / Settings, Fetch all missing, `make demo`, `make test-web`) and `CLAUDE.md` (frontend layout table, test command). Remove stale `TODO.md` items now done (Bulk fetch all missing).
- [ ] `make test-web`, `go vet ./...`, `go test ./...`, `make build` all pass.
- [ ] Commit `docs: describe the new web UI`.
