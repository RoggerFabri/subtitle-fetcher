import { esc, setBusy } from '../utils.js';

// Keep the action and summary mounted while results, counts and jobs change.
export function pageHeader(title, action) {
  return `<header class="page-header">
    <h1>${esc(title)}</h1>
    <button type="button" class="button button--primary page-action" data-action="${esc(action)}"></button>
    <p class="page-summary text-dim num"></p>
  </header>`;
}

export function updatePageAction(button, label, busyLabel, busy) {
  const text = busy ? busyLabel : label;
  if (button.textContent !== text) button.textContent = text;
  setBusy(button, busy);
}
