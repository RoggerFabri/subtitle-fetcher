// Applies the stored theme before the stylesheets load, so the page never
// flashes the wrong theme. Duplicates theme.js's resolve rule on purpose:
// modules load after first paint.
(function () {
  var pref = 'system';
  try {
    pref = localStorage.getItem('sf.theme') || 'system';
  } catch (err) { /* storage blocked */ }
  // The concrete themes double as the allowlist. System and unknown values
  // both follow the device until the user chooses a specific palette.
  var META = {
    cinema: '#231A28', ink: '#121A26', black: '#000000', ocean: '#0A1A22', moss: '#131A12',
    velvet: '#281521', midnight: '#11152C', aurora: '#0B201E',
    daylight: '#F2F0F5', sepia: '#F4EBDD', glacier: '#E6F1FB', sakura: '#FAEBF1',
    sage: '#E7F0E7', contrast: '#FFFFFF'
  };
  var theme = Object.hasOwn(META, pref) ? pref :
    (matchMedia('(prefers-color-scheme: dark)').matches ? 'cinema' : 'daylight');
  document.documentElement.dataset.theme = theme;
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = META[theme];
})();
