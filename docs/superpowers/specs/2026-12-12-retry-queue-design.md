# Retry queue — design (2026-12-12)

## Intent

Files where every provider returned no results are silently forgotten today:
nothing records that they were attempted, and nothing ever revisits them.
TODO.md asks for a scheduled re-attempt ("e.g. after 24 h") to cover providers
being temporarily out of stock. This adds durable per-file attempt state and a
backoff-driven retry sweep to the hourly poller.

Queue only. Surfacing the state in the UI (a separate tab, per Rogger) is
out of scope and will be discussed separately once this is done.

## Goals

- Record every failed fetch attempt per file: attempt count, timestamp, coarse outcome.
- Re-attempt on a backoff schedule: 24 h → 3 d → 7 d → 14 d → 30 d, then dormant.
- Never auto-refetch a subtitle the user deleted.
- Make the daily-quota cooldown (dailyBlocker, 2026-12-12) survive across fetch batches.

## Non-goals

- UI surfacing of attempts (separate tab — discuss later).
- Per-provider outcome detail (`error` stays coarse: "some provider erred").
- Resetting attempts when a file is re-ripped/changed.
- Per-file pause/priority, queue stats endpoints, fetch concurrency changes.

## Constraints

- SQLite, no ORM; migrations are idempotent `ALTER … ADD COLUMN … NOT NULL
  DEFAULT` lines in `db.go` (existing pattern, lines 78–85).
- Every fetch path (manual media/season/file, poller, watcher) funnels through
  `fetchSubtitlesForFiles` (`server_fetch.go:41`) — the single recording point.
- `subtitleProvider.FetchSubtitle` returns `bool`; an outcome needs a small
  interface change across the three providers (opensubtitles, subdl, wyzie —
  AGENTS.md lists a `podnapisi.go` stub that does not exist on disk) and
  `fetchWithProviders`.
- The poller runs hourly under the `scanning` CAS; the sweep piggybacks on it —
  no new goroutine or ticker.
- Tests: Go `httptest` + in-memory DB (`newTestDB`), TDD. No web changes, so
  `make test-web` is untouched.

## Approaches

- **A — columns on `files` + poller sweep (picked).** Durable, one table, the
  join stays simple, restarts lose nothing.
- **B — separate `retry_queue` table.** Must be kept in sync with `files`
  (deletes, successes, manual fetches) and joined everywhere; only pays off if
  pause/priority features appear. Dropped as YAGNI.
- **C — in-memory ticker.** Wiped by every restart (watchtower pulls daily) and
  explains nothing afterwards. Dropped.

## Design

1. **Schema** (`db.go`, existing ALTER style):
   - `files.sub_attempts INTEGER NOT NULL DEFAULT 0`
   - `files.sub_last_attempt TEXT NOT NULL DEFAULT ''` — RFC3339 Zulu, compared
     lexically like `added_at`/`library_seen_at`
   - `files.sub_last_outcome TEXT NOT NULL DEFAULT ''` — `''` never attempted,
     `none`, `error`
2. **Outcome.** `FetchSubtitle` returns `(bool, string)`: on failure `error` if
   any provider call errored, else `none`. `fetchWithProviders` aggregates; a
   cooldown-blocked provider counts as `none` (it is not an error), wyzie's 400
   ("No subtitles found") is `none`.
3. **Recording** (`fetchSubtitlesForFiles`, per file after the fetch):
   - success: existing `has_subtitle`/`subtitle_name` update; attempt columns
     untouched (`has_subtitle=1` excludes the file from the sweep)
   - failure: `sub_attempts+1`, `sub_last_attempt=now`, `sub_last_outcome`
4. **Sweep** (poller `runPoll`, after `fetchNewFiles`): SQL prefilter
   `has_subtitle=0 AND sub_attempts>0 AND sub_last_attempt < now-24h`, then the
   exact per-row backoff check in Go — attempts 1–5 due after 24 h / 72 h /
   168 h / 336 h / 720 h, more than 5 dormant until a manual fetch. Eligible
   files grouped by media go through the existing `fetchSubtitlesForFiles` under
   the workers semaphore. Log: `[retry] N file(s) due across M media`.
5. **Manual delete** (`handleDeleteSubtitle`): reset the three columns to 0/''
   so a deleted subtitle is never auto-refetched; a manual Fetch still works and
   re-arms the count on failure.
6. **Manual fetch** always runs regardless of backoff; its failures increment
   attempts like any other (so repeated manual fetches grow the backoff instead
   of creating an endless auto loop).
7. **Provider caching:** the server holds `subdlProvider`/`wyzieProvider`
   instances like `osProvider` (mutex-guarded fields, created in
   `loadProviders`, invalidated on settings save — mirror
   `server_settings.go:177`). This is what lets `dailyBlocker` survive across
   fetch batches; today each batch builds fresh instances and pays one probe
   429 per blocked provider.
8. **Accepted limitation:** a file dormant after 5 failed attempts is only
   re-armed by a manual fetch; a re-rip does not reset it (non-goal).

## Size

Small-to-medium: roughly 200 lines of Go plus tests, one session. No web files.

## Left to the builder

- Test list (TDD, each watched failing first): backoff schedule (pure func),
  outcome aggregation in `fetchWithProviders` (fake providers), recording at the
  chokepoint (in-memory DB), sweep eligibility SQL + Go filter, delete reset,
  provider instance reuse across two `loadProviders` calls, blocked provider
  counts as `none`.
