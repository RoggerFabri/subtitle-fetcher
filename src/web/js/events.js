// Tiny event bus. Screens subscribe to state changes instead of calling each other.
// Events: 'data' (report/settings/health changed), 'files' (mediaId), 'route',
// 'busy' (busy key), 'scan', 'queue'.
const listeners = new Map();

export function on(name, fn) {
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(fn);
  return () => listeners.get(name)?.delete(fn);
}

export function emit(name, payload) {
  for (const fn of [...(listeners.get(name) || [])]) {
    try { fn(payload); } catch (err) { console.error(`[${name}]`, err); }
  }
}
