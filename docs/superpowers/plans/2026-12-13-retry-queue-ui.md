# Retry-queue UI tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Retry tab showing the per-file retry queue (attempts, last attempt, outcome, next due, terminal) with a per-row and bulk re-arm for the next hourly sweep.

**Architecture:** Two new Go endpoints compute the queue server-side (`GET /api/retry-queue`, `POST /api/files/{id}/rearm`) so `retryBackoff`/`retryDue` stay the single source of truth; a vanilla-JS screen at `#/retry` renders it, with the list grouping/sorting as a pure module covered by `node --test`.

**Tech Stack:** Go (net/http, SQLite via `s.db`), embedded vanilla-JS ESM web UI, `node --test` for web logic.

**Spec:** `docs/superpowers/specs/2026-12-13-retry-queue-ui-design.md`

## Global Constraints

- Timestamps on the wire are RFC3339 UTC (`time.RFC3339`, ends `Z`), matching `sub_last_attempt` and the report's fixed-format convention.
- The backoff table exists only in Go (`src/retry.go`). No JS copy.
- No immediate fetch: re-arm only makes a file due for the next `sweepRetryable`.
- Outcome labels: `none` → "nothing found", `error` → "provider error".
- Follow existing patterns: handlers in their own `src/server_*.go` file registered in `src/server_routes.go`; screens under `src/web/js/screens/`; pure web logic in a model module tested from `test/web/`.

## Review Focus

- Re-arm racing a successful fetch (subtitle appeared between render and click): handler must 409, UI must surface it. → pinned in Task 1 (409 test) and Task 3 (toast on non-OK).
- Re-arm of a terminal (6-attempt) file grants exactly one more attempt, then terminal again. → Task 1 test asserts attempts 6→5 on re-arm and the sweep recording test shape covers the climb back.
- Empty queue: endpoint returns `{"items":[]}`, screen shows an empty state, not a broken table. → Task 1 (empty test) + Task 3 (empty-state render test).
- Unparseable `sub_last_attempt` (corrupt row): row must not crash or sort weirdly — skip it. → Task 1 test.
- Mobile tabbar gains a 4th tab: existing `.tabbar` CSS must not squash it. → Task 3 check step against `src/web/css`.

---

### Task 1: Queue endpoint + re-arm

**Files:**
- Create: `src/server_retry.go`
- Modify: `src/server_routes.go` (register both routes next to `GET /api/report`)
- Test: `src/server_retry_test.go` (create)

**Interfaces:**
- Consumes: `retryBackoff(attempts int) (time.Duration, bool)`, `retryDue(last time.Time, attempts int, now time.Time) bool` (`src/retry.go`); `jsonOK(w, v)`, `jsonError(w, msg, code)` (`src/server_helpers.go`); `onlyFileID`, `insertTestMedia`, `insertTestFile`, `newTestServer` (test helpers).
- Produces:
  - `type retryQueueItem struct` with JSON: `id`, `media_id`, `media_name`, `media_type`, `file` (base name), `season`, `episode` (`*int`), `attempts`, `last_attempt`, `outcome`, `next_due` (`string`, `null` when terminal), `due` (bool), `terminal` (bool).
  - `GET /api/retry-queue` → `jsonOK` `{"items": [...]}`; items sorted `next_due` ascending with terminal (`next_due == nil`) last, each group stable by `id`; rows with `has_subtitle=0 AND sub_attempts>0` only; unparseable `sub_last_attempt` skipped.
  - `POST /api/files/{id}/rearm` → 404 unknown id, 409 when `has_subtitle=1`, else 200 `{"ok":true,"attempts":N}`. Write: `n := min(attempts, 5)`; `UPDATE files SET sub_attempts=?, sub_last_attempt=?, sub_last_outcome='' WHERE id=?` with `sub_last_attempt = now − retryBackoff(n) − 1min` (RFC3339 UTC), so the next sweep picks it up; terminal 6 → 5.

- [ ] **Step 1: Write failing tests** in `src/server_retry_test.go`:
  - `TestRetryQueueEndpoint`: three files on two media (attempts 1/24h-old, 6/48h-old terminal, 1/1h-old fresh-not-due) + one `has_subtitle=1`; GET via `httptest.NewRequest("GET", "/api/retry-queue", nil)` against `s.routes()`; assert order (due first by next_due, terminal last), `due`/`terminal` flags, `next_due` parses RFC3339 and ends `Z`, fresh row absent (not due is fine to include — include it with `due:false`; terminal `next_due` null), has-subtitle row absent. Also one row with `sub_last_attempt='garbage'` is skipped.
  - `TestRearmFile`: attempts=2 row → re-arm → attempts still 2, `sub_last_attempt` = now−72h−1min (within 1 min tolerance), outcome `''`; attempts=6 row → re-arm → attempts 5; `has_subtitle=1` row → 409; unknown id → 404.
- [ ] **Step 2: Run — verify FAIL** (404 from mux / undefined handler)
- [ ] **Step 3: Implement** `src/server_retry.go`: `handleRetryQueue` (query joined media, compute in Go with `time.Now()`, sort), `handleRearmFile` (`r.PathValue("id")`, `strconv.ParseInt`, SELECT state, UPDATE per above). Register in `server_routes.go`.
- [ ] **Step 4: Run tests + `go test ./...` — PASS**
- [ ] **Step 5: Commit** — `feat(server): retry-queue endpoint and re-arm`

### Task 2: Queue model (pure JS)

**Files:**
- Create: `src/web/js/screens/retryModel.js`
- Test: `test/web/retryModel.test.mjs`

**Interfaces:**
- Consumes: item shape from Task 1.
- Produces: `sortRetryItems(items)` → new array, `next_due` ascending, `null` last, stable; `groupByMedia(items)` → `[{ media_id, media_name, files: [...] }]` in first-appearance order; `outcomeLabel(o)` → `"nothing found"` | `"provider error"`.

- [ ] **Step 1: Write failing tests** — sort puts due before terminal and orders by `next_due`; group preserves order and merges rows of one media; labels for `none`/`error`/unknown.
- [ ] **Step 2: Run `make test-web` — FAIL** (module missing)
- [ ] **Step 3: Implement** the three functions (plain array ops, no DOM).
- [ ] **Step 4: Run `make test-web` — PASS**
- [ ] **Step 5: Commit** — `feat(web): retry-queue list model`

### Task 3: Retry screen + nav wiring

**Files:**
- Create: `src/web/js/screens/retry.js`
- Modify: `src/web/js/api.js` (`apiGetRetryQueue()`, `apiRearmFile(id)`), `src/web/js/router.js` (`case 'retry'`), `src/web/js/main.js` (`SCREENS`, `TITLES`), `src/web/index.html` (nav link + tabbar tab, `data-route="retry"`), `src/web/css` (tabbar columns if 3-up fixed)
- Test: `test/web/nav.test.mjs` only if it pins the tab set (check first); empty-state render pinned in `test/web/retryModel.test.mjs` if a render helper exists — else covered by Task 1 empty test + manual check

**Interfaces:**
- Consumes: Task 1 endpoints, Task 2 model, `utils.js` `esc/toast/setBusy`, `router.js` `navigate`.
- Produces: screen module `{ mount(root), unmount() }` like `screens/missing.js`; nav entry "Retry" with count badge optional — skip badge for v1.

- [ ] **Step 1: Wire route + nav + api functions** (no tests unless nav.test pins tabs)
- [ ] **Step 2: Implement `screens/retry.js`**: on mount `apiGetRetryQueue` → `groupByMedia(sortRetryItems(items))` → table per media group (media header row, file rows: file, attempts, last (relative), outcome label, next due relative or "terminal" badge, Re-arm button); header "re-arm all terminal" enabled only when terminal rows exist; re-arm POST → refresh list, `toast` on error; empty state line when no items; manual Refresh button. Relative times: add `relTime(rfc3339)` helper to `utils.js` (or reuse if one exists — check first) with `utils.test.mjs` coverage.
- [ ] **Step 3: `make test-web` + `go test ./...` — PASS**; open the UI locally (`make serve` against a scratch `DB_PATH`) and eyeball desktop + 390px width.
- [ ] **Step 4: Commit** — `feat(web): Retry tab with re-arm`

### Task 4: Docs

**Files:**
- Modify: `AGENTS.md` (route table + file table: `server_retry.go`, `screens/retry.js`, `screens/retryModel.js`), `TODO.md` (mark **Per-file fetch status** `[x]` — the tab surfaces attempts/last/outcome)

- [ ] **Step 1: Edit both files**
- [ ] **Step 2: `make test` green**
- [ ] **Step 3: Commit** — `docs: retry tab in AGENTS.md; TODO per-file status done`
