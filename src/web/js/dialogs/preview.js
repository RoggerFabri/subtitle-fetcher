// The subtitle preview: shows the text of one subtitle file. The body is set
// with textContent, so the file's contents are never parsed as HTML.
import { registerActions } from '../actions.js';
import { openDialog, closeDialog } from '../components/dialog.js';
import { apiSubtitlePreview } from '../api.js';
import { esc, middleTruncate } from '../utils.js';
import { icon } from '../icons.js';

const dialog = document.getElementById('preview-dialog');

function shell(subtitleName) {
  return `
  <div class="sheet-head">
    <h2 id="preview-title">${esc(middleTruncate(subtitleName || 'Subtitle', 48))}</h2>
    <button type="button" class="icon-button" data-action="preview.close" aria-label="Close">${icon('close')}</button>
  </div>
  <div class="sheet-body">
    <pre class="preview-text" data-preview-text>Loading…</pre>
  </div>`;
}

export function openPreview(fileId, subtitleName) {
  dialog.innerHTML = shell(subtitleName);
  openDialog(dialog);
  const pre = dialog.querySelector('[data-preview-text]');
  apiSubtitlePreview(fileId)
    .then(text => { if (dialog.open) pre.textContent = text; })
    .catch(() => { if (dialog.open) pre.textContent = "Couldn't load this subtitle file."; });
}

registerActions({ 'preview.close': () => closeDialog(dialog) });