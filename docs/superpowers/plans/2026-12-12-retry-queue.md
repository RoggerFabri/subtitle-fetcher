# Retry Queue Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record every failed subtitle-fetch attempt per file and re-attempt it on a backoff schedule (24h → 3d → 7d → 14d → 30d, then dormant) from the hourly poller.

**Architecture:** Three new columns on `files` via the existing idempotent ALTER migration. Every fetch path already funnels through `fetchSubtitlesForFiles`, so that goroutine records the outcome. `FetchSubtitle` returns `(bool, string)` so "error" is distinguishable from "none". The poller gains a sweep step after `fetchNewFiles`. subdl/wyzie instances are cached on the server like OS is, so the daily-quota cooldown survives across fetch batches.

**Tech Stack:** Go stdlib + the existing SQLite driver; `go test`; no new dependencies. No `src/web/**` changes (UI deferred to its own tab).

**Spec:** `docs/superpowers/specs/2026-12-12-retry-queue-design.md`

## Global Constraints

- TDD: every behavior test-first, watched failing, then minimal code (repo convention; `make test` runs `go test ./...`).
- Timestamps stored as `time.Now().UTC().Format(time.RFC3339)` (Zulu, lexical compare — same pattern as `added_at`/`library_seen_at`).
- Outcome vocabulary is exactly `""` (never attempted), `"none"`, `"error"`.
- Backoff table exactly: attempt 1 → 24h, 2 → 72h, 3 → 168h, 4 → 336h, 5 → 720h; >5 → dormant.
- Migration lines follow the `db.Exec(ALTER …)` style at `src/db.go:78-85` (errors ignored).
- Commits go through the eval `commit` namespace (`repo="../subtitle-fetcher"`, selecting only the task's files) — never bare `git add`/`git commit`.
- Every task ends with `go test ./...` green, `gofmt -l src/` empty, `go vet ./...` clean.

## Review Focus

- Any writer storing local time or a non-Zulu format breaks the lexical sweep compare → Task 4 test asserts the stored value parses as RFC3339 and ends in `Z`.
- Pre-existing DB rows after the ALTER must read `sub_attempts=0` and never sweep → Task 1 test inserts a row without touching the new columns.
- A cooldown-blocked provider is not a failure: it must count as `none`, not `error` → Task 2 test with `blocker` set.
- Never-attempted files (`sub_attempts=0`) must never enter the sweep → Task 5 test.
- Disabling a provider in settings must drop it from `loadProviders`; saving a new key must swap the cached instance → Task 3 tests.
- Manual delete must fully re-arm (attempts back to 0) so a deleted subtitle is never auto-refetched → Task 1 test.

---

### Task 1: Schema + delete re-arm

**Files:**
- Modify: `src/db.go` (migration block, after line 85)
- Modify: `src/server_fetch.go:224-248` (`handleDeleteSubtitle`, the `UPDATE files` at ~:245)
- Test: `src/retry_test.go` (create)

**Interfaces:**
- Consumes: nothing.
- Produces: `files` columns `sub_attempts INTEGER NOT NULL DEFAULT 0`, `sub_last_attempt TEXT NOT NULL DEFAULT ''`, `sub_last_outcome TEXT NOT NULL DEFAULT ''` — used by Tasks 4–5.

- [ ] **Step 1: Write failing test `TestFilesAttemptColumns`**

`newTestDB` (`src/watcher_test.go:17`) + `insertTestMedia`/`insertTestFile` (`src/server_test.go`) helpers. Assert via `PRAGMA table_info(files)` that the three columns exist, and that a freshly inserted file row reads `0` / `''` / `''`.

- [ ] **Step 2: Run it — verify FAIL**

Run: `go test ./src/ -run TestFilesAttemptColumns -v`
Expected: FAIL, columns missing.

- [ ] **Step 3: Write failing test `TestDeleteSubtitleRearms`**

Temp dir: `<stem>.mkv` + sidecar `<stem>.srt` (what `subtitlePath` detects — check `src/media.go`). Insert media+file, set `sub_attempts=1, sub_last_attempt='2026-12-01T00:00:00Z', sub_last_outcome='none'` by direct UPDATE. Call `handleDeleteSubtitle` with `httptest.NewRequest` + `r.SetPathValue("id", …)` (Go 1.22+). Assert: `.srt` gone from disk, `has_subtitle=0`, and all three columns reset to `0`/`''`/`''`.

- [ ] **Step 4: Run — verify FAIL** (columns unknown to the UPDATE)

- [ ] **Step 5: Implement**

`src/db.go`, three lines after the `added_at` ALTER:

```go
db.Exec(`ALTER TABLE files ADD COLUMN sub_attempts INTEGER NOT NULL DEFAULT 0`)
db.Exec(`ALTER TABLE files ADD COLUMN sub_last_attempt TEXT NOT NULL DEFAULT ''`)
db.Exec(`ALTER TABLE files ADD COLUMN sub_last_outcome TEXT NOT NULL DEFAULT ''`)
```

`handleDeleteSubtitle` UPDATE becomes:

```go
s.db.Exec(`UPDATE files SET has_subtitle=0, subtitle_name='', sub_attempts=0, sub_last_attempt='', sub_last_outcome='' WHERE id=?`, id)
```

- [ ] **Step 6: Run both tests + `go test ./...` — verify PASS**

- [ ] **Step 7: Commit** — `feat(db): per-file subtitle attempt columns; delete re-arms` (files: db.go, server_fetch.go, retry_test.go)

### Task 2: Outcome interface

**Files:**
- Modify: `src/fetch.go:24-45` (interface + `fetchWithProviders`)
- Modify: `src/opensubtitles.go:444`, `src/subdl.go:42`, `src/wyzie.go:33` (`FetchSubtitle`)
- Modify: `src/server_fetch.go:101` (call site; `success, _ :=` until Task 4)
- Test: `src/fetch_test.go` (create), `src/provider_outcome_test.go` (create)

**Interfaces:**
- Consumes: nothing.
- Produces: `FetchSubtitle(videoPath, show string, keywords []string, imdbID, mediaType string, printMu *sync.Mutex) (bool, string)`; `fetchWithProviders(...) (bool, string)`. Outcome strings: `"none"`, `"error"`.

`fetchWithProviders` body (exact):

```go
func fetchWithProviders(videoPath, show string, keywords []string, imdbID, mediaType string, providers []subtitleProvider, printMu *sync.Mutex) (bool, string) {
	sawError := false
	for _, p := range providers {
		ok, outcome := p.FetchSubtitle(videoPath, show, keywords, imdbID, mediaType, printMu)
		if ok {
			return true, ""
		}
		if outcome == "error" {
			sawError = true
		}
	}
	if sawError {
		return false, "error"
	}
	return false, "none"
}
```

Per-provider outcome mapping (each `FetchSubtitle`):
- success path (the `flush(true)` / `return true`): `(true, "")`
- the error branch that prints `[provider] error: %v` (subdl ~`:143`, wyzie ~`:62`, OS's equivalent `err != nil` branch after the strategy loop): `(false, "error")`
- the zero-result branch (`No subtitles found.`): `(false, "none")`
- early guards (`wyzie` imdbID=="" and series-without-SE `return false`): `(false, "none")`

- [ ] **Step 1: Write failing test `TestFetchWithProvidersOutcome`**

Fake `subtitleProvider` (struct with canned `(bool, string)` results). Cases: all-`none` → `(false,"none")`; one `error` among `none` → `(false,"error")`; success second → `(true,"")` and later providers not called.

- [ ] **Step 2: Run — verify FAIL** (compile: interface still `bool`)

- [ ] **Step 3: Write failing tests `TestSubdlOutcome` / `TestWyzieOutcome`**

httptest server as `base` (field from the cooldown commit). subdl: 500 → `(false,"error")`; 200 `{"status":true,"subtitles":[]}` → `(false,"none")`; `blocker.set(now+1h)` → `(false,"none")` with **0** HTTP hits. wyzie: 500 → `(false,"error")`; 400 → `(false,"none")`; blocked → `(false,"none")`, 0 hits. Video path stem `Show S04E28.mkv`; `mediaType "series"`, imdbID `"0426769"`.

- [ ] **Step 4: Run — verify FAIL**

- [ ] **Step 5: Implement** — interface + exact body above; three providers per the mapping; OS not httptest-tested (`apiBase` is a const; its plumbing is compile-checked and covered by the aggregation fakes). Call site: `success, _ := fetchWithProviders(…)`.

- [ ] **Step 6: Run tests + `go test ./...` — verify PASS**

- [ ] **Step 7: Commit** — `feat(providers): FetchSubtitle reports none/error outcome`

### Task 3: Provider instance caching

**Files:**
- Modify: `src/server.go:59-60` (fields), `src/server_health.go:196-203` (`loadProviders` subdl/wyzie cases), `src/server_settings.go:184-192` (subdl/wyzie settings cases), and the site at `src/server.go:124-129` that nils `osProvider` (mirror for the new caches)
- Test: `src/provider_cache_test.go` (create)

**Interfaces:**
- Consumes: provider structs from Task 2.
- Produces: server fields `subdlProv *subdlProvider`, `wyzieProv *wyzieProvider`, guarded by a new `provMu sync.Mutex`; `loadProviders` returns the cached instance when non-nil; a settings save carrying a changed `subdl`/`wyzie` `api_key` nils that cache.

- [ ] **Step 1: Write failing test `TestLoadProvidersCachesKeyedProviders`**

`newTestServer` + `setSetting` rows: `subdl_api_key`, `wyzie_api_key`, provider order `subdl,wyzie` (use the `setting*` constants). Two `loadProviders()` calls → identical pointers for both. Set `subdl_enabled=0` → next call drops subdl. POST the settings handler with `{"subdl":{"api_key":"new"}}` (route shape from `src/server_settings.go`) → next call returns a *different* subdl pointer, wyzie's unchanged.

- [ ] **Step 2: Run — verify FAIL** (fresh instances each call)

- [ ] **Step 3: Implement** — fields + `provMu`; get-or-create in `loadProviders`; in the settings handler mirror the `osChanged` pattern with `subdlChanged`/`wyzieChanged` flags nil-ing under `provMu`; mirror the `server.go:124-129` site.

- [ ] **Step 4: Run tests + `go test ./...` — verify PASS**

- [ ] **Step 5: Commit** — `feat(server): cache subdl/wyzie instances so the quota cooldown survives batches`

### Task 4: Recording at the chokepoint

**Files:**
- Modify: `src/server_fetch.go:101-114` (goroutine result handling)
- Test: `src/retry_test.go` (append)

**Interfaces:**
- Consumes: Tasks 1–3 (columns; outcome; injectable cached instance).
- Produces: a failed fetch increments `sub_attempts`, sets `sub_last_attempt` (Zulu) and `sub_last_outcome` on the `files` row. Success leaves the three columns untouched.

- [ ] **Step 1: Write failing test `TestFailedFetchRecordsAttempt`**

Server + DB; insert media + file (`has_subtitle=0`); set `imdb_id` on the media row (empty would make `fetchSubtitlesForFiles` call `discoverIMDBID` → live network in tests). Settings: order `subdl` + `subdl_api_key`; pre-seed `s.subdlProv = &subdlProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}` (Task 3 cache) with srv answering 500. `s.fetchSubtitlesForFiles([]apiFile{f}, media)` → row: `sub_attempts=1`, `sub_last_outcome="error"`, `sub_last_attempt` parses as RFC3339 and ends `Z`. Run again → `sub_attempts=2`. Switch srv to 200-empty → outcome `"none"`.

- [ ] **Step 2: Run — verify FAIL** (nothing recorded)

- [ ] **Step 3: Implement** — capture `success, outcome :=` at `:101`; in the `failed++` branch:

```go
s.db.Exec(`UPDATE files SET sub_attempts=sub_attempts+1, sub_last_attempt=?, sub_last_outcome=? WHERE id=?`,
	time.Now().UTC().Format(time.RFC3339), outcome, file.ID)
```

- [ ] **Step 4: Run tests + `go test ./...` — verify PASS**

- [ ] **Step 5: Commit** — `feat(fetch): record failed attempts per file`

### Task 5: Backoff sweep

**Files:**
- Create: `src/retry.go` — `retryBackoff`, `retryDue`, `(*server).sweepRetryable`
- Modify: `src/poller.go` (`runPoll`, after `p.fetchNewFiles(knownPaths)`)
- Test: `src/retry_test.go` (append)

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces:

```go
func retryBackoff(attempts int) (time.Duration, bool)          // 1..5 → 24/72/168/336/720h; else (0, false)
func retryDue(last time.Time, attempts int, now time.Time) bool // now.Sub(last) >= backoff
func (s *server) sweepRetryable(now time.Time)                   // logs "[retry] N file(s) due across M media" when N > 0
```

`sweepRetryable`: SQL prefilter `f.has_subtitle=0 AND f.sub_attempts>0 AND f.sub_last_attempt<>'' AND f.sub_last_attempt < ?` (cutoff = now−24h, Zulu), joined with `media`; exact `retryDue` per row in Go; group eligible files by media; `fetchSubtitlesForFiles` per media (its internal semaphore bounds workers); one log line.

- [ ] **Step 1: Write failing tests `TestRetryBackoff` / `TestRetryDue`** — the exact table above; boundary `now-25h` due vs `now-23h` not (attempts=1); attempts 6 never due; attempts 0 never due.

- [ ] **Step 2: Run — verify FAIL** (undefined)

- [ ] **Step 3: Write failing test `TestSweepRetryableEligibility`**

Rows: due (attempts=1, last=48h ago) / fresh (attempts=1, last=1h) / dormant (attempts=6, last=48h) / has_subtitle=1 (attempts=1, last=48h). Media row carries `imdb_id` (no `discoverIMDBID` network call). Cached subdl srv returns 200-empty with a hit counter. `s.sweepRetryable(now)` → only the due row fetched (attempts→2, outcome `none`); others untouched; HTTP hits == 1. Second sweep immediately → no new hits (backoff).

- [ ] **Step 4: Run — verify FAIL**

- [ ] **Step 5: Implement** `src/retry.go` + poller hook `p.s.sweepRetryable(time.Now())` after `fetchNewFiles`, guarded by `p.s.ctx.Err() != nil`.

- [ ] **Step 6: Run tests + `go test ./...` — verify PASS**

- [ ] **Step 7: Commit** — `feat(poller): retry sweep with 24h→30d backoff`

### Task 6: Docs + TODO

**Files:**
- Modify: `AGENTS.md` — provider interface block (new `FetchSubtitle` signature), file table (`retry.go` line; delete the stale `podnapisi.go` line), a retry-queue paragraph under Rate limiting or a new "Retry queue" section
- Modify: `TODO.md` — mark **Retry queue** `[x]` (2026-12-12); leave **Per-file fetch status** open (data now exists; UI pending)

- [ ] **Step 1: Edit both files** (no code)
- [ ] **Step 2: `make test` green** (no behavior change)
- [ ] **Step 3: Commit** — `docs: retry queue in AGENTS.md; TODO retry-queue done`
