import { esc } from '../utils.js';

// Native <dialog> gives focus trapping and Esc for free. A click on the
// backdrop (the dialog element itself, outside its content box) closes it.
export function openDialog(el) {
  if (!el || el.open) return;
  if (!el.dataset.wired) {
    el.dataset.wired = '1';
    el.addEventListener('click', (e) => {
      if (e.target === el && !el.classList.contains('is-locked')) closeDialog(el);
    });
    el.addEventListener('cancel', (e) => {
      if (el.classList.contains('is-locked')) e.preventDefault();
    });
  }
  el.showModal();
}

export function closeDialog(el) {
  if (el?.open) el.close();
}

// `body` is HTML: callers escape any API strings in it. Resolves true on confirm.
export function confirmDialog({ title, body = '', confirmLabel = 'Confirm', danger = false }) {
  const el = document.getElementById('confirm-dialog');
  el.innerHTML = `
    <form method="dialog" class="confirm">
      <h2 class="confirm-title">${esc(title)}</h2>
      ${body ? `<div class="confirm-body">${body}</div>` : ''}
      <div class="confirm-actions">
        <button type="submit" class="button button--quiet" value="cancel">Cancel</button>
        <button type="submit" class="button ${danger ? 'button--danger' : 'button--primary'}" value="ok">${esc(confirmLabel)}</button>
      </div>
    </form>`;
  return new Promise((resolve) => {
    el.addEventListener('close', () => resolve(el.returnValue === 'ok'), { once: true });
    el.returnValue = '';
    openDialog(el);
    // Destructive confirms start on Cancel so Enter can't delete by accident.
    el.querySelector(danger ? '[value="cancel"]' : '[value="ok"]')?.focus();
  });
}
