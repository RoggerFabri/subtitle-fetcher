// Stub until Task 2: lists incomplete titles so the shell can be checked.
import { state } from '../state.js';
import { on } from '../events.js';
import { titleRow } from '../components/titleRow.js';
import { applyBusy } from '../fetching.js';

let root = null;
let off = null;

export function mount(el) {
  root = el;
  off = on('busy', () => applyBusy(root));
  update();
}

export function update() {
  if (!root) return;
  const rows = state.media.filter(m => m.total_count > 0 && m.status !== 'complete').map(m => titleRow(m)).join('');
  root.innerHTML = `<h1>Missing</h1><div class="title-list">${rows}</div>`;
  applyBusy(root);
}

export function unmount() {
  off?.();
  root = null;
}
