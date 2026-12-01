// Built by Hari - MIT License
// The window buttons at the end of the top bar. The window has no Windows title bar (electron/chrome.js): the bar is the drag region
// (chrome.css) and these ordinary buttons minimise, maximise / restore and close. They are real <button>s, so Tab, Enter, Space and
// screen readers work; Alt+F4, Alt+Space, Win+arrows and a double-click on the bar keep working through Windows.
// A plain script (no modules, no inline code) so every page can load it under its own content security policy.
(function (root) {
  'use strict';
  var GLYPH = {
    min: 'M7 12h10',
    max: 'M9.5 7h5A2.5 2.5 0 0 1 17 9.5v5a2.5 2.5 0 0 1-2.5 2.5h-5A2.5 2.5 0 0 1 7 14.5v-5A2.5 2.5 0 0 1 9.5 7z',
    restore: 'M10 6.5h5A2.5 2.5 0 0 1 17.5 9v5M8.5 9.5h4A2.5 2.5 0 0 1 15 12v3.5a2 2 0 0 1-2 2H8.5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z',
    close: 'M7.5 7.5l9 9M16.5 7.5l-9 9'
  };

  /** What the buttons are for a window state. Pure, so it is tested without a window. A window that cannot be maximised
   *  (the small import and Licenses windows) gets no maximise button; Close is always there. */
  function controls(state) {
    var s = state || {}, max = !!s.maximized, out = [];
    if (s.canMinimize !== false) out.push({ id: 'min', glyph: 'min', label: 'Minimize', act: 'minimize' });
    if (s.canMaximize !== false) out.push({ id: 'max', glyph: max ? 'restore' : 'max', label: max ? 'Restore' : 'Maximize', act: 'toggleMaximize' });
    out.push({ id: 'close', glyph: 'close', label: 'Close', act: 'close' });
    return out;
  }

  /** The theme choice of this page: 'light' | 'dark' when the person picked one, else 'system'. */
  function themeChoice(storage) {
    var t = null;
    try { t = storage.getItem('hg-theme-v2'); } catch (e) { /* storage off: follow Windows */ }
    return t === 'light' || t === 'dark' ? t : 'system';
  }

  /** mount(head, { win, scroller }) -> { destroy }. Adds the buttons to the bar, keeps them in step with the window (maximised, focused),
   *  draws the bar's hairline only once the page has scrolled under it, and tells the main process the theme choice so the window's
   *  own background colour always matches the page. Without win (a browser preview) only the scroll hairline is wired. */
  function mount(head, opts) {
    var doc = head.ownerDocument, body = doc.body, win = opts && opts.win, scroller = opts && opts.scroller, offs = [];
    if (scroller) {
      var timer = 0;
      var onScroll = function () {
        head.classList.toggle('scrolled', scroller.scrollTop > 2);
        scroller.classList.add('is-scrolling');   // the thin scrollbar shows while scrolling, then fades
        clearTimeout(timer); timer = setTimeout(function () { scroller.classList.remove('is-scrolling'); }, 900);
      };
      scroller.addEventListener('scroll', onScroll, { passive: true });
      offs.push(function () { scroller.removeEventListener('scroll', onScroll); clearTimeout(timer); });
    }
    if (!win) return { destroy: function () { offs.forEach(function (f) { f(); }); } };

    var box = doc.createElement('div');
    box.className = 'pcm-wc'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Window');
    head.appendChild(box);
    var state = { maximized: false, focused: true, canMaximize: true, canMinimize: true };
    var NS = 'http://www.w3.org/2000/svg';
    function draw() {
      box.textContent = '';
      controls(state).forEach(function (c) {
        var b = doc.createElement('button');
        b.type = 'button'; b.className = 'pcm-wc-btn pcm-wc-' + c.id; b.setAttribute('aria-label', c.label); b.title = c.label;
        var svg = doc.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
        var p = doc.createElementNS(NS, 'path'); p.setAttribute('d', GLYPH[c.glyph]); svg.appendChild(p); b.appendChild(svg);
        b.addEventListener('click', function () { Promise.resolve(win[c.act]()).then(function (s) { if (s && typeof s === 'object') apply(s); }).catch(function () {}); });
        box.appendChild(b);
      });
    }
    function apply(s) {
      var kids = [].slice.call(box.children), had = kids.indexOf(doc.activeElement);
      var redraw = !!s.maximized !== !!state.maximized || (s.canMaximize !== undefined && s.canMaximize !== state.canMaximize) || (s.canMinimize !== undefined && s.canMinimize !== state.canMinimize);
      for (var k in s) state[k] = s[k];
      body.classList.toggle('win-max', !!state.maximized);
      body.classList.toggle('win-blur', state.focused === false);
      if (redraw) { draw(); if (had >= 0 && box.children[had]) box.children[had].focus(); }
    }
    draw();
    Promise.resolve(win.state()).then(apply).catch(function () {});
    if (win.onChange) offs.push(win.onChange(apply));

    // the window's own background follows the theme: report the choice now and whenever the page switches theme
    var last = null;
    function report() { var c = themeChoice(root.localStorage); if (c !== last && win.theme) { last = c; try { win.theme(c); } catch (e) { /* older main process */ } } }
    report();
    if (root.MutationObserver) { var mo = new root.MutationObserver(report); mo.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); offs.push(function () { mo.disconnect(); }); }
    return { report: report, destroy: function () { offs.forEach(function (f) { if (typeof f === 'function') f(); }); box.remove(); } };
  }

  var api = { controls: controls, themeChoice: themeChoice, mount: mount, GLYPH: GLYPH };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  root.PCMBar = api;
  function boot() {
    var head = root.document.getElementById('pcm-bar');
    if (!head || head.__pcm) return;
    head.__pcm = mount(head, { win: root.pcm && root.pcm.win, scroller: root.document.querySelector('[data-pcm-scroll]') || root.document.getElementById('main') });
  }
  if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', boot); else boot();
})(typeof window !== 'undefined' ? window : globalThis);
