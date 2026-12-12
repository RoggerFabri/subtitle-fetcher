# Missing-screen hero: shrink the band

Date: 2026-12-12 · Status: approved by Rogger in conversation
Parent spec: docs/superpowers/specs/2026-12-12-ui-overhaul-design.md ("Missing screen", "Themes")

## Intent and why

The first screen opens with a billboard: the missing count at display scale
(`--fs-hero`, up to 3rem), centered, with the Fetch-all button on its own line
under it, inside a band padded `--s-7` top and bottom. Rogger looked at it in
production and called it "too big banner" / "a bit too aggressive". The action
side is already restrained (confirm dialog, concurrency-2 queue, empty-streak
auto-stop), so this is a look-only change.

## Goals

- The band stops dominating the screen: count at heading scale, button inline,
  padding shrunk; the missing list starts materially higher.
- Keep the letterbox identity (black band + edge bars, yellow subtitle type) so
  all six themes still read as this app.

## Non-goals

- No behaviour change: confirm dialog, queue, progress line, type toggle,
  "Fetch all means all" all stay exactly as they are.
- Not removing the band or moving the count into the list header (loses the
  one place the app states its purpose); not restyling the button beyond
  keeping it primary at normal height.

## Approach

Chosen: shrink the band into a status row. `.missing-hero` becomes a wrapping
flex row (count left, button right); the count drops from `--fs-hero` to
`--fs-25` with a 1px outline instead of 2px; band padding `--s-7`→`--s-4`;
letterbox bars stay 10px. On phones the pair wraps: count line, then
full-width button.

Rejected: delete the band (see non-goals); keep the band and only trim padding
(leaves the shouting type, still aggressive); move the count into the list
header (bigger refactor of missing.js for less gain).

## What changes

- `src/web/css/missing.css`: `.missing-hero` layout + padding; a
  `.missing-hero .subtitle-text` override (size, alignment, 1px outline);
  the `<720px` block updated for the wrapped row.
- No JS, no tokens, no theme files: `.subtitle-text` is used only by the hero
  (missing.js), and the yellow/outline identity lives in tokens it keeps.

## Verification

`make test-web` unchanged and green; browser at 1440 and 390 on the demo
library: band is one quiet row, list starts higher, phone wraps correctly;
the zero-missing state ("Every file has subtitles.") renders as a single row
with no button.
