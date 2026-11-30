/* HGCharts - tiny offline SVG charts for PC Manager. No deps, ES2020.
   API: line, bar, spark, gauge, exportCSV, exportPNG, temp. Colors come from the shell's CSS vars, live. */
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const C = {
    accent: 'var(--accent,#1b7fd1)', rust: 'var(--rust,#b3593a)', text: 'var(--text,var(--ink,#0f172a))',
    muted: 'var(--muted,#64748b)', faint: 'var(--faint,#94a3b8)', line: 'var(--line,#e5e7eb)',
    lineSoft: 'var(--line-soft,var(--line,#eef0f3))', card: 'var(--card,var(--panel,#fff))',
    panel: 'var(--panel,var(--card,#fff))', panel2: 'var(--panel-2,var(--line-soft,#f3f4f6))',
    ok: 'var(--ok,#16a34a)', warn: 'var(--warn,#d97706)', bad: 'var(--bad,#dc2626)'
  };
  const tint = c => `color-mix(in srgb, ${c} 50%, ${C.panel2})`;
  /* Second series colour: rust, unless the user's accent is itself warm (then a calm slate blue), so two lines never look alike. */
  const C2 = 'var(--hgc-c2,var(--rust,#b3593a))';
  const PALETTE = [C.accent, C2, C.muted, tint(C.accent), tint(C2), tint(C.muted)];
  function syncC2() {
    try {
      const de = document.documentElement, d = document.createElement('div');
      d.style.cssText = 'position:absolute;visibility:hidden;color:var(--accent)'; document.body.appendChild(d);
      const m = (getComputedStyle(d).color.match(/[\d.]+/g) || [0, 0, 0]).slice(0, 3).map(Number); d.remove();
      const [r, g, b] = m.map(v => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), dl = mx - mn;
      let hue = 0; if (dl) hue = mx === r ? 60 * (((g - b) / dl) % 6) : mx === g ? 60 * ((b - r) / dl + 2) : 60 * ((r - g) / dl + 4); if (hue < 0) hue += 360;
      const warm = dl / (mx || 1) > 0.25 && (hue < 55 || hue > 320);
      const want = warm ? (de.getAttribute('data-theme') === 'light' ? '#2f5f8f' : '#7aa7d6') : '';
      if (de.style.getPropertyValue('--hgc-c2') !== want) { if (want) de.style.setProperty('--hgc-c2', want); else de.style.removeProperty('--hgc-c2'); }
    } catch (e) { }
  }
  const LTTB_MAX = 1000;
  let uid = 0;
  const reduced = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);

  /* ---------- helpers ---------- */
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const tw = (s, fs = 11) => String(s).length * fs * 0.56;
  const ok = v => v != null && isFinite(v);
  /* Accepts an array, a single object, or PowerShell's {value:[...],Count:n}; always returns an array. */
  function asArr(x) {
    if (Array.isArray(x)) return x;
    if (x == null || x === '') return [];
    if (typeof x === 'object' && Array.isArray(x.value)) return x.value;
    return [x];
  }
  const plural = (n, w, ws) => n + ' ' + (n === 1 ? w : (ws || w + 's'));
  /* Delta text for 'vs avg' lines: unit kept, 1 decimal under 10, none above. */
  function deltaText(dv, unit) {
    const a = Math.abs(dv), d = a >= 10 ? 0 : 1;
    const r = +a.toFixed(d);
    if (!r) return '±0' + (unit === '%' ? '%' : unit ? ' ' + unit : '') + ' vs avg';
    return (dv > 0 ? '+' : '-') + withUnit(r.toLocaleString(undefined, { maximumFractionDigits: d }), unit) + ' vs avg';
  }
  const f1 = n => n.toFixed(1);
  function fmtNum(v) {
    if (!ok(v)) return 'n/a';
    const a = Math.abs(v), d = a >= 100 || Number.isInteger(v) ? 0 : a >= 10 ? 1 : 2;
    return (+v.toFixed(d)).toLocaleString(undefined, { maximumFractionDigits: d });
  }
  const withUnit = (s, u) => !u ? s : u === '%' ? s + '%' : s + ' ' + u;
  const toF = c => Math.round(c * 9 / 5 + 32);
  function temp(c) { return ok(c) ? Math.round(c) + ' °C / ' + toF(c) + ' °F' : 'n/a'; }
  const isC = u => u === '°C' || u === 'C' || u === 'degC';
  function stats(vals) {
    let mn = Infinity, mx = -Infinity, s = 0, n = 0, last = null;
    for (const v of vals) if (ok(v)) { if (v < mn) mn = v; if (v > mx) mx = v; s += v; n++; last = v; }
    return n ? { min: mn, max: mx, avg: s / n, n, last } : null;
  }
  function niceStep(span, count) {
    const raw = span / Math.max(1, count), p = Math.pow(10, Math.floor(Math.log10(raw))), r = raw / p;
    return (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * p;
  }
  function niceTicks(lo, hi, count, int) { // at most 5 ticks
    if (lo === hi) { lo -= 1; hi += 1; }
    for (let c = Math.min(count, 5); ; c--) {
      let st = niceStep(hi - lo, Math.max(1, c));
      if (int) st = st < 1 ? 1 : st === 2.5 ? 2 : st;
      const a = Math.floor(lo / st) * st, b = Math.ceil(hi / st) * st, t = [];
      for (let v = a; v <= b + st / 2; v += st) t.push(+v.toFixed(10));
      if (t.length <= 6 || c <= 1) return t;
    }
  }
  function css() {
    if (document.getElementById('hgc-css')) return;
    const s = document.createElement('style');
    s.id = 'hgc-css';
    s.textContent = `.hgc{position:relative;overflow:clip;font-family:"Segoe UI Variable Text","Segoe UI Variable","Segoe UI",system-ui,sans-serif;font-variant-numeric:tabular-nums;color:${C.text};border-radius:10px;outline:none;max-width:100%}
.hgc:focus-visible{outline:2px solid ${C.accent};outline-offset:2px}
.hgc>svg{display:block;width:100%;overflow:hidden;touch-action:pan-y}
.hgc text{font-family:inherit;font-variant-numeric:tabular-nums}
.hgc .ax{font-size:12px;fill:${C.muted}}.hgc .ax2{font-size:12px;fill:${C.muted};fill-opacity:.8}
.hgc .gl{stroke:${C.text};stroke-opacity:.09;stroke-width:1;shape-rendering:crispEdges}:root[data-theme="light"] .hgc .gl{stroke-opacity:.07}
.hgc .vl{font-size:12px;font-weight:600;paint-order:stroke;stroke:${C.card};stroke-width:3px;stroke-linejoin:round}
.hgc-top{display:flex;align-items:baseline;gap:6px 14px;flex-wrap:wrap;justify-content:space-between;margin:0 0 10px;min-height:20px}
.hgc-sum{margin:0;font-size:13px;line-height:1.5;color:${C.text};flex:1 1 240px;min-width:0}.hgc-sum:empty{display:none}
.hgc-live{display:none;align-items:center;gap:6px;font-size:12px;color:${C.muted};white-space:nowrap}.hgc-live.on{display:inline-flex}
.hgc-live::before{content:"";width:7px;height:7px;border-radius:50%;background:${C.ok};box-shadow:0 0 0 3px color-mix(in srgb,${C.ok} 22%,transparent)}
.hgc-live.paused::before{background:${C.muted};box-shadow:none}
.hgc-spcap{font-size:12px;color:${C.muted};margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hgc .sl{fill:none;stroke-width:1.75;stroke-linejoin:round;stroke-linecap:round}
.hgc .xh{stroke:${C.muted};stroke-opacity:.4;stroke-width:1;shape-rendering:crispEdges}
.hgc .fi{animation:hgc-f .3s ease-out both}
@keyframes hgc-f{from{opacity:0}}
.hgc .b path{transition:fill-opacity .12s}
.hgc-tip{position:absolute;top:0;left:0;pointer-events:none;opacity:0;transition:opacity .12s ease;z-index:5;background:${C.panel};color:${C.text};border:1px solid ${C.line};border-radius:8px;padding:7px 10px;font-size:12px;line-height:1.55;white-space:nowrap;box-shadow:0 1px 2px rgba(15,23,42,.06),0 8px 24px rgba(15,23,42,.10)}
.hgc-tip.on{opacity:1}
.hgc-tip .t{font-weight:600;margin-bottom:3px}
.hgc-tip .r{display:flex;align-items:center;gap:8px}.hgc-tip .r span{color:${C.muted};flex:1}.hgc-tip .r b{font-weight:600;margin-left:14px}
.hgc-tip i{width:7px;height:7px;border-radius:50%;flex:none}
.hgc .hgc-gbg{fill-opacity:.45}.hgc .hgc-gmin{stroke:${C.text};stroke-opacity:.03}.hgc .hgc-gmaj{stroke:${C.text};stroke-opacity:.06}
:root[data-theme="light"] .hgc .hgc-gmin{stroke-opacity:.022}:root[data-theme="light"] .hgc .hgc-gmaj{stroke-opacity:.04}:root[data-theme="light"] .hgc .hgc-gbg{fill-opacity:.3}
.hgc-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (prefers-reduced-motion:reduce){.hgc-tip,.hgc .b path{transition:none}.hgc .fi{animation:none}}`;
    document.head.appendChild(s);
    syncC2();
    new MutationObserver(() => setTimeout(syncC2, 0)).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme'] });
  }

  /* Mounts a chart root inside el: div.hgc[role=img] > svg + tooltip, plus a live region. */
  /* Every mounted chart, so a change of chart style in Settings redraws them all at once. */
  const ALL = new Set();
  new MutationObserver(() => ALL.forEach(i => { try { if (i.el.isConnected) i.redraw(true); else ALL.delete(i); } catch (e) { } }))
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-chart-style'] });
  function mount(el, kind, draw, focusable) {
    if (el.__hgc) el.__hgc.destroy();
    css();
    el.textContent = '';
    const root = document.createElement('div');
    root.className = 'hgc hgc-' + kind;
    root.setAttribute('role', 'img');
    if (focusable) root.tabIndex = 0;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('xmlns', NS);
    const tip = document.createElement('div');
    tip.className = 'hgc-tip'; tip.setAttribute('aria-hidden', 'true');
    const sr = document.createElement('div');
    sr.className = 'hgc-sr'; sr.setAttribute('aria-live', 'polite');
    root.append(svg, tip);
    // Plain-sentence summary and the Live badge sit above the chart (line and bar charts only).
    const top = document.createElement('div'); top.className = 'hgc-top';
    const sum = document.createElement('p'); sum.className = 'hgc-sum';
    const live = document.createElement('span'); live.className = 'hgc-live'; live.setAttribute('aria-live', 'off');
    top.append(sum, live);
    if (kind === 'line' || kind === 'bar') el.append(top);
    el.append(root, sr);
    let lastW = -1, raf = 0, liveT = 0, lastTouch = 0;
    const tick = () => {
      if (document.hidden || !lastTouch) return;
      const age = Math.round((Date.now() - lastTouch) / 1000);
      if (age > 10) { live.className = 'hgc-live on paused'; live.textContent = 'Paused, the app\'s background part is not running'; }
      else { live.className = 'hgc-live on'; live.textContent = 'Live, updated ' + (age < 1 ? 'just now' : age + ' s ago'); }
    };
    const inst = {
      el, root, svg, tip, sr, sum, live, first: true,
      redraw(force) { const w = root.clientWidth || 600; if (force || w !== lastW) { lastW = w; draw(w); inst.first = false; } },
      setSummary(t) { if (sum.textContent !== (t || '')) sum.textContent = t || ''; },
      /* Call after each fresh data point: shows "Live, updated n s ago", or "Paused" after 10 s without one. */
      touch() { lastTouch = Date.now(); if (!liveT) liveT = setInterval(tick, 1000); tick(); },
      destroy() { ro && ro.disconnect(); window.removeEventListener('resize', onR); cancelAnimationFrame(raf); clearInterval(liveT); el.textContent = ''; el.__hgc = null; }
    };
    const onVis = () => { if (!document.hidden && lastTouch) lastTouch = Math.max(lastTouch, Date.now() - 4000); };
    document.addEventListener('visibilitychange', onVis);
    inst.destroy = (d => () => { document.removeEventListener('visibilitychange', onVis); d(); })(inst.destroy);
    const onR = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => inst.redraw()); };
    const ro = window.ResizeObserver ? new ResizeObserver(onR) : null;
    ro ? ro.observe(root) : window.addEventListener('resize', onR);
    el.__hgc = inst;
    ALL.add(inst);
    inst.destroy = (d => () => { ALL.delete(inst); d(); })(inst.destroy);
    return inst;
  }
  function placeTip(inst, html, x, y) {
    const { tip, root } = inst;
    tip.innerHTML = html; tip.classList.add('on');
    const W = root.clientWidth, w = tip.offsetWidth, h = tip.offsetHeight;
    let l = x + 14; if (l + w > W) l = x - 14 - w; if (l < 0) l = Math.max(0, Math.min(W - w, x - w / 2));
    const t = Math.max(0, Math.min(y - h / 2, root.clientHeight - h));
    tip.style.transform = `translate(${Math.round(l)}px,${Math.round(t)}px)`;
  }
  const hideTip = inst => inst.tip.classList.remove('on');
  const tipRow = (color, name, val) => `<div class="r"><i style="background:${color}"></i><span>${esc(name)}</span><b>${esc(val)}</b></div>`;
  const ring = (x, y, c, cls = '') => `<g class="${cls}"><circle cx="${f1(x)}" cy="${f1(y)}" r="7" style="fill:${c};fill-opacity:.16"/><circle cx="${f1(x)}" cy="${f1(y)}" r="3.5" style="fill:${c};stroke:${C.panel};stroke-width:1.75"/></g>`;

  /* Header inside the SVG (so PNG export keeps it): title, legend pills, big value + sub line on the right. */
  function header(W, title, main, sub, items) {
    let s = '', y = 0;
    const rw = main ? Math.max(tw(main, 22) + 4, sub ? tw(sub, 11) : 0) : 0;
    if (title) { s += `<text class="hgc-title" x="0" y="14" style="font-size:13px;font-weight:600;fill:${C.text}">${esc(title)}</text>`; y = 26; }
    if (main) {
      s += `<text x="${W}" y="19" text-anchor="end" style="font-size:22px;font-weight:600;letter-spacing:-.02em;fill:${C.text}">${esc(main)}</text>`;
      if (sub) s += `<text class="ax" x="${W}" y="37" text-anchor="end">${esc(sub)}</text>`;
    }
    let x = 0, row = y, lim = W - rw - 12;
    if (items && items.length) {
      for (const it of items) {
        const w = 24 + tw(it.name, 11);
        if (x > 0 && x + w > lim) { x = 0; row += 24; if (row > 30) lim = W; }
        s += `<rect x="${f1(x)}" y="${row}" width="${f1(w)}" height="20" rx="10" style="fill:${C.panel2};stroke:${C.lineSoft}"/>` +
          `<circle cx="${f1(x + 10)}" cy="${row + 10}" r="3.5" style="fill:${it.color}"/>` +
          `<text class="ax" x="${f1(x + 18)}" y="${row + 10}" dy="0.35em" style="fill:${C.text}">${esc(it.name)}</text>`;
        x += w + 6;
      }
      row += 20;
    }
    const h = Math.max(row, main ? (sub ? 42 : 26) : 0);
    return { svg: s, h: h ? h + 14 : 0 };
  }
  // Soft graph-paper grid: fine 8px minor lines, 40px major lines, on a panel-2 wash.
  function gridDefs(id, x, y) {
    return `<pattern id="${id}m" width="8" height="8" x="${x}" y="${y}" patternUnits="userSpaceOnUse"><path class="hgc-gmin" d="M8 .5H.5V8" style="fill:none;stroke-width:1"/></pattern>` +
      `<pattern id="${id}M" width="40" height="40" x="${x}" y="${y}" patternUnits="userSpaceOnUse"><rect width="40" height="40" fill="url(#${id}m)"/><path class="hgc-gmaj" d="M40 .5H.5V40" style="fill:none;stroke-width:1"/></pattern>`;
  }
  const gridRect = (id, x, y, w, h) => `<rect class="hgc-gbg" x="${x}" y="${y}" width="${f1(w)}" height="${f1(h)}" rx="6" style="fill:${C.panel2}"/><rect x="${x}" y="${y}" width="${f1(w)}" height="${f1(h)}" rx="6" fill="url(#${id}M)"/>`;
  const grad = (id, c, a) => `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:${c};stop-opacity:${a}"/><stop offset="1" style="stop-color:${c};stop-opacity:0"/></linearGradient>`;

  /* ---------- LTTB downsampling (largest triangle three buckets) ---------- */
  function lttb(p, n) {
    const L = p.length;
    if (n >= L || n < 3) return p;
    const out = [p[0]], every = (L - 2) / (n - 2);
    let a = 0;
    for (let i = 0; i < n - 2; i++) {
      const s = Math.floor((i + 1) * every) + 1, e = Math.min(Math.floor((i + 2) * every) + 1, L);
      let ax = 0, ay = 0;
      for (let j = s; j < e; j++) { ax += p[j][0]; ay += p[j][1]; }
      const c = e - s; if (c > 0) { ax /= c; ay /= c; } else { ax = p[L - 1][0]; ay = p[L - 1][1]; }
      const rs = Math.floor(i * every) + 1, re = Math.floor((i + 1) * every) + 1, px = p[a][0], py = p[a][1];
      let mx = -1, mi = rs;
      for (let j = rs; j < re; j++) {
        const ar = Math.abs((px - ax) * (p[j][1] - py) - (px - p[j][0]) * (ay - py));
        if (ar > mx) { mx = ar; mi = j; }
      }
      out.push(p[mi]); a = mi;
    }
    out.push(p[L - 1]);
    return out;
  }
  // Split on null values (gaps), then downsample segments proportionally when total > target.
  function rawSegments(points, gapMs) {
    const segs = []; let cur = [], prevT = null;
    for (const pt of points) {
      if (!pt || !ok(pt[1])) { if (cur.length) segs.push(cur); cur = []; prevT = null; continue; }
      if (gapMs && prevT != null && pt[0] - prevT > gapMs && cur.length) { segs.push(cur); cur = []; }
      cur.push(pt); prevT = pt[0];
    }
    if (cur.length) segs.push(cur);
    return segs;
  }
  function downsample(segs, target) {
    const total = segs.reduce((s, g) => s + g.length, 0);
    if (total <= LTTB_MAX && total <= target * 2) return segs;
    const n = Math.min(LTTB_MAX, target);
    return segs.map(g => lttb(g, Math.max(3, Math.round(g.length / total * n))));
  }
  function nearest(pts, t) { // binary search by time
    let lo = 0, hi = pts.length - 1;
    if (hi < 0) return -1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (pts[m][0] < t) lo = m + 1; else hi = m; }
    return lo > 0 && Math.abs(pts[lo - 1][0] - t) <= Math.abs(pts[lo][0] - t) ? lo - 1 : lo;
  }
  // Monotone cubic interpolation (Fritsch-Carlson): smooth, never overshoots the data.
  function mono(P) {
    const n = P.length;
    if (n < 3) return 'M' + P.map(p => f1(p[0]) + ' ' + f1(p[1])).join('L');
    const d = new Array(n - 1), m = new Array(n);
    for (let i = 0; i < n - 1; i++) { const dx = P[i + 1][0] - P[i][0]; d[i] = dx ? (P[i + 1][1] - P[i][1]) / dx : 0; }
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (!d[i]) { m[i] = m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
      if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    let s = 'M' + f1(P[0][0]) + ' ' + f1(P[0][1]);
    for (let i = 0; i < n - 1; i++) {
      const dx = (P[i + 1][0] - P[i][0]) / 3;
      s += 'C' + f1(P[i][0] + dx) + ' ' + f1(P[i][1] + m[i] * dx) + ' ' + f1(P[i + 1][0] - dx) + ' ' + f1(P[i + 1][1] - m[i + 1] * dx) + ' ' + f1(P[i + 1][0]) + ' ' + f1(P[i + 1][1]);
    }
    return s;
  }
  function animateDraw(svg) { // 300ms draw-in, first render only
    const ps = svg.querySelectorAll('path.sl');
    ps.forEach(p => { p.setAttribute('pathLength', '1'); p.style.strokeDasharray = '1 2'; p.style.strokeDashoffset = '1'; });
    svg.querySelectorAll('.ent').forEach(g => g.classList.add('fi'));
    requestAnimationFrame(() => requestAnimationFrame(() => {
      ps.forEach(p => { p.style.transition = 'stroke-dashoffset .3s cubic-bezier(.3,.7,.4,1)'; p.style.strokeDashoffset = '0'; });
      setTimeout(() => ps.forEach(p => { p.removeAttribute('pathLength'); p.style.strokeDasharray = p.style.strokeDashoffset = p.style.transition = ''; }), 360);
    }));
  }

  /* ---------- time axis ---------- */
  const S = 1e3, M = 6e4, H = 36e5, D = 864e5;
  const TSTEPS = [S, 5 * S, 15 * S, 30 * S, M, 5 * M, 10 * M, 15 * M, 30 * M, H, 2 * H, 3 * H, 4 * H, 6 * H, 8 * H, 12 * H, D, 2 * D, 7 * D, 14 * D, 30 * D, 91 * D, 365 * D];
  const DF = {};
  const df = (k, o) => DF[k] || (DF[k] = new Intl.DateTimeFormat(undefined, o));
  const hm = t => new Date(t).getMinutes() ? df('hm', { hour: 'numeric', minute: '2-digit', hour12: true }).format(t) : df('h', { hour: 'numeric', hour12: true }).format(t);
  const hms = t => df('hms', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true }).format(t);
  const wd = t => df('wd', { weekday: 'short' }).format(t) + ' ' + new Date(t).getDate();
  const md = t => df('md', { month: 'short', day: 'numeric' }).format(t);
  const full = t => df('full', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(t);
  const atTime = (t, span) => span > 20 * H ? df('at2', { weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(t) : df('at1', { hour: 'numeric', minute: '2-digit', hour12: true }).format(t);
  function timeTicks(t0, t1, maxN) {
    const span = t1 - t0;
    const step = TSTEPS.find(s => span / s <= maxN) || TSTEPS[TSTEPS.length - 1];
    const out = [];
    if (step < D) {
      const off = new Date(t0).getTimezoneOffset() * M;
      for (let t = Math.ceil((t0 - off) / step) * step + off; t <= t1; t += step) {
        const d = new Date(t), midnight = d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0;
        out.push([t, midnight && span > 6 * H ? wd(d) : step < M ? hms(d) : hm(d)]);
      }
    } else {
      const k = Math.round(step / D), d = new Date(t0); d.setHours(0, 0, 0, 0);
      if (d.getTime() < t0) d.setDate(d.getDate() + 1);
      for (; d.getTime() <= t1; d.setDate(d.getDate() + k)) out.push([d.getTime(), span > 4 * D ? md(d) : wd(d)]);
    }
    return out;
  }
  function rangeText(ms) {
    if (ms >= 2 * D) return Math.round(ms / D) + ' days';
    if (ms >= 2 * H) return Math.round(ms / H) + ' h';
    return Math.max(1, Math.round(ms / M)) + ' min';
  }

  /* One plain sentence per chart, computed from the data. Callers can pass summary: 'text' | fn(prep) | false. */
  function lineSummary(p, o) {
    if (o.summary === false) return '';
    if (typeof o.summary === 'string') return o.summary;
    if (typeof o.summary === 'function') { try { return o.summary(p) || ''; } catch (e) { return ''; } }
    const span = p.t1 - p.t0, live = p.ser.filter(x => x.st);
    if (!live.length) return 'No readings in this time range yet.';
    const f = p.unitC ? temp : p.tipFmt;
    return live.slice(0, 2).map(se => {
      const st = se.st, when = st.maxT != null ? ' at ' + atTime(st.maxT, span) : '';
      if (p.unitC) {
        const mood = st.max < 70 ? 'stayed cool' : st.max < 85 ? 'got warm at times' : 'ran hot at times';
        return `${se.name} ${mood}: average ${f(st.avg)}, hottest ${f(st.max)}${when}.`;
      }
      if (Math.abs(st.max - st.min) < 1e-9) return `${se.name} held steady at ${f(st.max)}.`;
      return `${se.name} averaged ${f(st.avg)}, highest ${f(st.max)}${when}.`;
    }).join(' ');
  }

  /* ---------- line chart ---------- */
  function line(el, opts) {
    let o, prep, hover = null, kIdx = -1, L = {};
    const inst = mount(el, 'line', draw, true);
    function setup(op) {
      o = Object.assign({ height: 240, series: [], thresholds: [] }, op);
      const unitC = isC(o.yUnit);
      const yFmt = o.yFormat || (v => withUnit(fmtNum(v), unitC ? '°C' : o.yUnit));
      const tipFmt = o.tooltipFormat || (unitC ? temp : yFmt);
      let t0 = Infinity, t1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      const ser = o.series.map((s, i) => {
        const pts = s.points || [];
        for (const p of pts) if (p && ok(p[1])) { if (p[0] < t0) t0 = p[0]; if (p[0] > t1) t1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
        const st = stats(pts.map(p => p && p[1]));
        if (st) { let mi = -1; pts.forEach((p, j) => { if (p && ok(p[1]) && (mi < 0 || p[1] > pts[mi][1])) mi = j; }); st.maxT = pts[mi][0]; }
        return { name: s.name || 'Series ' + (i + 1), color: s.color || PALETTE[i % PALETTE.length], pts, raw: rawSegments(pts, o.gapMs || 0), st };
      });
      if (o.xRange) [t0, t1] = o.xRange;
      if (!isFinite(t0)) { t1 = Date.now(); t0 = t1 - H; }
      if (t1 === t0) t1 = t0 + M;
      for (const th of o.thresholds) { y0 = Math.min(y0, th.value); y1 = Math.max(y1, th.value); }
      if (!isFinite(y0)) { y0 = 0; y1 = 1; }
      const pad = (y1 - y0) * 0.06 || 1;
      const master = ser.reduce((m, s) => (s.pts.length > (m ? m.pts.length : -1) ? s : m), null);
      let tol = (t1 - t0) / 200;
      if (master && master.pts.length > 1) tol = Math.max(tol, ((master.pts[master.pts.length - 1][0] - master.pts[0][0]) / (master.pts.length - 1)) * 1.5);
      prep = {
        ser, t0, t1, yFmt, tipFmt, unitC, tol, master,
        y0: o.yMin != null ? o.yMin : y0 >= 0 ? Math.max(0, y0 - pad) : y0 - pad,
        y1: o.yMax != null ? o.yMax : y1 + pad
      };
      inst.setSummary(lineSummary(prep, o));
      inst.root.setAttribute('aria-label', (o.title ? o.title + '. ' : 'Line chart. ') + 'Last ' + rangeText(t1 - t0) + '. ' +
        ser.map(s => s.st ? `${s.name}: min ${tipFmt(s.st.min)}, average ${tipFmt(s.st.avg)}, max ${tipFmt(s.st.max)}` : s.name + ': no data').join('. ') +
        '. Use left and right arrow keys to read values.');
    }
    function headVals() {
      const s0 = prep.ser[0];
      if (!s0 || !s0.st) return ['', ''];
      const v = s0.st.last, dv = v - s0.st.avg;
      if (prep.unitC) { const r = Math.round(dv), who = o.headName !== false && prep.ser.filter(x => x.st).length > 1 ? s0.name + ', ' : ''; return [Math.round(v) + ' °C / ' + toF(v) + ' °F', who + (r > 0 ? '+' : r < 0 ? '-' : '±') + Math.abs(r) + ' °C / ' + Math.abs(Math.round(dv * 9 / 5)) + ' °F vs avg']; }
      const who = o.headName !== false && prep.ser.filter(x => x.st).length > 1 ? s0.name + ', ' : '';
      if (o.deltaFormat) return [prep.yFmt(v), who + o.deltaFormat(dv)];
      return [prep.yFmt(v), who + deltaText(dv, o.yUnit)];
    }
    function draw(W) {
      const p = prep, H0 = o.height, id = 'hgc' + (++uid);
      const [hv, hs] = headVals();
      const hd = header(W, o.title, hv, hs, p.ser.length > 1 || !o.title ? p.ser.map(s => ({ name: s.name, color: s.color })) : null);
      const top = hd.h + 8, bottom = 26, ph = Math.max(60, H0 - top - bottom);
      const yt = niceTicks(p.y0, p.y1, Math.max(4, Math.min(5, Math.floor(ph / 30))));
      const ya = yt[0], yb = yt[yt.length - 1], last = yt.length - 1;
      const ylab = yt.map(v => p.yFmt(v));
      const flab = p.unitC ? yt.map(v => toF(v) + ' °F') : null;
      const left = Math.ceil(Math.max(...ylab.map(s => tw(s, 12)))) + 12;
      const right = flab ? Math.ceil(Math.max(...flab.map(s => tw(s, 12)))) + 12 : 4;
      const pw = Math.max(40, W - left - right), H1 = top + ph + bottom;
      const sx = t => left + (t - p.t0) / (p.t1 - p.t0) * pw, sy = v => top + ph - (v - ya) / (yb - ya) * ph;
      L = { left, top, pw, ph, sx, sy, W };
      let s = `<defs>${gridDefs(id, left, top)}<clipPath id="${id}c"><rect x="${left}" y="${top - 6}" width="${pw}" height="${ph + 8}"/></clipPath></defs>` + hd.svg;
      s += gridRect(id, left, top, pw, ph);
      s += `<line x1="${left}" x2="${left + pw}" y1="${top + ph - 0.5}" y2="${top + ph - 0.5}" style="stroke:${C.line};stroke-width:1"/>`;
      yt.forEach((v, i) => {
        if (i > 0) s += `<line class="gl" x1="${left}" x2="${left + pw}" y1="${f1(Math.round(sy(v)) + 0.5)}" y2="${f1(Math.round(sy(v)) + 0.5)}"/>`;
        const y = f1(Math.min(top + ph - 4, Math.max(top + 6, sy(v))));
        s += `<text class="ax" x="${left - 8}" y="${y}" dy="0.33em" text-anchor="end">${esc(ylab[i])}</text>`;
        if (flab) s += `<text class="ax2" x="${left + pw + 8}" y="${y}" dy="0.33em">${flab[i]}</text>`;
      });
      let lastR = -Infinity;
      for (const [t, lab] of timeTicks(p.t0, p.t1, Math.max(2, Math.floor(pw / 80)))) {
        const x = sx(t), w = tw(lab, 12) / 2;
        if (x - w < left - 4 || x + w > left + pw + right || x - w < lastR + 12) continue;
        lastR = x + w;
        if (x > left + 2 && x < left + pw - 2) s += `<line class="gl" x1="${f1(Math.round(x) + 0.5)}" x2="${f1(Math.round(x) + 0.5)}" y1="${top}" y2="${top + ph}"/>`;
        s += `<text class="ax" x="${f1(x)}" y="${top + ph + 18}" text-anchor="middle">${esc(lab)}</text>`;
      }
      const target = Math.max(90, Math.round(pw * 0.45)); // ~1 point per 2px keeps lines calm
      const barMode = document.documentElement.dataset.chartStyle === 'bars' && o.allowBars !== false;
      let lines = '', dots = '';
      const ends = [];
      const short = v => (p.unitC ? Math.round(v) + ' °C / ' + toF(v) + ' °F' : p.yFmt(v));
      p.ser.forEach((se, k) => {
        se.segs = downsample(se.raw, target);
        let d = '';
        for (const g of se.segs) {
          const P = g.map(q => [sx(q[0]), sy(q[1])]);
          if (P.length === 1) { d += `M${f1(P[0][0] - 1)} ${f1(P[0][1])}h2`; continue; }
          const c = mono(P);
          d += c;
        }
        if (barMode) {
          // Settings > Make it yours > bars: the same readings as columns, averaged into time slots, series side by side
          const n = Math.max(4, Math.min(72, Math.floor(pw / 10), Math.max(...p.ser.map(x => x.pts.filter(q => q && ok(q[1])).length)))), slot = (p.t1 - p.t0) / n, nS = p.ser.length;
          const bw = Math.max(1.5, pw / n * 0.72 / nS), base = sy(Math.max(ya, Math.min(yb, 0)));
          const sum = new Array(n).fill(0), cnt = new Array(n).fill(0);
          for (const q of se.pts) if (q && ok(q[1])) { const b = Math.min(n - 1, Math.max(0, Math.floor((q[0] - p.t0) / slot))); sum[b] += q[1]; cnt[b]++; }
          for (let b = 0; b < n; b++) if (cnt[b]) {
            const v = sum[b] / cnt[b], x = left + (b + 0.5) * (pw / n) - (nS * bw) / 2 + k * bw, y = sy(v);
            lines += `<rect x="${f1(x)}" y="${f1(Math.min(y, base))}" width="${f1(bw)}" height="${f1(Math.max(1, Math.abs(base - y)))}" rx="1" style="fill:${se.color};fill-opacity:.85"/>`;
          }
        } else lines += `<path class="sl" d="${d}" style="stroke:${se.color}"/>`;
        const lp = se.segs.length && se.segs[se.segs.length - 1].slice(-1)[0];
        if (lp && lp[0] >= p.t0 && lp[0] <= p.t1) {
          dots += ring(sx(lp[0]), sy(lp[1]), se.color);
          ends.push({ x: sx(lp[0]), y: sy(lp[1]), v: lp[1], col: se.color });
          // max marker: small dot plus number, unless the max is the latest point (the end label covers it)
          const st = se.st;
          if (st && st.maxT != null && st.max > st.min && Math.abs(sx(st.maxT) - sx(lp[0])) > 46 && st.max !== lp[1]) {
            const mx = sx(st.maxT), my = sy(st.max), lab = 'max ' + short(st.max), hw = tw(lab, 12) / 2 + 2;
            const cx = Math.min(left + pw - hw, Math.max(left + hw, mx)), ly = my - 9 < top + 12 ? my + 18 : my - 9;
            dots += `<circle cx="${f1(mx)}" cy="${f1(my)}" r="3" style="fill:${se.color};stroke:${C.card};stroke-width:1.5"/>` +
              `<text class="vl" x="${f1(cx)}" y="${f1(ly)}" text-anchor="middle" style="fill:${se.color}">${esc(lab)}</text>`;
          }
        }
      });
      // latest value written next to the end of each line, nudged apart so labels never overlap
      ends.sort((a, b) => a.y - b.y);
      let prevE = -Infinity;
      ends.forEach(e => { e.ly = Math.max(e.y - 10 < top + 12 ? e.y + 20 : e.y - 10, prevE + 15); prevE = e.ly; });
      ends.forEach(e => { dots += `<text class="vl" x="${f1(e.x - 8)}" y="${f1(Math.min(top + ph - 4, e.ly))}" text-anchor="end" style="fill:${e.col}">${esc(short(e.v))}</text>`; });
      s += `<g clip-path="url(#${id}c)">`;
      let thl = '';
      const pills = [];
      for (const th of o.thresholds) {
        let lab = th.label || (p.unitC ? temp(th.value) : p.yFmt(th.value));
        if (!/°F/.test(lab)) { // Hari's rule: temperatures always show both units
          if (/°C/.test(lab)) lab = lab.replace(/(-?\d+(?:\.\d+)?)\s*°C/g, (m, n) => temp(parseFloat(n)));
          else if (p.unitC) lab += ' ' + temp(th.value);
        }
        const y = f1(sy(th.value)), col = th.color || C.warn, w = tw(lab, 11) + 16;
        s += `<line x1="${left}" x2="${left + pw}" y1="${y}" y2="${y}" style="stroke:${col};stroke-opacity:.6;stroke-width:1;stroke-dasharray:4 4"/>`;
        pills.push({ y: +y, col, w, lab });
      }
      // Pills never overlap: sorted top to bottom, each at least 20px below the one above, kept inside the plot.
      pills.sort((a, b) => a.y - b.y);
      let prevY = -Infinity;
      pills.forEach(pl => { pl.py = Math.max(pl.y, prevY + 20); prevY = pl.py; });
      const over = pills.length ? pills[pills.length - 1].py - (top + ph - 9) : 0;
      if (over > 0) { let nextY = Infinity; for (let i = pills.length - 1; i >= 0; i--) { pills[i].py = Math.min(pills[i].py - over, nextY - 20); nextY = pills[i].py; } }
      pills.forEach(pl => { pl.py = Math.max(top + 9, pl.py); });
      for (const pl of pills) {
        thl += `<rect x="${f1(left + 6)}" y="${f1(pl.py - 9)}" width="${f1(pl.w)}" height="18" rx="9" style="fill:${C.panel};stroke:${pl.col};stroke-opacity:.6"/>` +
          `<text x="${f1(left + 6 + pl.w / 2)}" y="${f1(pl.py)}" dy="0.35em" text-anchor="middle" style="font-size:11px;font-weight:600;fill:${pl.col}">${esc(pl.lab)}</text>`;
      }
      s += lines + thl + '</g>' + `<g class="ent">${dots}</g>`;
      s += `<g class="hov" style="display:none"><line class="xh" y1="${top}" y2="${top + ph}"/>` + p.ser.map(se => ring(0, 0, se.color, 'hd')).join('') + '</g>' +
        `<rect class="hit" x="${left}" y="${top}" width="${pw}" height="${ph}" style="fill:transparent"/>`;
      const svg = inst.svg;
      svg.setAttribute('viewBox', `0 0 ${W} ${H1}`);
      svg.setAttribute('width', W); svg.setAttribute('height', H1);
      svg.innerHTML = s;
      if (inst.first && !reduced()) animateDraw(svg);
      if (hover != null) show(hover, false);
    }
    function show(t, announce) {
      const p = prep, g = inst.svg.querySelector('.hov');
      if (!g || !p.ser.length) return;
      hover = t;
      let ts = t;
      if (p.master && p.master.pts.length) { const i = nearest(p.master.pts, t); if (i >= 0) ts = p.master.pts[i][0]; }
      const x = f1(Math.round(L.sx(ts)) + 0.5);
      g.style.display = '';
      const xl = g.querySelector('line'); xl.setAttribute('x1', x); xl.setAttribute('x2', x);
      const ds = g.querySelectorAll('g.hd');
      let rows = '', plain = [full(ts)], ymin = Infinity;
      p.ser.forEach((se, k) => {
        const i = nearest(se.pts, ts), pt = i >= 0 ? se.pts[i] : null;
        const v = pt && Math.abs(pt[0] - ts) <= p.tol && ok(pt[1]) ? pt[1] : null;
        if (v == null) ds[k].style.display = 'none';
        else {
          const y = L.sy(v); ds[k].style.display = ''; ymin = Math.min(ymin, y);
          ds[k].querySelectorAll('circle').forEach(c => { c.setAttribute('cx', x); c.setAttribute('cy', f1(y)); });
        }
        const txt = v == null ? 'no data' : p.tipFmt(v, se);
        rows += tipRow(se.color, se.name, txt);
        plain.push(se.name + ' ' + txt);
      });
      placeTip(inst, `<div class="t">${esc(full(ts))}</div>` + rows, +x, isFinite(ymin) ? ymin : L.top + L.ph / 2);
      if (announce) inst.sr.textContent = plain.join(', ');
    }
    function hide() { hover = null; const g = inst.svg.querySelector('.hov'); if (g) g.style.display = 'none'; hideTip(inst); }
    const r = inst.root;
    r.addEventListener('pointermove', e => {
      const b = inst.svg.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
      if (x < L.left || x > L.left + L.pw || y < L.top - 4 || y > L.top + L.ph + 4) return hide();
      show(prep.t0 + (x - L.left) / L.pw * (prep.t1 - prep.t0), false);
    });
    r.addEventListener('pointerleave', hide);
    r.addEventListener('blur', hide);
    r.addEventListener('keydown', e => {
      const k = prep.master && prep.master.segs ? prep.master.segs.flat() : [];
      if (!k.length) return;
      const step = Math.max(1, Math.round(k.length / 100)) * (e.shiftKey ? 10 : 1);
      if (kIdx < 0 || kIdx >= k.length) kIdx = hover != null ? nearest(k, hover) : k.length - 1;
      else if (e.key === 'ArrowLeft') kIdx = Math.max(0, kIdx - step);
      else if (e.key === 'ArrowRight') kIdx = Math.min(k.length - 1, kIdx + step);
      if (e.key === 'Home') kIdx = 0; else if (e.key === 'End') kIdx = k.length - 1;
      else if (e.key === 'Escape') { kIdx = -1; return hide(); }
      else if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      show(k[kIdx][0], true);
    });
    setup(opts);
    inst.redraw(true);
    inst.update = op => { setup(Object.assign({}, o, op)); kIdx = -1; inst.redraw(true); };
    return inst;
  }

  /* ---------- bar chart ---------- */
  function bar(el, opts) {
    let o, act = -1, geo = [];
    const inst = mount(el, 'bar', draw, true);
    const vt = v => withUnit(fmtNum(v), o.unit);
    function setup(op) {
      o = Object.assign({ items: [], unit: '', horizontal: false }, op);
      o.items = asArr(o.items);
      inst.setSummary(barSummary());
      inst.root.setAttribute('aria-label', (o.title || 'Bar chart') + ': ' + (o.items.map(it => `${it.label} ${vt(it.value)}`).join(', ') || 'no data'));
    }
    function barSummary() {
      if (o.summary === false) return '';
      if (typeof o.summary === 'string') return o.summary;
      if (typeof o.summary === 'function') { try { return o.summary(o.items) || ''; } catch (e) { return ''; } }
      const it = o.items.filter(i => ok(+i.value));
      if (!it.length) return 'Nothing recorded yet.';
      const total = it.reduce((a, i) => a + (+i.value || 0), 0);
      if (!total) return 'All zero so far.';
      const top = it.reduce((m, i) => (+i.value > +m.value ? i : m), it[0]);
      if (it.length === 1) return `${top.label}: ${vt(top.value)} so far.`;
      return `Most was ${top.label} with ${vt(top.value)}. Total ${vt(total)} over ${plural(it.length, o.itemNoun || 'item', o.itemNouns)}.`;
    }
    function draw(W) {
      const items = o.items, max = Math.max(0, ...items.map(i => +i.value || 0)) || 1, id = 'hgc' + (++uid);
      const total = items.reduce((a, i) => a + (+i.value || 0), 0);
      const hd = o.title ? header(W, o.title, vt(total), 'total over ' + plural(items.length, o.itemNoun || 'item', o.itemNouns), null) : { svg: '', h: 0 };
      let s = '', H1; geo = [];
      const top = hd.h + 2;
      if (o.horizontal) {
        const rh = 30, bh = 10;
        const labW = Math.min(W * 0.42, Math.max(40, ...items.map(i => i.label.length * 6.6)) + 14);
        const valW = Math.max(36, ...items.map(i => tw(vt(i.value)))) + 10;
        const aw = Math.max(20, W - labW - valW), maxC = Math.floor((labW - 14) / 6.6);
        H1 = top + items.length * rh + 6;
        s += `<defs>${gridDefs(id, labW, top)}</defs>` + gridRect(id, labW - 6, top, W - labW + 6, items.length * rh + 6);
        items.forEach((it, i) => {
          const y = top + 3 + i * rh, w = Math.max(3, (+it.value || 0) / max * aw), col = it.color || C.accent, cy = y + rh / 2, r = bh / 2;
          const lab = it.label.length > maxC ? it.label.slice(0, maxC - 1) + '…' : it.label;
          s += `<g class="b"><text x="0" y="${cy}" dy="0.35em" style="font-size:12px;fill:${C.text}">${esc(lab)}</text>` +
            `<path d="M${labW} ${f1(cy - r)}H${f1(labW + w - r)}A${r} ${r} 0 0 1 ${f1(labW + w - r)} ${f1(cy + r)}H${labW}Z" style="fill:${col};fill-opacity:.8"/>` +
            `<text class="ax bvl keep" x="${f1(labW + w + 8)}" y="${cy}" dy="0.35em" style="fill:${C.text};font-weight:600">${esc(vt(it.value))}</text></g>`;
          geo.push({ x: 0, y, w: W, h: rh, cx: labW + w, cy });
        });
      } else {
        H1 = o.height || 240;
        const yt = niceTicks(0, max, 4, items.every(i => Number.isInteger(+i.value))), yb = yt[yt.length - 1], last = yt.length - 1;
        const ylab = yt.map(v => vt(v));
        const left = Math.max(...ylab.map(v => tw(v, 12))) + 12, bot = 26, ph = H1 - top - bot - 8, pw = W - left, y0 = top + 8;
        s += `<defs>${gridDefs(id, left, y0)}</defs>` + gridRect(id, left, y0, pw, ph);
        s += `<line x1="${left}" x2="${W}" y1="${y0 + ph - 0.5}" y2="${y0 + ph - 0.5}" style="stroke:${C.line}"/>`;
        yt.forEach((v, i) => {
          if (i > 0) { const gy = f1(Math.round(y0 + ph - v / yb * ph) + 0.5); s += `<line class="gl" x1="${left}" x2="${W}" y1="${gy}" y2="${gy}"/>`; }
          const y = f1(Math.min(y0 + ph - 4, Math.max(y0 + 6, y0 + ph - v / yb * ph)));
          s += `<text class="ax" x="${left - 8}" y="${y}" dy="0.33em" text-anchor="end">${esc(ylab[i])}</text>`;
        });
        const slot = pw / Math.max(1, items.length), bw = Math.min(28, slot * 0.6), maxC = Math.max(2, Math.floor(slot / 7));
        const iMax = items.reduce((m, it, i) => (+it.value > +items[m].value ? i : m), 0), iLast = items.length - 1;
        items.forEach((it, i) => {
          const h = Math.max(2, (+it.value || 0) / yb * ph), x = left + i * slot + (slot - bw) / 2, y = y0 + ph - h, col = it.color || C.accent;
          const r = Math.min(6, bw / 2, h), lab = it.label.length > maxC ? it.label.slice(0, maxC - 1) + '…' : it.label;
          s += `<g class="b"><path d="M${f1(x)} ${f1(y0 + ph)}V${f1(y + r)}Q${f1(x)} ${f1(y)} ${f1(x + r)} ${f1(y)}H${f1(x + bw - r)}Q${f1(x + bw)} ${f1(y)} ${f1(x + bw)} ${f1(y + r)}V${f1(y0 + ph)}Z" style="fill:${col};fill-opacity:.8"/>` +
            `<text class="ax bvl${i === iMax || i === iLast ? ' keep' : ''}" x="${f1(x + bw / 2)}" y="${f1(y - 7)}" text-anchor="middle" style="${i === iMax || i === iLast ? '' : 'display:none;'}fill:${C.text};font-weight:600">${esc(vt(it.value))}</text>` +
            `<text class="ax" x="${f1(x + bw / 2)}" y="${H1 - 6}" text-anchor="middle">${esc(lab)}</text></g>`;
          geo.push({ x: left + i * slot, y: y0, w: slot, h: ph + bot, cx: x + bw / 2, cy: y });
        });
      }
      s = hd.svg + s;
      inst.svg.setAttribute('viewBox', `0 0 ${W} ${H1}`);
      inst.svg.setAttribute('width', W); inst.svg.setAttribute('height', H1);
      inst.svg.innerHTML = s;
      if (inst.first && !reduced()) inst.svg.querySelectorAll('g.b').forEach(g => g.classList.add('fi'));
      if (act >= 0) pick(act, false);
    }
    function pick(i, announce) {
      act = i;
      inst.svg.querySelectorAll('g.b').forEach((g, k) => {
        g.querySelector('path').style.fillOpacity = i < 0 ? '.8' : k === i ? '1' : '.55';
        const bv = g.querySelector('.bvl'); bv.style.display = k === i || bv.classList.contains('keep') ? '' : 'none';
      });
      if (i < 0) { hideTip(inst); return; }
      const it = o.items[i], g = geo[i];
      placeTip(inst, `<div class="t">${esc(it.label)}</div>` + tipRow(it.color || C.accent, o.unit === 'h' ? 'Hours' : 'Value', vt(it.value)), g.cx, g.cy);
      if (announce) inst.sr.textContent = it.label + ' ' + vt(it.value);
    }
    const r = inst.root;
    r.addEventListener('pointermove', e => {
      const b = inst.svg.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
      const i = geo.findIndex(g => x >= g.x && x <= g.x + g.w && y >= g.y && y <= g.y + g.h);
      if (i !== act) pick(i, false);
    });
    r.addEventListener('pointerleave', () => pick(-1));
    r.addEventListener('blur', () => pick(-1));
    r.addEventListener('keydown', e => {
      const n = o.items.length;
      if (!n) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') pick(act < 0 ? 0 : Math.min(n - 1, act + 1), true);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') pick(act < 0 ? n - 1 : Math.max(0, act - 1), true);
      else if (e.key === 'Escape') pick(-1);
      else return;
      e.preventDefault();
    });
    setup(opts);
    inst.redraw(true);
    inst.update = op => { setup(Object.assign({}, o, op)); act = -1; inst.redraw(true); };
    return inst;
  }

  /* ---------- sparkline ---------- */
  function spark(el, values, opts) {
    let o, vals;
    const inst = mount(el, 'spark', draw, false);
    inst.root.style.display = 'block';
    function setup(v, op) {
      vals = asArr(v).map(x => (ok(x) ? +x : null));
      if (vals.length > LTTB_MAX) {
        const segs = downsample(rawSegments(vals.map((y, i) => [i, y]), 0), LTTB_MAX), out = [];
        segs.forEach((g, k) => { if (k) out.push(null); out.push(...g.map(p => p[1])); });
        vals = out;
      }
      o = Object.assign({ color: C.accent, height: 28 }, op);
      const st = stats(vals), fmt = o.format || (isC(o.unit) ? temp : v2 => withUnit(fmtNum(v2), o.unit));
      inst.root.setAttribute('aria-label', (o.label || 'Sparkline') + (st ? `: min ${fmt(st.min)}, average ${fmt(st.avg)}, max ${fmt(st.max)}, latest ${fmt(st.last)}` : ': no data'));
      // Small number caption so a sparkline is never an unlabelled squiggle (callers with their own min/max can pass caption: false).
      if (o.caption !== false) {
        if (!inst.cap) { inst.cap = document.createElement('div'); inst.cap.className = 'hgc-spcap'; el.appendChild(inst.cap); }
        const sf = isC(o.unit) ? (x => Math.round(x) + ' °C / ' + toF(x) + ' °F') : fmt;
        inst.cap.textContent = st ? 'Low ' + sf(st.min) + ', high ' + sf(st.max) : '';
      }
    }
    function draw(W) {
      const Hh = o.height, n = vals.length, id = 'hgc' + (++uid);
      let s = '';
      const st = stats(vals);
      if (st && n > 1) {
        let lo = o.min != null ? o.min : st.min, hi = o.max != null ? o.max : st.max;
        // Minimum visible range so a 1 degree wobble does not look like a big wave.
        const minR = o.minRange != null ? o.minRange : isC(o.unit) ? 6 : o.unit === '%' ? 10 : Math.abs((lo + hi) / 2) * 0.08;
        if (hi - lo < minR) { const mid = (lo + hi) / 2; lo = mid - minR / 2; hi = mid + minR / 2; if (st.min >= 0 && lo < 0) { hi -= lo; lo = 0; } }
        const sp = hi - lo || 1, pad = 4;
        const sx = i => 1 + i / (n - 1) * (W - pad - 2), sy = v => pad + (1 - (v - lo) / sp) * (Hh - pad * 2);
        const step = Math.max(1, Math.floor(n / Math.max(30, W / 2))); // keep it calm: ~1 point per 2px
        let d = '', a = '', seg = [];
        const flush = () => {
          if (seg.length > 1) { const c = mono(seg); d += c; a += c + `L${f1(seg[seg.length - 1][0])} ${Hh}L${f1(seg[0][0])} ${Hh}Z`; }
          seg = [];
        };
        const idx = [];
        for (let i = 0; i < n; i += step) idx.push(i);
        if (idx[idx.length - 1] !== n - 1) idx.push(n - 1);
        for (const i of idx) { if (vals[i] == null) flush(); else seg.push([sx(i), sy(vals[i])]); }
        flush();
        s = `<path class="sl" d="${d}" style="stroke:${o.color};stroke-width:1.75"/>`;
        if (vals[n - 1] != null) s += `<circle cx="${f1(sx(n - 1))}" cy="${f1(sy(vals[n - 1]))}" r="2.5" style="fill:${o.color};stroke:${C.panel};stroke-width:1.5"/>`;
      }
      inst.svg.setAttribute('viewBox', `0 0 ${W} ${Hh}`);
      inst.svg.setAttribute('width', W); inst.svg.setAttribute('height', Hh);
      inst.svg.innerHTML = s;
    }
    setup(values, opts);
    inst.redraw(true);
    inst.update = (v, op) => { setup(v, Object.assign({}, o, op)); inst.redraw(true); };
    return inst;
  }

  /* ---------- gauge (thin 270-degree ring) ---------- */
  function gauge(el, opts) {
    let o;
    const inst = mount(el, 'gauge', draw, false);
    const cx = 70, cy = 64, R = 50, A0 = 135, SW = 270;
    const pt = a => { const r = a * Math.PI / 180; return [cx + R * Math.cos(r), cy + R * Math.sin(r)]; };
    function setup(op) {
      o = Object.assign({ value: null, max: 100, min: 0, label: '', unit: '', size: 150 }, op);
      inst.root.style.width = o.size + 'px';
      const v = o.value, txt = isC(o.unit) ? temp(v) : withUnit(fmtNum(v), o.unit);
      const lvl = ok(v) && o.crit != null && v >= o.crit ? ', critical' : ok(v) && o.warn != null && v >= o.warn ? ', warning' : '';
      inst.root.setAttribute('aria-label', `${o.label || 'Gauge'}: ${txt} of ${withUnit(fmtNum(o.max), isC(o.unit) ? '°C' : o.unit)}${lvl}`);
    }
    function draw() {
      const v = o.value, span = (o.max - o.min) || 1, frac = ok(v) ? Math.max(0, Math.min(1, (v - o.min) / span)) : 0;
      const col = !ok(v) ? C.muted : o.crit != null && v >= o.crit ? C.bad : o.warn != null && v >= o.warn ? C.warn : C.accent;
      const [x0, y0] = pt(A0), [x1, y1] = pt(A0 + SW), arc = `M${f1(x0)} ${f1(y0)}A${R} ${R} 0 1 1 ${f1(x1)} ${f1(y1)}`;
      let s = `<path d="${arc}" style="fill:none;stroke:${C.lineSoft};stroke-width:8;stroke-linecap:round"/>`;
      if (frac > 0) s += `<path d="${arc}" pathLength="100" style="fill:none;stroke:${col};stroke-width:8;stroke-linecap:round;stroke-dasharray:${f1(frac * 100)} 200"/>`;
      for (const [th, c] of [[o.warn, C.warn], [o.crit, C.bad]]) {
        if (th == null) continue;
        const a = (A0 + SW * Math.max(0, Math.min(1, (th - o.min) / span))) * Math.PI / 180;
        s += `<line x1="${f1(cx + (R + 7) * Math.cos(a))}" y1="${f1(cy + (R + 7) * Math.sin(a))}" x2="${f1(cx + (R + 10) * Math.cos(a))}" y2="${f1(cy + (R + 10) * Math.sin(a))}" style="stroke:${c};stroke-opacity:.7;stroke-width:1.5;stroke-linecap:round"/>`;
      }
      const c = isC(o.unit), main = ok(v) ? (c ? Math.round(v) : fmtNum(v)) : 'n/a', u = c ? '°C' : o.unit;
      s += `<text x="${cx}" y="${cy + 5}" text-anchor="middle" style="font-size:26px;font-weight:600;letter-spacing:-.03em;fill:${C.text}">${esc(main)}<tspan style="font-size:11px;font-weight:500;letter-spacing:0;fill:${C.muted}" dx="2">${esc(u || '')}</tspan></text>`;
      if (c && ok(v)) s += `<text class="ax" x="${cx}" y="${cy + 22}" text-anchor="middle">${toF(v)} °F</text>`;
      if (o.label) s += `<text x="${cx}" y="${cy + 56}" text-anchor="middle" style="font-size:12px;font-weight:500;fill:${C.muted}">${esc(o.label)}</text>`;
      inst.svg.setAttribute('viewBox', '0 0 140 126');
      inst.svg.removeAttribute('width'); inst.svg.removeAttribute('height');
      inst.svg.innerHTML = s;
    }
    setup(opts);
    inst.redraw(true);
    inst.update = op => { setup(Object.assign({}, o, typeof op === 'number' ? { value: op } : op)); inst.redraw(true); };
    return inst;
  }

  /* ---------- export ---------- */
  function download(blob, name) {
    const a = document.createElement('a'), url = URL.createObjectURL(blob);
    a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  function exportCSV(filename, series) {
    series = series || [];
    const cols = series.map(s => new Map((s.points || []).filter(Boolean).map(p => [p[0], p[1]])));
    const ts = Array.from(new Set(series.flatMap(s => (s.points || []).filter(Boolean).map(p => p[0])))).sort((a, b) => a - b);
    const q = v => /[",\n]/.test(v) ? '"' + String(v).replace(/"/g, '""') + '"' : v;
    const rows = ['timestamp,' + series.map(s => q(s.name || '')).join(',')];
    for (const t of ts) rows.push(new Date(t).toISOString() + ',' + cols.map(m => { const v = m.get(t); return ok(v) ? v : ''; }).join(','));
    download(new Blob(['﻿' + rows.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' }), filename || 'chart.csv');
  }
  const PROPS = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'opacity', 'fill-opacity',
    'stop-color', 'stop-opacity', 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'paint-order', 'display'];
  function resolveColor(expr) {
    const d = document.createElement('div');
    d.style.cssText = 'position:absolute;visibility:hidden;color:' + expr;
    document.body.appendChild(d); const c = getComputedStyle(d).color; d.remove(); return c;
  }
  function exportPNG(el, filename, opts) {
    return new Promise((resolve, reject) => {
      const src = el && (el.tagName && el.tagName.toLowerCase() === 'svg' ? el : el.querySelector('svg'));
      if (!src) return reject(new Error('HGCharts.exportPNG: no chart svg found'));
      const box = src.getBoundingClientRect(), W = Math.round(box.width), Hh = Math.round(box.height), sc = (opts && opts.scale) || 2;
      const clone = src.cloneNode(true), a = [src, ...src.querySelectorAll('*')], b = [clone, ...clone.querySelectorAll('*')];
      a.forEach((n, i) => { // inline computed styles so CSS vars/classes survive serialization
        const cs = getComputedStyle(n), st = b[i].style;
        for (const p of PROPS) { const v = cs.getPropertyValue(p); if (!/^url\(/.test(v)) st.setProperty(p, v); }
        st.removeProperty('transition'); st.removeProperty('stroke-dashoffset'); st.removeProperty('animation');
        if (n.tagName === 'text' || n.tagName === 'tspan') st.setProperty('font-variant-numeric', 'tabular-nums');
      });
      clone.querySelectorAll('.hov,.hit').forEach(n => n.remove());
      clone.querySelectorAll('[pathLength]').forEach(n => { if (n.classList.contains('sl')) { n.removeAttribute('pathLength'); n.style.strokeDasharray = ''; } });
      clone.setAttribute('width', W); clone.setAttribute('height', Hh);
      const bg = (opts && opts.background) || resolveColor(C.card) || '#fff';
      const xml = new XMLSerializer().serializeToString(clone);
      const img = new Image();
      img.onload = () => {
        const pad = 16, cv = document.createElement('canvas');
        cv.width = (W + pad * 2) * sc; cv.height = (Hh + pad * 2) * sc;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = bg; ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.drawImage(img, pad * sc, pad * sc, W * sc, Hh * sc);
        cv.toBlob(bl => { if (!bl) return reject(new Error('PNG encode failed')); download(bl, filename || 'chart.png'); resolve(bl); }, 'image/png');
      };
      img.onerror = () => reject(new Error('SVG render failed'));
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    });
  }

  window.HGCharts = { line, bar, spark, gauge, exportCSV, exportPNG, temp, fmt: fmtNum, lttb, asArr, plural, colors: C, version: '1.2.0' };
})();
