const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

// Every API string goes through esc() before it reaches innerHTML: media and
// file names come straight from the filesystem.
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ESC[c]);
}

export function fmt(n) {
  return Number(n || 0).toLocaleString('en');
}

export function plural(n, one, many) {
  return `${fmt(n)} ${n === 1 ? one : many}`;
}

export function episodeCode(season, episode) {
  const pad = n => String(n).padStart(2, '0');
  if (episode == null) return season == null ? '' : `S${pad(season)}`;
  return season == null ? `E${pad(episode)}` : `S${pad(season)}E${pad(episode)}`;
}

export function middleTruncate(s, max) {
  s = String(s ?? '');
  if (s.length <= max) return s;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return s.slice(0, head) + '…' + s.slice(s.length - (keep - head));
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// Keep the accessible name intact; CSS or the caller provides visual feedback.
export function setBusy(button, busy) {
  if (!button) return;
  button.disabled = busy;
  button.classList.toggle('is-busy', busy);
  if (busy) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
}

const TOAST_MS = 4000;
// Errors stay until dismissed, so the stack needs a cap: the newest ones win.
const MAX_TOASTS = 3;

export function toast(message, { type = 'success', timeout } = {}) {
  const host = document.getElementById('toasts');
  if (!host) return;
  const el = document.createElement('div');
  el.className = `toast toast--${type}`;
  const text = document.createElement('p');
  text.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close icon-button';
  close.setAttribute('aria-label', 'Dismiss');
  close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const dismiss = () => {
    el.classList.remove('is-shown');
    setTimeout(() => el.remove(), 200);
  };
  close.addEventListener('click', dismiss);
  el.append(text, close);
  for (const old of [...host.children]) {
    if (old.firstElementChild.textContent === text.textContent) old.remove();
  }
  while (host.children.length >= MAX_TOASTS) host.firstElementChild.remove();
  host.append(el);
  requestAnimationFrame(() => el.classList.add('is-shown'));
  const ms = timeout ?? (type === 'error' ? 0 : TOAST_MS);
  if (ms > 0) setTimeout(dismiss, ms);
}
