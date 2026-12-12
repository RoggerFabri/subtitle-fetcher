// The view switcher: one shared choice of how Library and Missing list their
// titles (rows, banners, posters, overview). The choice lives in localStorage
// under `library.view` — the same path the appearance theme uses — so both
// screens agree and the pick survives a reload. Anything stale or invalid
// (an older UI's value, say) reads as rows, never a blank screen.
export const VIEWS = ['rows', 'banners', 'posters', 'overview'];
export const VIEW_KEY = 'library.view';

const LABELS = { rows: 'Rows', banners: 'Banners', posters: 'Posters', overview: 'Overview' };

const isKnown = (v) => VIEWS.includes(v);

// The stored choice, resolved: rows for missing, invalid or blocked storage.
export function currentView(storage = globalThis.localStorage) {
  try {
    const v = storage?.getItem(VIEW_KEY);
    return isKnown(v) ? v : 'rows';
  } catch {
    return 'rows';
  }
}

// Writes the choice; invalid values are refused so the stored key can only
// ever hold a view this UI renders. Returns whether it was stored.
export function saveView(view, storage = globalThis.localStorage) {
  if (!isKnown(view)) return false;
  try {
    storage?.setItem(VIEW_KEY, view);
  } catch { /* storage blocked: the choice still applies for this page */ }
  return true;
}

// The segmented control. A radiogroup of radio buttons: the checked one takes
// the roving tabindex, the others step out of the tab order.
export function viewSwitcherHTML(current) {
  const v = isKnown(current) ? current : 'rows';
  return `<div class="segmented view-switcher" role="radiogroup" aria-label="View">
    ${VIEWS.map(name => `<button type="button" role="radio" data-view="${name}" aria-checked="${name === v}" tabindex="${name === v ? 0 : -1}">${LABELS[name]}</button>`).join('')}
  </div>`;
}

// Delegated from the screen root, so re-renders never re-bind. Click or
// Enter/Space (native button) selects; arrow keys move the selection and
// focus like a radiogroup. Every accepted change is stored, then handed to
// onChange so the screen re-renders.
export function bindViewSwitcher(root, onChange) {
  const radios = () => root.querySelectorAll('[data-view]');

  function select(view, moveFocus) {
    if (!isKnown(view)) return;
    const changed = view !== currentView();
    if (changed) saveView(view);
    for (const b of radios()) {
      const on = b.dataset.view === view;
      b.setAttribute('aria-checked', String(on));
      b.setAttribute('tabindex', on ? '0' : '-1');
      if (on && moveFocus) b.focus?.();
    }
    if (changed) onChange?.(view);
  }

  const onClick = (e) => {
    const b = e.target.closest?.('[data-view]');
    if (b) select(b.dataset.view, false);
  };

  const onKeydown = (e) => {
    // Only while a radio itself has focus; arrows must not hijack the screen.
    if (!e.target.closest?.('[data-view]')) return;
    const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    const list = [...radios()];
    const at = list.findIndex(b => b.getAttribute?.('aria-checked') === 'true');
    if (at < 0) return;
    select(list[(at + dir + list.length) % list.length].dataset.view, true);
  };

  root.addEventListener('click', onClick);
  root.addEventListener('keydown', onKeydown);
}