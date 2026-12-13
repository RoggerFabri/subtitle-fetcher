import { state } from './state.js';
import { on } from './events.js';
import { startRouter } from './router.js';
import { startActions, registerActions } from './actions.js';
import { startStatus } from './status.js';
import { loadAll, summarize } from './data.js';
import { startAutoScanMonitor } from './scan.js';
import { esc, fmt } from './utils.js';
import { applyTheme, readPref, watchSystemTheme } from './theme.js';
import './fetching.js'; // registers the shared fetch-* actions
import * as missing from './screens/missing.js';
import * as retry from './screens/retry.js';
import * as activity from './screens/activity.js';
import * as library from './screens/library.js';
import * as settings from './screens/settings.js';
import { openTitle, closeTitleView, isTitleOpen } from './screens/title.js';

const SCREENS = { missing, library, settings };
const TITLES = { missing: 'Missing', library: 'Library', settings: 'Settings', retry: 'Automatic retries', activity: 'Activity' };
const host = document.getElementById('screen');

let current = null;   // { name, key, module, root }
let showingError = false;

function screenKey(route) {
  const name = route.base;
  // Settings sections remount; a title opening over a screen does not.
  const params = route.name !== name ? (current?.key.split('|')[1] ?? '{}') : JSON.stringify(route.params);
  return { name, key: `${name}|${params}` };
}

function mountScreen(route) {
  const { name, key } = screenKey(route);
  if (current && current.key === key) return;
  current?.module.unmount?.();
  const root = document.createElement('section');
  root.className = `screen screen-${name}`;
  host.replaceChildren(root);
  const module = SCREENS[name];
  current = { name, key, module, root };
  module.mount(root, route.name !== name ? {} : route.params);
}

function renderLoadError() {
  retry.hide();
  activity.hide();
  current?.module.unmount?.();
  current = null;
  showingError = true;
  host.innerHTML = `
    <section class="screen screen-error">
      <h1>Couldn't reach subtitle-fetcher</h1>
      <p class="lead">${esc(state.loadError)}</p>
      <p>Check that the server is running, then try again.</p>
      <button type="button" class="button button--primary" data-action="app.retry">Try again</button>
    </section>`;
}

function markNav() {
  const base = state.route.base;
  for (const a of document.querySelectorAll('[data-route]')) {
    if (a.dataset.route === base) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

function updateMissingCount() {
  const el = document.querySelector('[data-missing-count]');
  if (!el) return;
  const n = summarize(state.media).missingFiles;
  el.hidden = n === 0;
  el.textContent = fmt(n);
}

function onRoute() {
  markNav();
  if (showingError) return;
  const route = state.route;
  mountScreen(route);
  document.title = `subtitle-fetcher: ${TITLES[route.name] || TITLES[route.base]}`;
  if (isTitleOpen() && route.name !== 'title') closeTitleView();
  if (route.name !== 'activity') activity.hide();
  if (route.name === 'retry') retry.show();
  else retry.hide();
  if (route.name === 'title') openTitle(route.params.id);
  if (route.name === 'activity') activity.show(route.params.id);
}

function onData() {
  updateMissingCount();
  if (state.loadError && state.media.length === 0) {
    renderLoadError();
    return;
  }
  if (showingError) {
    showingError = false;
    onRoute();
    return;
  }
  current?.module.update?.();
}

registerActions({
  'app.retry': async (el) => {
    el.disabled = true;
    await loadAll();
  },
});

// "/" jumps to the current screen's search field.
document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
  const search = host.querySelector('[data-search]');
  if (search) {
    e.preventDefault();
    search.focus();
  }
});

// Defensive: this app ships no service worker. Unregister any stale one left on
// this origin by a previous project and drop its caches.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations()
    .then(regs => regs.forEach(r => r.unregister()))
    .catch(() => {});
  if (window.caches?.keys) {
    caches.keys().then(keys => keys.forEach(k => caches.delete(k))).catch(() => {});
  }
}

// Hot-reload. The server streams a per-process boot id, a 1s heartbeat, and an
// explicit "reload" on file changes. We reload when:
//   - the server asks ("reload"), or
//   - the boot id changes (server was restarted, e.g. `make serve`), or
//   - heartbeats stop for a few seconds (the socket died) — a watchdog forces a
//     reconnect, which then picks up the new boot id.
// The watchdog matters because a dropped SSE connection is not detected
// promptly by the browser, so onerror alone would leave the tab stale until a
// manual refresh.
(function () {
  let boot = null;
  let es = null;
  let watchdog = null;

  function armWatchdog() {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => { try { es && es.close(); } catch {} connect(); }, 4000);
  }

  function connect() {
    es = new EventSource('/api/hot-reload');
    es.onmessage = (e) => {
      armWatchdog();
      if (e.data === 'reload') { location.reload(); return; }
      if (e.data === 'ping') return;
      // Anything else is a boot id.
      if (boot === null) boot = e.data;
      else if (e.data !== boot) location.reload();
    };
    es.onerror = () => { clearTimeout(watchdog); try { es.close(); } catch {} setTimeout(connect, 1000); };
  }
  connect();
})();

startActions();
startStatus();
on('route', onRoute);
on('data', onData);
startRouter();
loadAll();
startAutoScanMonitor();
applyTheme(readPref(localStorage));
watchSystemTheme();
