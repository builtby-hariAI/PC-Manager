// Built by Hari - MIT License
// The About card: a small in-app dialog in the app's own style (replaces the native message box). window.pcmAbout.open() shows it; Escape or Close dismisses it.
// Text only (textContent), no inline handlers: it runs under the strict page CSP.
(function (root) {
  'use strict';
  var REPO = 'https://github.com/builtby-hariAI/PC-Manager';
  function el(doc, tag, cls, text) { var e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function build(doc, info) {
    var back = el(doc, 'div', 'pcm-about-back'); back.id = 'pcm-about-card';
    var card = el(doc, 'section', 'pcm-about'); card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-labelledby', 'pcm-about-h');
    var img = el(doc, 'img', 'pcm-about-icon'); img.src = '/chrome/icon-256.png'; img.alt = ''; img.width = 72; img.height = 72;
    var h = el(doc, 'h2', 'pcm-about-h', 'PC Manager'); h.id = 'pcm-about-h'; h.tabIndex = -1;
    var v = el(doc, 'p', 'pcm-about-v hint', 'Version ' + (info && info.version ? info.version : ''));
    var by = el(doc, 'p', 'pcm-about-by', 'Built by Hari');
    var lic = el(doc, 'p', 'pcm-about-lic hint', 'MIT License. Free to use, free to share.');
    var a = el(doc, 'a', 'pcm-about-link', 'github.com/builtby-hariAI/PC-Manager'); a.href = REPO; a.target = '_blank'; a.rel = 'noopener';
    var row = el(doc, 'div', 'pcm-about-actions');
    var lb = el(doc, 'button', 'btn2', 'Licenses'); lb.type = 'button';
    var cb = el(doc, 'button', 'btn', 'Close'); cb.type = 'button';
    row.appendChild(lb); row.appendChild(cb);
    [img, h, v, by, lic, a, row].forEach(function (n) { card.appendChild(n); });
    back.appendChild(card);
    return { back: back, h: h, close: cb, licenses: lb };
  }
  function open(w) {
    w = w || root; var doc = w.document;
    if (doc.getElementById('pcm-about-card')) return;
    var opener = doc.activeElement;
    var go = function (info) {
      var p = build(doc, info), done = false;
      var close = function () { if (done) return; done = true; doc.removeEventListener('keydown', onKey, true); if (p.back.parentNode) p.back.parentNode.removeChild(p.back); try { if (opener && opener.focus) opener.focus(); } catch (e) { /* gone */ } };
      var onKey = function (e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } else if (e.key === 'Tab') { var b = [p.licenses, p.close]; var i = b.indexOf(doc.activeElement); e.preventDefault(); b[(i + (e.shiftKey ? -1 : 1) + b.length) % b.length].focus(); } };
      p.close.addEventListener('click', close);
      p.back.addEventListener('mousedown', function (e) { if (e.target === p.back) close(); });
      p.licenses.addEventListener('click', function () { if (w.pcm && w.pcm.licenses) w.pcm.licenses(); });
      doc.addEventListener('keydown', onKey, true);
      doc.body.appendChild(p.back);
      p.close.focus();
    };
    var r = w.pcm && w.pcm.about ? w.pcm.about() : null;
    if (r && r.then) r.then(go, function () { go({}); }); else go(r || {});
  }
  root.pcmAbout = { open: open, build: build };
  if (typeof module !== 'undefined') module.exports = root.pcmAbout;
})(typeof window !== 'undefined' ? window : globalThis);
