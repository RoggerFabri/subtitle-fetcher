# Missing-hero shrink Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Shrink the Missing-screen hero band from a billboard to a one-row status band without touching fetch behaviour.

**Architecture:** Pure CSS change in `src/web/css/missing.css`: the band becomes a wrapping flex row, the count drops to heading scale, padding shrinks. `missing.js` and tokens are untouched (`.subtitle-text` is hero-only).

**Tech Stack:** Plain CSS with the repo's token system; verification via `make test-web` plus browser at two widths.

**Spec:** docs/superpowers/specs/2026-12-12-missing-hero-shrink-design.md

## Global Constraints

- No behaviour change: confirm dialog, queue concurrency, empty-streak stop, type toggle and "Fetch all means all" stay as-is.
- Keep the letterbox identity: black `--letterbox` band, 10px `--edge` bars, yellow `--subtitle` type.
- No new tokens, no changes to themes.css or base.css.

## Review Focus

- Phone width (<720px): the count/button pair must wrap (count line, then full-width button), never overflow horizontally.
- Zero-missing state: "Every file has subtitles." renders as one row with no button and no collapsed empty gap.
- All six themes: yellow at 25px with a 1px outline must stay legible on light themes (daylight/contrast) as it does today at hero scale.
- Very narrow desktop / sidebar layouts: the row must not squash the button below its tap height.

---

### Task 1: Shrink the hero band

**Files:**
- Modify: `src/web/css/missing.css:4-27` (`.missing-hero`, letterbox bars) and the `<720px` block at `src/web/css/missing.css:73`

**Interfaces:**
- Consumes: existing tokens `--fs-25`, `--s-3`, `--s-4`, `--letterbox`, `--edge`, `--subtitle`, `--tap`
- Produces: nothing for later tasks (terminal change)

- [ ] **Step 1: Rework `.missing-hero` into a wrapping status row**

Replace the grid layout with: `display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-3) var(--s-4); padding: var(--s-4); margin-bottom: var(--s-5);` and keep `position: relative; border-radius: var(--radius); overflow: hidden; background: var(--letterbox);`. Letterbox bars stay 10px.

- [ ] **Step 2: Add the hero-scoped type override**

Add `.screen-missing .missing-hero .subtitle-text { font-size: var(--fs-25); text-align: left; }` and override the 2px outline to 1px (`text-shadow: -1px -1px 0 var(--edge), 1px -1px 0 var(--edge), 1px 1px 0 var(--edge), -1px 1px 0 var(--edge);`).

- [ ] **Step 3: Update the phone block**

In the `<720px` media query, replace the old padding rule with: hero `padding: var(--s-4) var(--s-3);` and `.screen-missing .missing-hero .button { flex: 1 1 100%; }` so the button takes its own full-width line when wrapped; keep `min-height: var(--tap)` in effect.

- [ ] **Step 4: Run the web suite**

Run: `make test-web`
Expected: 92/92 pass (CSS-only change; suite proves no markup/logic regression).

- [ ] **Step 5: Browser check at both widths**

Serve the demo (`make demo`), open Missing at 1440 and 390: one-row band desktop, wrapped row phone, no horizontal overflow, zero-missing state single-row; screenshot each.

- [ ] **Step 6: Commit**

```bash
git add src/web/css/missing.css docs/superpowers
git commit -m "style(ui): missing hero becomes a quiet one-row band"
```
