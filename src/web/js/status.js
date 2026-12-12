import { esc } from './utils.js';

// The status area in the top bar: one line per long-running job (scan, fetch
// queue, a settings tool), each with optional progress and one action.
const entries = new Map();

export function setStatus(key, { text, progress, actionLabel, action }) {
  entries.set(key, { text, progress, actionLabel, action });
  render();
}

export function clearStatus(key) {
  entries.delete(key);
  render();
}

function render() {
  const host = document.getElementById('status');
  if (!host) return;
  host.hidden = entries.size === 0;
  host.innerHTML = [...entries].map(([key, e]) => `
    <div class="status-line" data-key="${key}">
      <span class="status-spinner" aria-hidden="true"></span>
      <span class="status-text">${esc(e.text)}</span>
      ${e.progress != null ? `<span class="status-progress" aria-hidden="true"><span style="width:${Math.round(Math.min(1, Math.max(0, e.progress)) * 100)}%"></span></span>` : ''}
      ${e.actionLabel ? `<button type="button" class="button button--small" data-status-action="${key}">${esc(e.actionLabel)}</button>` : ''}
    </div>`).join('');
}

export function startStatus() {
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-status-action]');
    if (b) entries.get(b.dataset.statusAction)?.action?.();
  });
}
