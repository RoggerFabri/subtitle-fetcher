// Stub until Task 3.
let root = null;

export function mount(el) {
  root = el;
  update();
}

export function update() {
  if (root) root.innerHTML = '<h1>Library</h1>';
}

export function unmount() {
  root = null;
}
