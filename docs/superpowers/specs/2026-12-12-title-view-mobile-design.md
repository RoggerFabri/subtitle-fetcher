# Title view mobile rework + shimmer performance

Date: 2026-12-12 · Status: approved in chat (Rogger)

## Intent

Two complaints on the phone (sheet mode, ≤719px) and one regression from the
shimmer commit:

1. The Title view's top is convoluted: back button and name on separate beats,
   then meta, coverage sentence, caption strip, Fetch, then three big headed
   sections — five vertical stops before anything actionable, poster last.
2. The Details art (NFO images) can only be paged with chevrons; on touch
   there is no swipe.
3. The art-slot shimmer (61a8f13) animates on every pending card at once —
   1,145 cards in the demo library — and scrolling stutters.

## Goals

- Mobile Title view: one compact header (back + name, meta as a single dim
  line with the caption strip inline), tighter sections, Fetch as a sticky
  bottom bar in sheet mode.
- Art frame: horizontal touch swipe pages images; chevrons become dot
  indicators on mobile, stay on desktop.
- Shimmer only animates on cards whose image has actually started loading
  (visible), so at most a few dozen animations run at once.

## Non-goals

- Desktop panel layout unchanged.
- No accordion/collapsible sections; no art-first reorder.
- No new dependencies; swipe is hand-rolled touch listeners.

## Constraints

- Existing reveal/lazy machinery (kit.js observeLazy, .is-in) must keep
  working; the shimmer gate hooks into it, not beside it.
- prefers-reduced-motion global rule must still flatten the shimmer.
- One qwen agent at a time (Rogger's standing rule).

## Approaches

- Shimmer: (a) gate on visible/loading cards via a class added by the existing
  IntersectionObserver — picked; (b) `content-visibility: auto` on cards —
  rejected, changes scroll behavior and reveal timing; (c) drop shimmer —
  rejected, it is the feature being asked for.
- Header: (a) compact single header + sticky bottom Fetch — picked; (b) keep
  header, only shrink type — rejected, the beats remain; (c) sticky top action
  bar — rejected, wastes the top where the complaint is.
- Swipe: (a) touchstart/touchend on .tv-art-frame, horizontal threshold 40px —
  picked; (b) scroll-snap carousel of all images — rejected, loads every art
  image eagerly and changes desktop too.

## Mobile layout (sketch, ≤719px)

```
‹ Archive (2020)
  Movie · 1/1 files with subs ▂▂▂          (dim line, strip inline)
[sticky bottom bar]              [Fetch]
── Files ─────────────────────────────
  Archive.2020…mp4 · .srt   [Preview][Delete]
── Matching ──────────────────────────
  tt66882604  [Change…]
── Details ───────────────────────────
  ⟨ poster, swipe ⟷ · dots ⟩
```

## What's left to the builder

- Exact CSS hooks for the sticky bar inside the sheet's scroll host.
- Dot markup/handler for art paging (absolute index, not step).
- Removing `is-loading` when the image reveals.