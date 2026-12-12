// The Appearance section: one radio card per theme. The choice lives in
// localStorage and applies immediately, so it never touches the settings
// draft or the unsaved-changes bar.
import { THEMES, readPref, writePref, applyTheme } from '../theme.js';
import { esc } from '../utils.js';

const KIND_WORD = { dark: 'Dark', light: 'Light' };

// The swatch is a mini page: background, surface strip, text line, four
// caption segments. The colours are theme data, so they ride as inline
// custom properties; the stylesheet itself only reads tokens.
function swatchHTML(t) {
  const s = t.swatch;
  return `<span class="theme-swatch" style="--bg:${s.bg}; --surface:${s.surface}; --text:${s.text}; --cap:${s.caption};">
    <span class="theme-swatch-surface"></span>
    <span class="theme-swatch-line"></span>
    <span class="theme-swatch-caps"><span></span><span></span><span></span><span></span></span>
  </span>`;
}

export function appearanceHTML() {
  const current = readPref(localStorage);
  return `
    <h2>Appearance</h2>
    <p class="lead">Choose how subtitle-fetcher looks in this browser.</p>
    <div class="theme-grid" role="radiogroup" aria-label="Theme">
      ${THEMES.map(t => `<label class="theme-card">
        <span class="theme-card-head">
          <input type="radio" name="theme" value="${t.id}"${t.id === current ? ' checked' : ''}>
          <span class="theme-card-label">${esc(t.label)}</span>
          <span class="theme-card-kind">${t.kind ? KIND_WORD[t.kind] : 'Follows your device setting'}</span>
        </span>
        ${swatchHTML(t)}
        ${t.note ? `<span class="theme-card-note">${esc(t.note)}</span>` : ''}
      </label>`).join('')}
    </div>`;
}

// Delegated from the screen root, so re-renders never re-bind. Returns the
// cleanup; the screen pushes it onto its unmount list.
export function bindAppearance(root) {
  const onChange = (e) => {
    const input = e.target.closest('input[name="theme"]');
    if (!input) return;
    writePref(localStorage, input.value);
    applyTheme(input.value);
  };
  root.addEventListener('change', onChange);
  return () => root.removeEventListener('change', onChange);
}
