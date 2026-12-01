// Built by Hari - MIT License
// Runs first in the page head: light or dark before anything paints. The person's own choice (the theme button) wins; without one the page follows Windows.
(function () {
  try {
    var r = document.documentElement, m = window.matchMedia('(prefers-color-scheme: dark)');
    var f = function () { var t = null; try { t = localStorage.getItem('hg-theme-v2'); } catch (e) { /* storage off */ } r.setAttribute('data-theme', t === 'light' || t === 'dark' ? t : (m.matches ? 'dark' : 'light')); };
    f();
    if (m.addEventListener) m.addEventListener('change', f);
  } catch (e) { /* the token file follows Windows by itself */ }
})();
