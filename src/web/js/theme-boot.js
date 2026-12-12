// Applies the stored theme before the stylesheets load, so the page never
// flashes the wrong theme. Duplicates theme.js's resolve rule on purpose:
// modules load after first paint.
(function () {
  var pref = 'system';
  try {
    pref = localStorage.getItem('sf.theme') || 'system';
  } catch (err) { /* storage blocked */ }
  var known = ['system', 'cinema', 'ink', 'black', 'ocean', 'moss', 'daylight', 'sepia', 'contrast'];
  if (known.indexOf(pref) < 0) pref = 'system';
  var dark = matchMedia('(prefers-color-scheme: dark)').matches;
  var theme = pref === 'system' ? (dark ? 'cinema' : 'daylight') : pref;
  document.documentElement.dataset.theme = theme;
  // Same resolved id as theme.js, so the browser chrome is not cinema-coloured
  // until the module runs; META duplicates theme.js's meta values on purpose.
  var META = { cinema: '#231A28', ink: '#121A26', black: '#000000', ocean: '#0A1A22', moss: '#131A12', daylight: '#F2F0F5', sepia: '#F4EBDD', contrast: '#FFFFFF' };
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = META[theme];
})();
