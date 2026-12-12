// Applies the stored theme before the stylesheets load, so the page never
// flashes the wrong theme. Duplicates theme.js's resolve rule on purpose:
// modules load after first paint.
(function () {
  var pref = 'system';
  try {
    pref = localStorage.getItem('sf.theme') || 'system';
  } catch (err) { /* storage blocked */ }
  var known = ['system', 'cinema', 'ink', 'black', 'daylight', 'contrast'];
  if (known.indexOf(pref) < 0) pref = 'system';
  var dark = matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = pref === 'system' ? (dark ? 'cinema' : 'daylight') : pref;
})();
