// Theme preference: which themes exist, how a stored preference resolves to a
// concrete theme, and how it reaches the document. Only applyTheme and
// watchSystemTheme touch the DOM; the rest is pure so tests import freely.
export const THEME_KEY = 'sf.theme';

export const THEMES = [
  { id: 'system', label: 'Match my device', kind: null,
    swatch: { bg: 'linear-gradient(120deg, #231A28 0 50%, #F2F0F5 50% 100%)',
      surface: 'linear-gradient(120deg, #30253A 0 50%, #FFFFFF 50% 100%)',
      text: '#8B8794', caption: '#F2CF3B' } },
  { id: 'cinema', label: 'Cinema', kind: 'dark', meta: '#231A28',
    swatch: { bg: '#231A28', surface: '#30253A', text: '#F1ECE4', caption: '#F2CF3B' } },
  { id: 'ink', label: 'Ink', kind: 'dark', meta: '#121A26',
    swatch: { bg: '#121A26', surface: '#1B2636', text: '#EEF1F5', caption: '#F2CF3B' } },
  { id: 'black', label: 'Black', kind: 'dark', note: 'Saves battery on OLED phones.', meta: '#000000',
    swatch: { bg: '#000000', surface: '#141414', text: '#F5F5F5', caption: '#F2CF3B' } },
  { id: 'ocean', label: 'Ocean', kind: 'dark', meta: '#0A1A22',
    swatch: { bg: '#0A1A22', surface: '#10262F', text: '#E8F2F4', caption: '#F2CF3B' } },
  { id: 'moss', label: 'Moss', kind: 'dark', meta: '#131A12',
    swatch: { bg: '#131A12', surface: '#1C261A', text: '#EDF2E8', caption: '#F2CF3B' } },
  { id: 'velvet', label: 'Velvet', kind: 'dark', meta: '#281521',
    swatch: { bg: '#281521', surface: '#3C2031', text: '#FFEFF4', caption: '#FF9DBC' } },
  { id: 'midnight', label: 'Midnight', kind: 'dark', meta: '#11152C',
    swatch: { bg: '#11152C', surface: '#202744', text: '#F0F2FF', caption: '#ABB5FF' } },
  { id: 'aurora', label: 'Aurora', kind: 'dark', meta: '#0B201E',
    swatch: { bg: '#0B201E', surface: '#16332F', text: '#E7FCF4', caption: '#6CE5BC' } },
  { id: 'daylight', label: 'Daylight', kind: 'light', meta: '#F2F0F5',
    swatch: { bg: '#F2F0F5', surface: '#FFFFFF', text: '#231A28', caption: '#8A6100' } },
  { id: 'sepia', label: 'Sepia', kind: 'light', note: 'Warm paper tones.', meta: '#F4EBDD',
    swatch: { bg: '#F4EBDD', surface: '#FBF5EA', text: '#3A2E22', caption: '#8A5A00' } },
  { id: 'glacier', label: 'Glacier', kind: 'light', meta: '#E6F1FB',
    swatch: { bg: '#E6F1FB', surface: '#FAFDFF', text: '#142C44', caption: '#1555B6' } },
  { id: 'sakura', label: 'Sakura', kind: 'light', meta: '#FAEBF1',
    swatch: { bg: '#FAEBF1', surface: '#FFFAFC', text: '#3D1F36', caption: '#94265D' } },
  { id: 'sage', label: 'Sage', kind: 'light', meta: '#E7F0E7',
    swatch: { bg: '#E7F0E7', surface: '#F8FCF6', text: '#1C342C', caption: '#17634F' } },
  { id: 'contrast', label: 'High contrast', kind: 'light', meta: '#FFFFFF',
    swatch: { bg: '#FFFFFF', surface: '#F0F0F0', text: '#000000', caption: '#6B4700' } },
];

const isKnown = (id) => THEMES.some(t => t.id === id);

// 'system' follows the device; anything unknown (including missing) acts as 'system'.
export function resolveTheme(pref, prefersDark) {
  const id = isKnown(pref) ? pref : 'system';
  return id === 'system' ? (prefersDark ? 'cinema' : 'daylight') : id;
}

export function readPref(storage) {
  try {
    const v = storage?.getItem(THEME_KEY);
    return isKnown(v) ? v : 'system';
  } catch {
    return 'system';
  }
}

export function writePref(storage, id) {
  try {
    storage?.setItem(THEME_KEY, id);
  } catch { /* storage blocked: the theme still applies for this page */ }
}

export function applyTheme(pref) {
  const theme = resolveTheme(pref, matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEMES.find(t => t.id === theme).meta);
}

// While the preference is 'system', an OS theme switch re-resolves live.
export function watchSystemTheme() {
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (readPref(localStorage) === 'system') applyTheme('system');
  });
}
