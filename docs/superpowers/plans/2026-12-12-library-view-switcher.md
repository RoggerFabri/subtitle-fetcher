# Library view switcher implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Four-way view switcher (Rows/Banners/Posters/Overview) on Library and Missing with local folder art, lazy scroll-in cards, and Library as the default screen.

**Architecture:** One settings key `library.view` drives both screens; each screen renders Rows through its existing list code and delegates the other three views to small renderer modules in `src/web/js/screens/views/`. Art is fetched per card at intersection time from a new NFO-free listing mode of `/api/media/{id}/art` and cached client-side; titles without art get deterministic fallback tiles.

**Tech Stack:** Go stdlib backend (SQLite), vanilla ES modules frontend, `node --test` web suite via `make test-web`, `go test ./...`.

**Spec:** `docs/superpowers/specs/2026-12-12-library-view-switcher-design.md`

## Global Constraints

- No external metadata providers: art is local folder art only (spec "Art source").
- One view choice shared by Library and Missing, key `library.view`, values `rows|banners|posters|overview`, default `rows`.
- Every theme token, contrast and focus-ring rule from the UI overhaul applies; no new hard-coded colours (fallback gradients derive hue in oklch from a name hash).
- `prefers-reduced-motion: reduce` skips the card rise transform.
- Tests: `make test-web` (web) and `go test ./...` (backend) must stay green at every commit.

## Review Focus

- Media with no NFO and no art files: every view must render, fallback tile instead of a broken image; the `?list=1` call must not 500.
- Scroll fast past 1,000 cards: no refetch on scroll-back, no unbounded observer, cards must still become visible (observer disconnect on re-render).
- Touch phones: Fetch button on Banners/Posters/Overview cards usable without hover; switcher must not overflow 390px.
- View switch while a fetch queue runs: views re-render but the queue banner/progress is untouched.
- `library.view` holding a stale/invalid value (e.g. after rollback to an older UI): falls back to rows, never a blank screen.

---

### Task 1: Art listing without NFO

**Files:**
- Modify: `src/server_nfo.go` (`handleMediaArt`), test in `src/server_nfo_test.go` (or the existing server test file that covers `/api/media` routes)
- Test: `go test ./...`

**Interfaces:**
- Produces: `GET /api/media/{id}/art?list=1` → `200 {"items":[{"name":"poster.jpg","label":"Poster"},...]}` (same `artItem` JSON as the NFO endpoint's `art` field), `404` only when the media id is unknown. Without `list=1` behaviour is unchanged.

- [ ] **Step 1: failing test** — GET `/api/media/{id}/art?list=1` for a seeded media whose folder contains `poster.jpg` and `fanart.jpg` returns 200 with both names and labels; for a media id that doesn't exist returns 404; for a folder with no images returns 200 with an empty array (not 404).
- [ ] **Step 2: run, verify FAIL** — `go test ./... -run Art`
- [ ] **Step 3: implement** — in `handleMediaArt`, when `r.URL.Query().Get("list") == "1"`: look up the media path (404 if missing), respond `jsonOK` with `map[string]any{"items": discoverArt(path)}` before the image-serving branch.
- [ ] **Step 4: run, verify PASS** — `go test ./...`
- [ ] **Step 5: commit** — `feat(api): list media folder art without requiring an NFO`

### Task 2: View switcher, shared state, Library first

**Files:**
- Create: `src/web/js/components/viewSwitcher.js`
- Modify: `src/web/js/router.js:5` (`HOME`), `src/web/js/router.js:29` (`base` default), `src/web/js/main.js` (nav order), `src/web/js/screens/library.js`, `src/web/js/screens/missing.js` (render toolbar + delegate), `src/web/js/api.js` (settings key passthrough if the settings object is typed), tests under `src/web/js/**/*test.js` matching the existing suite layout
- Test: `make test-web`

**Interfaces:**
- Consumes: existing settings load/save helpers in `api.js` (the ones `screens/settingsAppearance.js` uses).
- Produces: `viewSwitcherHTML(current: string): string` (segmented control, `role="radiogroup"`, four `role="radio"` buttons with `aria-checked`), `bindViewSwitcher(root: HTMLElement, onChange: (view: string) => void): void` (click/keyboard, writes `library.view` via the settings save helper then calls `onChange`), `currentView(): string` reading the cached settings with `rows` for anything invalid. Views constant `VIEWS = ['rows','banners','posters','overview']`.

- [ ] **Step 1: failing tests** — (a) default route with empty hash parses to `{name:'library'}`; (b) `currentView()` returns `rows` when settings lack `library.view` and when the value is `"carousel"`; (c) switching writes the new value and re-renders the screen (existing render spy pattern); (d) nav bar order lists Library before Missing.
- [ ] **Step 2: run, verify FAIL** — `make test-web`
- [ ] **Step 3: implement** — flip `HOME` and the `base` default to `library`; reorder nav; add the component; both screens render `viewSwitcherHTML(currentView())` in their toolbar and, on change, re-render through the view dispatch added in Tasks 3-6 (Task 2 ships with rows-only dispatch: unknown views render rows).
- [ ] **Step 4: run, verify PASS** — `make test-web`
- [ ] **Step 5: commit** — `feat(ui): shared view switcher and Library as the default screen`

### Task 3: Card kit — art cache, fallback tiles, lazy observer

**Files:**
- Create: `src/web/js/screens/views/kit.js`
- Modify: `src/web/css/views.css` (new file)
- Test: `src/web/js/screens/views/kit.test.js`

**Interfaces:**
- Produces: `artURL(mediaId: number, prefer: 'poster'|'backdrop'): Promise<string|null>` (GET `/api/media/{id}/art?list=1`, pick by label — `Backdrop`/`Fanart`/`Background` for backdrop else `Poster`/`Cover`/`Folder`; module-level `Map` cache so scroll-back never refetches; resolves `null` when the list is empty or the request fails), `fallbackTile(name: string): string` (initials markup, hue = `hash(name) % 360` in oklch), `observeLazy(root: HTMLElement): () => void` (one `IntersectionObserver`; on intersection sets `img.src` from `data-src` and adds `is-in`; returns a disconnect function screens call on re-render).
- CSS: `.view-card` grid/flex plumbing, `.view-card img { opacity:0; transform: translateY(8px); } .view-card.is-in img { opacity:1; transform:none; }` with the `@media (prefers-reduced-motion: reduce)` override, aspect-ratio classes `--ar 2/3` and `--ar 5/1`.

- [ ] **Step 1: failing tests** — stub `fetch` and `IntersectionObserver`: `artURL` returns the poster URL for a list with poster+fanart and prefers backdrop when asked; returns `null` on empty list and on fetch rejection; caches (second call = zero extra fetch); `fallbackTile("Cold Case Garden")` contains "CC" and a stable hue for the same name, different for another; `observeLazy` disconnects and stops firing after the returned function runs.
- [ ] **Step 2: run, verify FAIL** — `make test-web`
- [ ] **Step 3: implement** per the signatures above.
- [ ] **Step 4: run, verify PASS** — `make test-web`
- [ ] **Step 5: commit** — `feat(ui): card kit with local art cache, fallback tiles and lazy reveal`

### Task 4: Posters view

**Files:**
- Create: `src/web/js/screens/views/posters.js`
- Modify: `src/web/js/screens/library.js`, `src/web/js/screens/missing.js` (dispatch `posters`), `dev/demo-library.sh` (write a `poster.jpg` into ~a third of fake media folders so the view shows real art and the rest fallback)
- Test: `src/web/js/screens/views/posters.test.js`

**Interfaces:**
- Consumes: kit from Task 3 (`artURL(id,'poster')`, `fallbackTile`, `observeLazy`), `viewSwitcherHTML` from Task 2.
- Produces: `postersHTML(items: Item[], opts: {actions?: 'fetch'}): string` — auto-fill grid, minmax(150px, 1fr), 2:3 cards, name + trailing meta under each, `<a href="#/title/{id}">` wrapping the card; with `opts.actions === 'fetch'` a corner Fetch button (`data-action="title.fetch"`, same handler id Rows uses).

- [ ] **Step 1: failing tests** — grid markup carries one card per item; items whose art resolves late still get `data-src`; missing-screen call includes the corner fetch button and library-screen call does not; clicking a card navigates (existing link assertions).
- [ ] **Step 2: FAIL** → **Step 3: implement** → **Step 4: PASS** (`make test-web`)
- [ ] **Step 5: commit** — `feat(ui): posters view with lazy portrait grid`

### Task 5: Banners view

**Files:**
- Create: `src/web/js/screens/views/banners.js`
- Modify: same dispatch sites; `dev/demo-library.sh` adds `fanart.jpg` to a few folders
- Test: `src/web/js/screens/views/banners.test.js`

**Interfaces:**
- Produces: `bannersHTML(items, opts)` — cards at 5.4:1 (`--ar 5/1` fallback tile when no art and no backdrop), name line under the banner, same corner-fetch contract as Task 4.

- [ ] Steps mirror Task 4 (test asserts backdrop preferred over poster, tile fallback shape, fetch button parity). Commit `feat(ui): banners view with backdrop rows`.

### Task 6: Overview view

**Files:**
- Create: `src/web/js/screens/views/overview.js`
- Modify: same dispatch sites
- Test: `src/web/js/screens/views/overview.test.js`

**Interfaces:**
- Produces: `overviewHTML(items, opts)` — one wide row per item: 2:3 thumb left (fallback tile), name + type + coverage/missing line, added date right-aligned; corner-fetch contract as Task 4. No plot/quality/size columns (spec: fields that don't exist are not invented).

- [ ] Steps mirror Task 4. Commit `feat(ui): overview view with poster-thumb rows`.

### Task 7: Phone, a11y and docs pass

**Files:**
- Modify: `src/web/css/views.css` (≤700px: grid minmax 110px, banners stack name under, switcher wraps), `README.md` (view switcher + Library-first + art source in the UI section), SDD/plan docs as needed
- Test: `make test-web`, then browser verification at 1440 and 390 on the demo library: all four views on both screens, scroll-in effect visible, reduced-motion respected, focus order sane, no horizontal overflow; screenshot evidence.

- [ ] **Step 1:** CSS + README edits; **Step 2:** `make test-web` green; **Step 3:** browser pass with screenshots; **Step 4:** commit `feat(ui): phone and a11y pass for library views`.

---

## Self-review notes

Spec coverage: switcher (T2), art source incl. NFO-free listing (T1), all four views (T2-T6), lazy effect (T3-T6), Library first (T2), fallback tiles (T3), missing parity (T4-T6). Review Focus pins: no-NFO/no-art → T1+T3 tests; refetch/disconnect → T3 test; touch fetch + 390px → T4-T6 tests + T7 browser pass; queue untouched → T7 browser check; stale value → T2 test (b).