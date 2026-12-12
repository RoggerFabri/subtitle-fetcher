# Queue progress polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the fetch-all queue legible at a glance: how many subtitles landed so far, which titles are in flight right now, and which are still queued.

**Architecture:** `queue.js` is pure logic (no DOM) and already emits `onProgress({done,total,downloaded,running})`; extend the payload with `activeIds`. `missing.js` renders rows and already re-renders + re-applies busy state on every progress event, so it just consumes the new fields. `status.js` renders the top-bar line unchanged.

**Tech Stack:** vanilla ES modules, `node:test` for web units (`make test-web`), Go untouched.

**Spec:** this session's user request (queue/fetch progress surface); empty states already shipped, out of scope.

## Global Constraints

- Branch `queue-progress` in worktree `.worktrees/queue-progress`, off `main`.
- No new dependencies; no Go changes.
- Every task ends green: `make test-web` (all tests, currently 151) and committed.
- Model: Qwen only, one agent at a time.

## Review Focus

- A queue where every title comes back empty must still show `0 subtitles` and the existing auto-stop toast — the count line must not vanish or divide by zero (Task 1).
- Titles fetched by hand while the queue runs must not corrupt the queued/in-flight marks — marks come from the queue's own id list only (both tasks).
- Stop pressed mid-run: `activeIds` shrinks to zero, queued marks clear on the final re-render (Task 1).

---

### Task 1: Queue exposes in-flight ids + status line counts subtitles

**Files:**
- Modify: `src/web/js/queue.js`
- Modify: `src/web/js/screens/missing.js` (`renderQueueStatus`, ~line 66-80)
- Test: `test/web/queue.test.mjs`

**Interfaces:**
- Produces: `onProgress({ done, total, downloaded, running, activeIds, doneIds })` where `activeIds: number[]` — ids whose `run()` promise is currently pending — and `doneIds: number[]` — ids whose `run()` settled. Order is NOT guaranteed (concurrency 2 completes out of order), so consumers must use the sets, never positions. Also `queueStatusText(done, total, downloaded) -> string` (pure, exported from `queue.js`), used by Task 1's status line.

- [ ] **Step 1: Failing tests in `test/web/queue.test.mjs`**
  - `progress carries doneIds and activeIds`: concurrency 2 over 4 ids, each `run` awaits a tick; record every `onProgress` payload. Assert each `activeIds` ⊆ ids with max length 2, each `doneIds` ⊆ ids and grows by exactly one per event, `doneIds ∩ activeIds` always empty, and the final event has `doneIds` length 4 and empty `activeIds`.
  - `queueStatusText`: `"Fetching 3 of 10 titles · 7 subtitles so far"` for `(3,10,7)`; `"Fetching 10 of 10 titles"` for `(10,10,0)`; `"Fetching 0 of 4 titles"` for `(0,4,0)` (no `·` segment when downloaded is 0).
- [ ] **Step 2: Run `node --test test/web/queue.test.mjs` — new tests FAIL.**
- [ ] **Step 3: Implement in `queue.js`:** track `const active = new Set()` and a `doneIds` Set; add id to `active` before `await run(...)`, move it to `doneIds` in `finally`; include `activeIds: [...active]` and `doneIds: [...doneIds]` in every `onProgress` call. Add `export function queueStatusText(done, total, downloaded)` returning the strings pinned above.
- [ ] **Step 4: In `missing.js` `renderQueueStatus`:** use `queueStatusText(progress.done, progress.total, progress.downloaded)` for `text` (store `downloaded` in the progress object from `onProgress`), keep progress bar + Stop action as-is.
- [ ] **Step 5: `make test-web` green; commit `web: queue reports in-flight ids and subtitle count`**

### Task 2: In-flight and queued marks on Missing rows/cards

**Files:**
- Modify: `src/web/js/screens/missing.js` (row/card HTML + `update()` path; store `activeIds`/`doneIds` from `onProgress` alongside `progress`)
- Modify: `src/web/css/library.css` (or `views.css` where `.title-row`/`.view-card` styles live)
- Test: `test/web/missing.test.mjs` (extend existing pure-markup tests; if the screen HTML builder is not exported, export a pure `marksFor(ids, done, activeIds) -> {queued:Set, active:Set}` helper from `missing.js` and test that instead)

**Interfaces:**
- Consumes: `activeIds` + `doneIds` from Task 1's `onProgress`; the queue's full `ids` array.
- Produces: `marksFor(ids, doneIds, activeIds) -> { queued: Set<number>, active: Set<number> }` — pure; set membership only, no positional assumption (out-of-order completion is normal).

- [ ] **Step 1: Failing tests in `test/web/missing.test.mjs`:** `marksFor([1,2,3,4], [1], [2])` → `{queued:{3,4}, active:{2}}`; `marksFor([1,2], [1,2], [])` → both empty; `marksFor([5,6], [], [5,6])` → `active:{5,6}`, `queued` empty.
- [ ] **Step 2: Run the file — FAIL.**
- [ ] **Step 3: Implement `marksFor` + render:** in the row/card template add class `is-fetching` when `active.has(id)` and `is-queued` when `queued.has(id)`; re-render already happens on each progress event via `update()`. CSS: subtle pulse on the in-flight row/card — `.title-row.is-fetching, .view-card.is-fetching { animation: rowPulse 1.2s ease-in-out infinite; }` with `@keyframes rowPulse` opacity 1 → 0.75 → 1, honoring the existing `prefers-reduced-motion` pattern in base.css; `.title-row.is-queued, .view-card.is-queued { opacity: 0.6; }`. The per-button `is-busy` spinner stays as-is.
- [ ] **Step 4: `make test-web` green; commit `web: mark in-flight and queued titles during fetch-all`**

### Finish (controller, not a subagent)

- Whole-branch review (Qwen reviewer), then browser check on a demo library: start Fetch all on Missing, confirm the status line counts, in-flight pulse and queued dimming, Stop clearing marks. Merge → push → deploy via the Dockhand compose stack (`compose pull && up -d`), never ad-hoc `docker run`.
