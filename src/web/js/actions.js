// Click delegation: markup says data-action="name" (plus data-id, data-season,
// data-file as needed) and modules register handlers by name. No inline
// handlers, so no strings ever get interpolated into JavaScript.
const handlers = new Map();

export function registerActions(map) {
  for (const [name, fn] of Object.entries(map)) handlers.set(name, fn);
}

export function startActions() {
  document.addEventListener('click', (event) => {
    const el = event.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const fn = handlers.get(el.dataset.action);
    if (!fn) return;
    event.preventDefault();
    fn(el, event);
  });
}
