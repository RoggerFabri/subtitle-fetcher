# Polish batch report — view-load-fade (from c90dee1)

## Change 1 — plain "Fetch" everywhere + hover emphasis (commit 7733f0d)

Finished the partial edits (labels + CSS were already applied; tests were not).

- Labels now `Fetch`: hero button (missing.js, running state `Fetching…` kept),
  confirm dialog `confirmLabel` (title "Fetch all missing subtitles?" kept per spec),
  rows list (titleRow.js — series and movie alike), title screen (title.js),
  and the corner/row buttons in posters/banners/overview. titleFiles.js per-file
  button untouched.
- Hover emphasis: `.view-card-fetch` gained `button--primary` in markup plus a
  `box-shadow: 0 2px 6px var(--scrim)` that rides the existing opacity reveal;
  coarse pointers keep it always visible with the same filled look (the media
  query only ever hid it). Rows view: new `.title-row:hover/:focus-within
  .row-fetch` rule fills primary (specificity 0,3,0 beats `.button:hover`, so it
  stays filled under the pointer). Theme tokens only; focus-visible and
  reduced-motion rules untouched.
- Tests: titleRow.test.mjs series assertion `Fetch missing` → `Fetch`; new
  test/web/missing.test.mjs mounts the screen against a stub root and asserts
  the hero label is `Fetch` (and the old string is gone). No other test or
  source string referenced the old labels (the two missing.js comments quoting
  "Fetch all" describe the queue action `missing.fetch-all`, not the button,
  and were left alone).

## Change 2 — season posters count as show posters (commit 6db489c)

- kit.js `artURL`: pick order is now "Poster" → lowest-numbered
  `/^Season (\d+) Poster/` (numeric compare, so Season 2 beats Season 10) →
  null. Backdrop chain is Backdrop → Poster → season fallback → null.
- kit.test.mjs: +3 tests (season01/season02 fixture returns season01; real
  Poster preferred over season for both prefers; backdrop chain ends in the
  season fallback). Existing backdrop/poster/cache tests pass unchanged.

## Change 3 — viewport width (commit b6a33b6)

- tokens.css `--content-max: 1100px` → `1600px`. `p max-width: 70ch` and the
  719px/700px phone rules untouched. `rg` found no test or code asserting
  1100px/content-max beyond the shell's `calc(var(--content-max) + 2 *
  var(--gutter))`, so no test change was needed.

## Validation

- Focused runs while iterating (kit, titleRow, missing): 19/19 pass.
- Full `make test-web` before committing: **151/151 pass, 0 fail**.
- No Go changes; `go test ./...` unaffected (not re-run).

## Concerns

- None blocking. The hero `Fetching…` state and the confirm-dialog title are
  the only surviving old-ish strings, both intentional per spec. The new
  missing.test.mjs stubs `localStorage`/DOM minimally; if the missing screen
  ever grows import-time DOM access the stubs will need extending.