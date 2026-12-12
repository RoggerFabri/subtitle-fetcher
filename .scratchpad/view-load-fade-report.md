# view-load-fade report

Branch: `view-load-fade` — commit `c90dee1` "web: hold the view-card reveal until the image has loaded"

## Change
`src/web/js/screens/views/kit.js` `observeLazy`: intersection still swaps `img.src` from `data-src` and consumes the attribute (stale guard `if (!src) continue` unchanged). The `.is-in` reveal on the closest `.view-card` is now gated on the image actually arriving:

- `img.complete` true at intersection (warm cache) → reveal immediately.
- otherwise → one-shot `load` listener (`{ once: true }`) adds `.is-in` when the bytes land.
- images that never load keep the hidden state; no error handling added, per assignment.
- `disconnect()` and the reduced-motion CSS untouched.

## Tests
`test/web/kit.test.mjs` (node --test): refactored the IntersectionObserver stub into `stubIntersectionObserver()` and added `stubImg()` with `complete` + `addEventListener`/`fire('load')` capture.

- (a) intersection sets src, card has no `.is-in` until the stub img fires `load`; second `load` fire is a no-op (one-shot).
- (b) `complete: true` img reveals immediately without a load event.
- Existing disconnect/late-callback assertions retained.

RED verified first: focused file failed at the "no reveal before the image loads" assertion (1 fail) before the implementation. After: focused 10/10 pass, full `make test-web` 147/147 pass.

## Concerns
- A `load` listener can outlive `disconnect()` if the view re-renders before the image lands; the callback then adds `.is-in` to a detached card — harmless (no throw, no visual effect), and error/staleness handling was explicitly out of scope.
- Commit not pushed.
