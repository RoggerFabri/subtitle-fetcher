// Stub until Task 5.
import { esc } from '../utils.js';

let root = null;

export function mount(el, params) {
  root = el;
  root.innerHTML = `<h1>Settings</h1><p>${esc(params.section)}</p>`;
}

export function update() {}

export function unmount() {
  root = null;
}
