# Retry-queue UI tab — design (short)

Date: 2026-12-13 · Status: approved by Rogger in conversation (approach 1 + semantics below)

## Intent

The retry queue (`src/retry.go`, shipped 2026-12-12) records per-file attempt state and re-attempts
failed fetches hourly, but nothing exposes it: a show whose subtitles keep failing looks identical to
one that was never fetched. This adds a **Retry** tab — a window on the queue (what is queued, when
the next attempt is due, why it failed) plus one action: **re-arm for the next sweep**. No immediate
fetch, by explicit decision.

## Goals / non-goals

- Goals: see every file with `has_subtitle=0 AND sub_attempts>0` with attempts / last attempt /
  outcome / next due; terminal files visibly marked; re-arm a file (or all terminal files) so the
  next hourly sweep retries it once more.
- Non-goals: immediate "fetch now" (rejected — a provider in daily-quota cooldown would just fail
  again); never-attempted files (that is the Missing screen's list); per-provider quota display;
  UI for editing the backoff table.
- Anti-goals: duplicating the backoff table in JS; turning the tab into a second Missing screen.

## Constraints

- Server is Go + embedded vanilla-JS web UI (`src/web`, hash router, screens under `js/screens/`).
- Backoff semantics live in `retryBackoff`/`retryDue` (Go). The UI must not reimplement them.
- `files` columns `sub_attempts`, `sub_last_attempt` (RFC3339 UTC), `sub_last_outcome` (`none`/`error`);
  manual subtitle delete already resets them (`handleDeleteSubtitle`).

## Approaches

1. **New endpoint + new screen** (chosen): `GET /api/retry-queue` computes `next_due`/`due`/`terminal`
   server-side via `retryDue`; `POST /api/files/{id}/rearm`; new screen at `#/retry`. Backoff table in
   one place; sweep and UI cannot disagree.
2. Extend `/api/report` with `sub_*` fields: fewer endpoints, but report grows for every consumer and
   JS would duplicate the backoff table to show "next due" — drift risk.
3. Approach 2 plus a per-file status endpoint: strictly more surface, less separation.

## Decisions (Rogger)

- List = queue proper: `has_subtitle=0 AND sub_attempts>0`. Sorted next-due first, terminal at the
  bottom, grouped visually by media (a batch is ~50 rows of one show).
- Columns: media, file, attempts, last attempt (relative), outcome ("nothing found" / "provider
  error"), next due (relative) or terminal badge.
- Re-arm grants **one more attempt, due at the next hourly sweep**: push `sub_last_attempt` back past
  the due line for the file's current attempt count; a terminal (6) file drops to 5 attempts so it
  gets exactly one more chance, then goes terminal again on failure. Per-row button + "re-arm all
  terminal" in the header.
- No immediate fetch anywhere.

## Left to the builder

- Response shape of `/api/retry-queue` and route registration placement (`server_routes.go`).
- Re-arm write: single UPDATE; reject with 409 when the file already has a subtitle.
- Nav tab placement and screen module layout following `screens/missing.js` / `router.js` conventions;
  reuse `utils.js` relative-time formatting if it exists, else add one small helper.
- Refresh: load on mount + manual refresh button (no SSE for v1).
- Tests: Go tests for the endpoint and re-arm (incl. terminal drop-to-5 and 409); JS only where the
  repo already has a test pattern for screens.
