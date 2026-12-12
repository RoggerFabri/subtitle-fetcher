// Stub until Task 4: shows the title name in the panel or sheet.
import { state } from '../state.js';
import { findMedia } from '../data.js';
import { closeTitle } from '../router.js';
import { openDialog, closeDialog } from '../components/dialog.js';
import { esc } from '../utils.js';
import { icon } from '../icons.js';

const WIDE = window.matchMedia('(min-width: 1024px)');
let openId = null;

// Esc or a backdrop click closes the sheet natively; keep the route in step
// so the same title can be reopened and back doesn't close something else.
document.getElementById('title-sheet').addEventListener('close', () => {
  if (state.route.name === 'title') closeTitle();
});

function host() {
  return WIDE.matches ? document.getElementById('title-panel') : document.getElementById('title-sheet');
}

export function openTitle(id) {
  openId = id;
  const el = host();
  const m = findMedia(id);
  el.innerHTML = `<button type="button" class="icon-button" data-action="title.close">${icon('close', { label: 'Close' })}</button><h2>${esc(m?.name || 'Loading')}</h2>`;
  if (el.tagName === 'DIALOG') openDialog(el);
  else { el.hidden = false; document.body.classList.add('has-panel'); }
}

export function closeTitleView() {
  openId = null;
  closeDialog(document.getElementById('title-sheet'));
  const panel = document.getElementById('title-panel');
  panel.hidden = true;
  document.body.classList.remove('has-panel');
}

export function isTitleOpen() {
  return openId !== null;
}

import { registerActions } from '../actions.js';
registerActions({ 'title.close': () => closeTitle() });
