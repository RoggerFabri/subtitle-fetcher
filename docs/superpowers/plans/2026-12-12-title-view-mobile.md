# Title view mobile + shimmer performance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Title view usable on a phone (compact header, sticky Fetch, swipeable art) and stop the art-slot shimmer from stuttering scrolling.

**Architecture:** All changes are in the existing vanilla-JS web UI (`src/web/js`, `src/web/css`); no new deps. The shimmer gate hooks the existing IntersectionObserver in `kit.js observeLazy` instead of adding a second one. Mobile rules live in `@media (max-width: 719px)` blocks so the desktop panel never changes.

**Tech Stack:** ES modules, node:test web suite (`make test-web`), Go embed server (no change needed), plain CSS.

**Spec:** `docs/superpowers/specs/2026-12-12-title-view-mobile-design.md`

## Global Constraints

- One qwen agent at a time (Rogger's standing rule).
- Desktop (≥720px) layout and behavior must not change.
- The global `prefers-reduced-motion` rule (base.css) keeps flattening every animation; never re-declare animations there.
- Colors only from tokens in `tokens.css`; no hard-coded hex.
- `make test-web` must stay green (156 passing today).

## Review Focus

- Off-screen pending cards must not animate: a 1,000-title library scrolls without stutter (pinned in Task 1 by the class gate).
- Swipe must not fight vertical scrolling: only horizontal-dominant gestures page art (pinned in Task 3).
- Sticky Fetch bar must not cover the last section when scrolled to the end (pinned in Task 2).
- Reopen of a second title must reset `artIndex` and not carry swipe listeners from the previous figure (pinned in Task 3).
- Art-less titles keep the fallback tile with no shimmer (pinned in Task 1).

---

### Task 1: Gate the shimmer to loading cards

**Files:**
- Modify: `src/web/js/screens/views/kit.js` (observeLazy callback, ~lines 75-100)
- Modify: `src/web/css/views.css:23-46` (the `art-shimmer` block from 61a8f13)
- Test: none new (DOM behavior); `make test-web` stays the gate

**Interfaces:**
- Consumes: nothing new.
- Produces: card class `is-loading` (added when `img.src` is set by the observer, removed when `is-in` is added); CSS selector `.view-card.is-loading:not(.is-in) .view-card-media::after` is the only shimmer.

- [ ] **Step 1: Add the `is-loading` class in `observeLazy`**

In the observer callback, after `img.src = src`, do
`card.classList.add('is-loading')`; in the load/reveal path where `is-in` is
added, also `card.classList.remove('is-loading')`. Keep the existing
`isConnected` guards.

- [ ] **Step 2: Gate the CSS**

Replace the unconditional `.view-card-media::after` block so the base rule is
`content: none`, and the shimmer (gradient, `art-shimmer` animation,
`translateX` keyframes) lives under
`.view-card.is-loading:not(.is-in) .view-card-media::after`. Drop the
`:has(.view-card-tile)` clause (a tile never carries `is-loading`).

- [ ] **Step 3: Run the web suite**

Run: `make test-web 2>&1 | rg 'pass|fail' | tail -2`
Expected: `pass 156`, `fail 0`.

- [ ] **Step 4: Commit**

```bash
git add src/web/js/screens/views/kit.js src/web/css/views.css
git commit -m "web: shimmer only on cards whose art is loading"
```

### Task 2: Mobile header, sections and sticky Fetch

**Files:**
- Modify: `src/web/js/screens/title.js` (headHTML ~lines 68-88)
- Modify: `src/web/css/title.css` (add a `@media (max-width: 719px)` block; extend existing sheet rules)

**Interfaces:**
- Consumes: existing `headHTML(m, isSeries, files, fresh)`, `.tv-head`, `.tv-meta`, `.tv-coverage`, `.tv-strip`, `.tv-head-actions`.
- Produces: markup unchanged in structure; mobile CSS only, plus sheet-mode sticky bar. Desktop identical.

- [ ] **Step 1: Mobile header compaction (CSS)**

In `@media (max-width: 719px)`: shrink `.tv-name`; make `.tv-meta`,
`.tv-coverage` and `.tv-strip` inline (`display: inline` / `inline-flex`) so
kind · coverage · strip read as one dim line under the name; tighten `.tv-section`
gaps (`--s-3` → `--s-2` between heading and body).

- [ ] **Step 2: Sticky Fetch in sheet mode**

`.tv-head-actions` inside `#title-sheet .title-view`:
`position: sticky; bottom: 0;` with the sheet background
(`var(--auditorium)`) and top hairline `1px solid var(--aisle)`, padding
`var(--s-2) 0`, `margin-top: auto` not needed. Verify the bar does not cover
the last section at full scroll (add `padding-bottom` equal to bar height on
`.title-view` in sheet mode).

- [ ] **Step 3: File rows collapse (CSS)**

In the mobile block, render each file row as one line: filename ellipsized
(`min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`
on the name span) with the `.srt` suffix and Preview/Delete right-aligned.
Inspect `fileStrip` markup in `src/web/js/components/captionStrip.js` first
and target its existing classes; do not change the component.

- [ ] **Step 4: Run the web suite**

Run: `make test-web 2>&1 | rg 'pass|fail' | tail -2`
Expected: `pass 156`, `fail 0`.

- [ ] **Step 5: Commit**

```bash
git add src/web/js/screens/title.js src/web/css/title.css
git commit -m "web: compact mobile title header with sticky fetch"
```

### Task 3: Art swipe + dot paging on touch

**Files:**
- Modify: `src/web/js/screens/titleDetails.js` (artHTML ~lines 23-42)
- Modify: `src/web/js/screens/title.js` (art handler ~line 230; figure refresh ~lines 232-240; action registration)
- Modify: `src/web/css/title.css` (dots vs bar at 719px)

**Interfaces:**
- Consumes: `state`-free re-render helper already used by `title.art` (replaces `figure.outerHTML` then re-binds image load handlers).
- Produces: `artHTML(id, art, index)` also emits `<div class="tv-art-dots">` with one `<button class="tv-art-dot" data-action="title.art-go" data-index="N">` per image when `art.length > 1`; action `title.art-go` sets `artIndex = Number(dataset.index)` and re-renders via the same path as `title.art`.

- [ ] **Step 1: Dots in `artHTML`**

Add the dots div after the frame, kept in the DOM alongside `.tv-art-bar`
(CSS chooses which shows). Dots are `<button>`s with `aria-label="Image N"`,
`aria-current="true"` on the active one.

- [ ] **Step 2: `title.art-go` handler**

Register next to the existing `title.art` action in `title.js`: set
`artIndex` from `data-index`, then run the same figure replacement +
re-bind code the `title.art` handler uses (extract that body into a local
`rerenderArt(el)` if it is duplicated).

- [ ] **Step 3: Touch swipe on the frame**

Where the figure is bound (the refresh code that loops `.tv-art-img`), attach
`touchstart`/`touchend` on `.tv-art-frame`: record `clientX/Y` at start; on end
fire `title.art` step `±1` only when `|dx| > 40 && |dx| > |dy| * 1.5`. Remove
listeners with the view's `offs` teardown so a reopened title never keeps them.

- [ ] **Step 4: CSS: dots on touch layouts, bar on pointer**

`@media (max-width: 719px)`: `.tv-art-bar { display: none }`, dots visible as
8px round buttons (`var(--aisle)`, active `var(--caption)`); desktop: dots
`display: none`.

- [ ] **Step 5: Run the web suite**

Run: `make test-web 2>&1 | rg 'pass|fail' | tail -2`
Expected: `pass 156`, `fail 0`.

- [ ] **Step 6: Commit**

```bash
git add src/web/js/screens/titleDetails.js src/web/js/screens/title.js src/web/css/title.css
git commit -m "web: swipe and dot paging for title art on touch"
```