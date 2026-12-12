# Title view: rows card + fetch top and bottom (option C)

Approved in chat 2026-12-12 (Rogger picked C, "with the fetch button on top
too", "same for desktop and mobile").

## Intent

The title sheet/panel is a flat stack of equally weighted headed sections
(File / Matching / Details), with the title-level Fetch button buried at the
bottom of the sheet. The job of this view is: see what files exist, see the
match status, fetch. C keeps the density but groups the facts into one
label-left/value-right card, puts the dots over the art, and makes the
title-level fetch reachable from both the top and a sticky bottom bar.

## Layout (both sheet and panel, all widths)

- Header unchanged: close/back, name, meta line, coverage sentence, caption
  strip.
- Top action: `fetchBar` (the `fetch-title` primary button, hidden when the
  title is complete) moves from "sheet last child / panel header" to directly
  under the header meta in BOTH modes.
- Art: dots overlay the bottom centre of `.tv-art-frame` (absolute, above the
  image, dots only take pointer events). Panel keeps its chevron bar; swipe
  stays bound to the frame.
- One card (`tv-rows`) replaces the headed File/Matching/Details blocks, rows
  label-left / value-right, hairline separators:
  - File: name + its existing per-file actions (Fetch/Choose… or
    Preview/Delete) inline at the right.
  - Matching: IMDb id (link) + Change…/Set IMDb id at the right.
  - Details file: Show NFO / the parsed bits; nfo-retry and TMDB
    backfill buttons stay inline at the right when they apply.
  - Plot: full text (no clamp on desktop; phone keeps existing clamp rules
    if any).
- Series: the season/episode block keeps its own markup below the card;
  Fetch-season buttons stay per season row.
- Sticky bottom bar carrying the same `fetch-title` button: sheet mode pins
  it to the bottom of the scroll (as today's last-child trick, but the button
  now exists twice — top and bar); panel mode pins it to the panel bottom.
  Hidden exactly when `fetchBar` is hidden (status complete).
- No new backend actions; no changes to fetching.js handlers.

## Constraints

- Desktop and mobile share the markup; only widths/breakpoints differ.
- Tap targets stay ≥24px; dots overlay must not cover the swipe area except
  on the dots themselves.
- Reduced-motion rules unchanged; shimmer/reveal kit untouched.
- Tests asserting the old heading markup get updated in the same commit.

## Out of scope

- Row/banner/poster/overview views; settings; missing screen.