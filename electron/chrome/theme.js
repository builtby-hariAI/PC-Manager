// Built by Hari - MIT License
// Runs first in the page head: light or dark before anything paints. The person's own choice (the theme button) wins; without one the page follows Windows.
(function () {
  try {
    try { if (localStorage.getItem('hg-theme-fix') !== '1') { if (localStorage.getItem('hg-theme-picked') !== '1') localStorage.removeItem('hg-theme-v2'); localStorage.setItem('hg-theme-fix', '1'); } } catch (e) { /* storage off */ }   // one time: a theme nobody hand-picked follows Windows again
    var r = document.documentElement, m = window.matchMedia('(prefers-color-scheme: dark)');
    var f = function () { var t = null; try { t = localStorage.getItem('hg-theme-v2'); } catch (e) { /* storage off */ } r.setAttribute('data-theme', t === 'light' || t === 'dark' ? t : (m.matches ? 'dark' : 'light')); };
    f();
    if (m.addEventListener) m.addEventListener('change', f);
  } catch (e) { /* the token file follows Windows by itself */ }
})();
