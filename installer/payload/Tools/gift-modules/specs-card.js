/* PC Manager: "Share my specs" card.
   Draws a 1200x630 spec image on a canvas, fully offline. Reads only the local helper API
   (/api/sensors, /api/bench/status, /api/records). Save PNG or copy it to the clipboard. */
(function () {
  'use strict';
  var V = window.HGViews = window.HGViews || {};

  var W = 1200, H = 630;
  var SANS = '"Segoe UI Variable Display", "Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif';
  var MONO = '"Cascadia Mono", "Cascadia Code", Consolas, monospace';
  var DEFAULT_NAME = '{{PC_NAME_JS}}';
  var THEME_KEY = 'specsCard.theme';

  var SPECS = [
    { icon: 'cpu', label: 'PROCESSOR', value: '{{CPU_NAME_JS}}' },
    { icon: 'gpu', label: 'GRAPHICS', value: '{{GPU_FULL_JS}}', mono: '{{GPU_VRAM_JS}}' },
    { icon: 'ram', label: 'MEMORY', value: '{{RAM_TYPE_JS}}', mono: '{{RAM_DESC_JS}}' },
    { icon: 'board', label: 'MOTHERBOARD', value: '{{BOARD_NAME_JS}}' },
    { icon: 'drive', label: 'STORAGE', value: '{{STORAGE_JS}}', mono: '{{STORAGE_SIZES_JS}}' },
    { icon: 'os', label: 'SYSTEM', value: '{{OS_NAME_JS}}' }
  ];

  var PALETTE = {
    dark: { bg0: '#0a0d12', bg1: '#121822', panel: 'rgba(255,255,255,0.035)', line: 'rgba(255,255,255,0.08)', text: '#eef2f7', sub: '#8d98a8', faint: 'rgba(255,255,255,0.28)', accent: '#6cc4ff' },
    light: { bg0: '#f7f9fc', bg1: '#e9eef5', panel: 'rgba(10,30,60,0.035)', line: 'rgba(10,30,60,0.10)', text: '#0f1722', sub: '#5b6676', faint: 'rgba(10,30,60,0.32)', accent: '#1b7fd1' }
  };

  var ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9h6M7 12h4M7 15h7"/><circle cx="17" cy="10" r="1.5"/></svg>';

  var S = null; // live state for the mounted card

  /* ---------- helpers ---------- */
  function num(v) { return (v !== null && v !== '' && isFinite(+v)) ? +v : null; }
  function safeGet(ctx, path) {
    try {
      if (!ctx || !ctx.api || typeof ctx.api.get !== 'function') return Promise.resolve(null);
      return Promise.resolve(ctx.api.get(path)).then(function (d) { return d; }, function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }
  function settingGet(ctx, key) {
    try { return ctx && ctx.settings && typeof ctx.settings.get === 'function' ? ctx.settings.get(key) : null; } catch (e) { return null; }
  }
  function settingSet(ctx, key, v) {
    try { if (ctx && ctx.settings && typeof ctx.settings.set === 'function') ctx.settings.set(key, v); } catch (e) {}
  }
  function toast(msg) { try { if (S && S.ctx && typeof S.ctx.toast === 'function') S.ctx.toast(msg); } catch (e) {} }
  function pcName(ctx) {
    var n = settingGet(ctx, 'appName');
    n = (n == null) ? '' : String(n).trim();
    return n || DEFAULT_NAME;
  }
  function appTheme() {
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }
  function accentFor(theme) {
    // Use the app accent when the card matches the app theme; otherwise the theme default.
    if (theme === appTheme()) {
      var v = '';
      try { v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(); } catch (e) {}
      if (/^(#|rgb|hsl)/i.test(v)) return v;
    }
    return PALETTE[theme].accent;
  }
  // Both units. ctx.temp may already return both; if it only gives one, add the other.
  function tempBoth(ctx, c) {
    if (c == null || c <= 0) return null;
    var out = '';
    try { if (ctx && typeof ctx.temp === 'function') out = String(ctx.temp(c) || ''); } catch (e) { out = ''; }
    var hasC = /°?\s*C\b/.test(out), hasF = /°?\s*F\b/.test(out);
    if (out && hasC && hasF) return out.replace(/\s+/g, ' ').replace(/\s+°/g, '°');
    return Math.round(c) + '°C / ' + Math.round(c * 9 / 5 + 32) + '°F';
  }
  function fmtScore(n) { return Math.round(n).toLocaleString('en-US'); }

  /* ---------- data ---------- */
  function readSensors(d) {
    if (!d) return null;
    if (d.live) d = d.live;
    var cpu = d.cpu || {}, gpu = d.gpu || {};
    return {
      cpuT: num(cpu.packageTemp != null ? cpu.packageTemp : cpu.temp),
      gpuT: num(gpu.temp),
      cpuLoad: num(cpu.load),
      gpuLoad: num(gpu.load)
    };
  }
  function collectBench(st, rec) {
    var best = {};
    function add(name, score) {
      score = num(score);
      if (score == null || score <= 0) return;
      name = String(name || 'Benchmark').trim() || 'Benchmark';
      if (!best[name] || score > best[name]) best[name] = score;
    }
    function list(x) {
      if (!x) return [];
      if (Array.isArray(x)) return x;
      if (Array.isArray(x.results)) return x.results;
      return [];
    }
    if (st) {
      list(st.results).forEach(function (r) { if (r) add(r.name || r.test || st.name || 'PC score', r.score); });
      if (st.best) add(st.best.name || 'PC score', st.best.score != null ? st.best.score : st.best);
    }
    if (rec) {
      list(rec.benchmarks).forEach(function (r) { if (r) add(r.name || r.test, r.score); });
      if (Array.isArray(rec.records)) rec.records.forEach(function (r) {
        if (r && /bench|score/i.test(String(r.key || '') + String(r.label || ''))) add(r.label || r.name, r.value != null ? r.value : r.score);
      });
      ['bestBenchmark', 'bestScore', 'benchBest'].forEach(function (k) {
        var r = rec[k];
        if (r != null) add((r && (r.name || r.label)) || 'PC score', typeof r === 'object' ? (r.value != null ? r.value : r.score) : r);
      });
    }
    return Object.keys(best).map(function (k) { return { name: k, score: best[k] }; })
      .sort(function (a, b) { return b.score - a.score; }).slice(0, 2);
  }

  /* ---------- canvas drawing ---------- */
  function rr(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }
  function fitFont(g, text, weight, family, maxSize, minSize, maxW) {
    var s = maxSize;
    for (; s > minSize; s -= 2) {
      g.font = weight + ' ' + s + 'px ' + family;
      if (g.measureText(text).width <= maxW) return s;
    }
    g.font = weight + ' ' + minSize + 'px ' + family;
    return minSize;
  }
  function ellipsize(g, text, maxW) {
    if (g.measureText(text).width <= maxW) return text;
    var t = text;
    while (t.length > 1 && g.measureText(t + '...').width > maxW) t = t.slice(0, -1);
    return t + '...';
  }
  function spaced(g, text, x, y, spacing) {
    // Letter-spaced small caps label.
    if ('letterSpacing' in g) { g.letterSpacing = spacing + 'px'; g.fillText(text, x, y); g.letterSpacing = '0px'; return; }
    for (var i = 0; i < text.length; i++) { g.fillText(text[i], x, y); x += g.measureText(text[i]).width + spacing; }
  }

  // Simple line icons, drawn in a 32x32 box at (x, y).
  function icon(g, kind, x, y, color) {
    g.save();
    g.translate(x, y);
    g.strokeStyle = color; g.fillStyle = color;
    g.lineWidth = 2; g.lineCap = 'round'; g.lineJoin = 'round';
    var i;
    g.beginPath();
    if (kind === 'cpu') {
      rr(g, 8, 8, 16, 16, 2.5); g.stroke();
      g.beginPath(); rr(g, 12.5, 12.5, 7, 7, 1); g.stroke();
      g.beginPath();
      for (i = 0; i < 3; i++) {
        var p = 11 + i * 5;
        g.moveTo(p, 3); g.lineTo(p, 8); g.moveTo(p, 24); g.lineTo(p, 29);
        g.moveTo(3, p); g.lineTo(8, p); g.moveTo(24, p); g.lineTo(29, p);
      }
      g.stroke();
    } else if (kind === 'gpu') {
      rr(g, 2, 8, 28, 15, 2.5); g.stroke();
      g.beginPath(); g.arc(11, 15.5, 4.5, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.arc(22, 15.5, 4.5, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.moveTo(6, 23); g.lineTo(6, 27); g.moveTo(6, 27); g.lineTo(20, 27); g.stroke();
    } else if (kind === 'ram') {
      rr(g, 2, 9, 28, 12, 2); g.stroke();
      g.beginPath();
      for (i = 0; i < 4; i++) { rr(g, 5 + i * 6.3, 12, 4, 6, 0.8); }
      g.stroke();
      g.beginPath();
      for (i = 0; i < 7; i++) { g.moveTo(5 + i * 3.7, 21); g.lineTo(5 + i * 3.7, 25); }
      g.stroke();
    } else if (kind === 'board') {
      rr(g, 3, 3, 26, 26, 3); g.stroke();
      g.beginPath(); rr(g, 8, 8, 9, 9, 1.5); g.stroke();
      g.beginPath();
      g.moveTo(21, 8); g.lineTo(21, 24);
      g.moveTo(24.5, 8); g.lineTo(24.5, 24);
      g.moveTo(8, 21.5); g.lineTo(17, 21.5);
      g.moveTo(8, 25); g.lineTo(14, 25);
      g.stroke();
    } else if (kind === 'drive') {
      rr(g, 3, 7, 26, 18, 3); g.stroke();
      g.beginPath(); g.moveTo(3, 18); g.lineTo(29, 18); g.stroke();
      g.beginPath(); g.arc(24, 21.5, 1.2, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.moveTo(7, 21.5); g.lineTo(15, 21.5); g.stroke();
    } else if (kind === 'os') {
      rr(g, 4, 4, 11, 11, 1.5); g.stroke();
      g.beginPath(); rr(g, 17, 4, 11, 11, 1.5); g.stroke();
      g.beginPath(); rr(g, 4, 17, 11, 11, 1.5); g.stroke();
      g.beginPath(); rr(g, 17, 17, 11, 11, 1.5); g.stroke();
    } else if (kind === 'temp') {
      g.moveTo(13, 19); g.lineTo(13, 6); g.arc(16, 6, 3, Math.PI, 0); g.lineTo(19, 19); g.stroke();
      g.beginPath(); g.arc(16, 23.5, 5.5, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.arc(16, 23.5, 2.2, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.moveTo(16, 21); g.lineTo(16, 11); g.stroke();
    } else if (kind === 'bolt') {
      g.moveTo(18, 3); g.lineTo(8, 18); g.lineTo(15, 18); g.lineTo(13, 29); g.lineTo(24, 13); g.lineTo(17, 13); g.closePath(); g.stroke();
    }
    g.restore();
  }

  function draw(canvas, model) {
    var theme = model.theme === 'light' ? 'light' : 'dark';
    var P = PALETTE[theme], A = model.accent || P.accent;
    var g = canvas.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';

    // Background: soft diagonal gradient plus a faint accent glow.
    var bg = g.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, P.bg1); bg.addColorStop(1, P.bg0);
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.save();
    g.globalAlpha = theme === 'dark' ? 0.20 : 0.12;
    var glow = g.createRadialGradient(1080, 40, 10, 1080, 40, 560);
    glow.addColorStop(0, A); glow.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = glow; g.fillRect(0, 0, W, H);
    g.restore();

    // Fine grid texture.
    g.save();
    g.strokeStyle = P.line; g.globalAlpha = 0.35; g.lineWidth = 1;
    g.beginPath();
    for (var gx = 40; gx < W; gx += 40) { g.moveTo(gx + 0.5, 0); g.lineTo(gx + 0.5, H); }
    for (var gy = 40; gy < H; gy += 40) { g.moveTo(0, gy + 0.5); g.lineTo(W, gy + 0.5); }
    g.stroke();
    g.restore();
    // Fade the grid towards the left so the text stays clean.
    var fade = g.createLinearGradient(0, 0, W, 0);
    var fr = theme === 'dark' ? '18,24,34' : '233,238,245';
    fade.addColorStop(0, 'rgba(' + fr + ',1)'); fade.addColorStop(0.55, 'rgba(' + fr + ',0.6)'); fade.addColorStop(1, 'rgba(' + fr + ',0)');
    g.fillStyle = fade; g.fillRect(0, 0, W, H);

    // Accent bar on the left edge.
    g.fillStyle = A; g.fillRect(0, 0, 6, H);

    var L = 64;
    // Eyebrow label.
    g.fillStyle = A;
    g.font = '600 15px ' + SANS;
    spaced(g, 'MY BATTLESTATION', L, 76, 3.2);

    // PC name.
    g.fillStyle = P.text;
    fitFont(g, model.name, '700', SANS, 64, 30, 640);
    g.fillText(ellipsize(g, model.name, 640), L - 2, 140);

    // Divider.
    g.fillStyle = P.line; g.fillRect(L, 168, 640, 1);

    // Spec rows: 2 columns x 3 rows.
    var colW = 330, rowH = 112, top = 200;
    SPECS.forEach(function (s, i) {
      var col = i % 2, row = Math.floor(i / 2);
      var x = L + col * colW, y = top + row * rowH;
      // icon tile
      g.fillStyle = P.panel; rr(g, x, y, 48, 48, 12); g.fill();
      g.strokeStyle = P.line; g.lineWidth = 1; rr(g, x + 0.5, y + 0.5, 47, 47, 12); g.stroke();
      icon(g, s.icon, x + 8, y + 8, A);
      var tx = x + 64, maxW = colW - 64 - 18;
      g.fillStyle = P.sub; g.font = '600 12px ' + SANS;
      spaced(g, s.label, tx, y + 14, 1.8);
      g.fillStyle = P.text;
      fitFont(g, s.value, '600', SANS, 20, 14, maxW);
      g.fillText(ellipsize(g, s.value, maxW), tx, y + 40);
      if (s.mono) {
        g.fillStyle = A; g.font = '500 16px ' + MONO;
        g.fillText(s.mono, tx, y + 64);
      }
    });

    // Right panel: live numbers.
    var px = 790, py = 56, pw = 346, ph = 474;
    g.fillStyle = P.panel; rr(g, px, py, pw, ph, 20); g.fill();
    g.strokeStyle = P.line; g.lineWidth = 1; rr(g, px + 0.5, py + 0.5, pw - 1, ph - 1, 20); g.stroke();

    var ix = px + 28;
    g.fillStyle = P.sub; g.font = '600 13px ' + SANS;
    spaced(g, 'LIVE FROM THIS PC', ix, py + 42, 2.4);
    // status dot
    g.fillStyle = model.live ? '#3fd28b' : P.faint;
    g.beginPath(); g.arc(px + pw - 34, py + 37, 5, 0, Math.PI * 2); g.fill();

    function tempBlock(y, label, value) {
      icon(g, 'temp', ix - 4, y - 4, A);
      g.fillStyle = P.sub; g.font = '600 12px ' + SANS;
      spaced(g, label, ix + 40, y + 10, 1.6);
      g.fillStyle = value ? P.text : P.faint;
      g.font = '600 26px ' + MONO;
      var v = value || 'n/a';
      fitFont(g, v, '600', MONO, 26, 16, pw - 96);
      g.fillText(v, ix + 40, y + 42);
    }
    tempBlock(py + 82, model.cpuLabel, model.cpuTemp);
    tempBlock(py + 160, model.gpuLabel, model.gpuTemp);

    g.fillStyle = P.line; g.fillRect(ix, py + 236, pw - 56, 1);

    g.fillStyle = P.sub; g.font = '600 12px ' + SANS;
    spaced(g, 'BEST BENCHMARK', ix, py + 270, 1.6);
    if (model.bench.length) {
      model.bench.forEach(function (b, i) {
        var y = py + 290 + i * 84;
        icon(g, 'bolt', ix - 4, y + 2, A);
        g.fillStyle = P.text; g.font = '700 40px ' + MONO;
        fitFont(g, fmtScore(b.score), '700', MONO, 40, 22, pw - 96);
        g.fillText(fmtScore(b.score), ix + 40, y + 34);
        g.fillStyle = P.sub; g.font = '500 15px ' + SANS;
        g.fillText(ellipsize(g, b.name, pw - 96), ix + 40, y + 58);
      });
    } else {
      g.fillStyle = P.faint; g.font = '500 16px ' + SANS;
      g.fillText('Run a benchmark to add a score', ix, py + 306);
    }

    // Footer.
    g.fillStyle = P.sub; g.font = '500 14px ' + MONO;
    g.fillText(model.date, L, H - 44);
    g.textAlign = 'right';
    g.fillStyle = P.faint; g.font = 'italic 500 15px ' + SANS;
    g.fillText('Built by Hari', px + pw, H - 44);
    // Short accent rule before the mark.
    g.fillStyle = A; g.globalAlpha = 0.7;
    g.fillRect(px + pw - g.measureText('Built by Hari').width - 26, H - 50, 14, 2);
    g.globalAlpha = 1;
    g.textAlign = 'left';
  }

  /* ---------- view ---------- */
  function buildModel() {
    var c = S.ctx, sn = S.sensors;
    function lbl(kind, load) { return kind + (load != null && load < 25 ? ' AT IDLE' : load != null ? ' RIGHT NOW' : ' TEMP'); }
    return {
      theme: S.theme,
      accent: accentFor(S.theme),
      name: pcName(c),
      live: !!sn,
      cpuTemp: sn ? tempBoth(c, sn.cpuT) : null,
      gpuTemp: sn ? tempBoth(c, sn.gpuT) : null,
      cpuLabel: lbl('CPU', sn && sn.cpuLoad),
      gpuLabel: lbl('GPU', sn && sn.gpuLoad),
      bench: S.bench || [],
      date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    };
  }
  function redraw() { if (S && S.canvas) draw(S.canvas, buildModel()); }

  function setStatus(msg) {
    if (!S || !S.status) return;
    S.status.textContent = msg || '';
    clearTimeout(S.statusTimer);
    if (msg) S.statusTimer = setTimeout(function () { if (S && S.status) S.status.textContent = ''; }, 4000);
  }
  function fileName() {
    var n = pcName(S.ctx).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || DEFAULT_NAME;
    return n + '-specs.png';
  }
  function toBlob() {
    return new Promise(function (res, rej) {
      redraw();
      try { S.canvas.toBlob(function (b) { b ? res(b) : rej(new Error('empty')); }, 'image/png'); } catch (e) { rej(e); }
    });
  }
  function savePng() {
    toBlob().then(function (blob) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = fileName(); a.style.display = 'none';
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1500);
      toast('Picture saved to Downloads'); setStatus('Saved as ' + fileName());
    }, function () { toast('Could not save the picture'); setStatus('Could not save the picture.'); });
  }
  function copyPng() {
    var ok = typeof window.ClipboardItem === 'function' && navigator.clipboard && typeof navigator.clipboard.write === 'function';
    var fail = function () {
      var m = 'Copy did not work here. Use Save PNG and share the file instead.';
      toast(m); setStatus(m);
    };
    if (!ok) return fail();
    try {
      // Passing the promise keeps the user gesture alive in Chromium.
      var item = new window.ClipboardItem({ 'image/png': toBlob() });
      navigator.clipboard.write([item]).then(function () {
        toast('Image copied. Paste it anywhere.'); setStatus('Copied to the clipboard.');
      }, fail);
    } catch (e) { fail(); }
  }
  function setTheme(t) {
    S.theme = t === 'light' ? 'light' : 'dark';
    settingSet(S.ctx, THEME_KEY, S.theme);
    S.root.querySelectorAll('.hg-specs-seg button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.theme === S.theme)); });
    redraw();
  }

  function load() {
    var c = S.ctx, token = S.token;
    Promise.all([safeGet(c, '/api/sensors'), safeGet(c, '/api/bench/status'), safeGet(c, '/api/records')]).then(function (r) {
      if (!S || S.token !== token) return;
      S.sensors = readSensors(r[0]);
      S.bench = collectBench(r[1], r[2]);
      redraw();
    });
  }

  function render(container, ctx) {
    destroy();
    var saved = settingGet(ctx, THEME_KEY);
    S = { ctx: ctx || {}, theme: saved === 'light' ? 'light' : 'dark', sensors: null, bench: [], token: {}, timers: [] };

    var root = document.createElement('div');
    root.className = 'hg-specs';
    root.innerHTML =
      '<div class="hg-specs-frame"><canvas width="' + W + '" height="' + H + '" aria-label="Spec card image"></canvas></div>' +
      '<div class="hg-specs-bar">' +
        '<div class="hg-specs-seg" role="group" aria-label="Card theme">' +
          '<button type="button" data-theme="dark">Dark</button><button type="button" data-theme="light">Light</button>' +
        '</div>' +
        '<div class="hg-specs-actions">' +
          '<button type="button" class="hg-specs-btn" data-act="copy">Copy image</button>' +
          '<button type="button" class="hg-specs-btn hg-specs-primary" data-act="save">Save PNG</button>' +
        '</div>' +
      '</div>' +
      '<p class="hg-specs-status" role="status" aria-live="polite"></p>';
    container.appendChild(root);
    S.root = root;
    S.canvas = root.querySelector('canvas');
    S.status = root.querySelector('.hg-specs-status');

    S.onClick = function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.theme) setTheme(b.dataset.theme);
      else if (b.dataset.act === 'save') savePng();
      else if (b.dataset.act === 'copy') copyPng();
    };
    root.addEventListener('click', S.onClick);
    setTheme(S.theme);

    // Redraw once local fonts are ready, and when the app accent or theme changes.
    try { if (document.fonts && document.fonts.ready) document.fonts.ready.then(redraw); } catch (e) {}
    try {
      if (document.fonts && document.fonts.load) Promise.all([
        document.fonts.load('700 64px "Segoe UI Variable Display"'), document.fonts.load('600 20px "Cascadia Mono"')
      ]).then(redraw, function () {});
    } catch (e) {}
    try {
      S.obs = new MutationObserver(redraw);
      S.obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    } catch (e) {}

    load();
    S.poll = setInterval(load, 30000);
  }

  function destroy() {
    if (!S) return;
    clearInterval(S.poll);
    clearTimeout(S.statusTimer);
    if (S.obs) S.obs.disconnect();
    if (S.root) { S.root.removeEventListener('click', S.onClick); S.root.remove(); }
    S = null;
  }

  V.specsCard = { title: 'Share my specs', widget: true, icon: ICON, render: render, destroy: destroy };
})();
