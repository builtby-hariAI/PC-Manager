/* PC Manager - Storage view module. Offline and read-only: it only reads sizes, it never deletes anything. */
(function () {
  'use strict';
  window.HGViews = window.HGViews || {};

  var ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><circle cx="7" cy="7.5" r=".8" fill="currentColor"/><circle cx="7" cy="16.5" r=".8" fill="currentColor"/><path d="M12 7.5h6M12 16.5h6"/></svg>';
  var NS = 'http://www.w3.org/2000/svg';
  /* Only the shell's accent, rust and slate, at a few strengths. Index 0 is the strongest. */
  function tint(v, p) { return p >= 100 ? 'var(' + v + ')' : 'color-mix(in srgb, var(' + v + ') ' + p + '%, var(--card, var(--panel)))'; }
  var STEPS = [100, 72, 52, 38, 28];
  var PAL = [];
  STEPS.forEach(function (p) { PAL.push(tint('--accent', p)); PAL.push(tint('--rust', p)); });
  var OTHER_COLOR = tint('--muted', 40);
  var TYPE_META = [
    ['video', 'Video', tint('--rust', 100)], ['images', 'Images', tint('--rust', 55)], ['games', 'Games', tint('--accent', 100)],
    ['models', 'AI models', tint('--accent', 55)], ['code', 'Code', tint('--accent', 30)], ['other', 'Other', tint('--muted', 60)]
  ];
  /* Treemap tiles are soft washes so labels stay readable in dark and light. Strength falls with rank. */
  var TM_STEPS = [34, 26, 20, 15, 11];
  var TM_RUST = [26, 20, 16, 12, 9];
  function tileFill(i, other) {
    if (other) return tint('--muted', 14);
    var k = Math.min(TM_STEPS.length - 1, Math.floor(i / 2));
    return i % 2 ? tint('--rust', TM_RUST[k]) : tint('--accent', TM_STEPS[k]);
  }
  function tileEdge(i, other) { return other ? tint('--muted', 34) : tint(i % 2 ? '--rust' : '--accent', 55); }
  var BTN_IC = {
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    open: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    csv: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    png: '<path d="M12 4v11M7 10l5 5 5-5"/><path d="M5 20h14"/>'
  };
  function bi(k) { return '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + BTN_IC[k] + '</svg>'; }

  var S = null; // view state

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function fmtBytes(b) {
    if (b == null || !isFinite(b)) return 'n/a';
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0, v = Math.abs(b);
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)) + ' ' + u[i];
  }
  function pct(a, b) { return b > 0 ? Math.round(a / b * 100) : 0; }
  /* Accepts an array, a single object, or PowerShell's {value:[...],Count:n}; always returns an array. */
  function asArr(x) {
    if (Array.isArray(x)) return x;
    if (x == null || x === '') return [];
    if (typeof x === 'object' && Array.isArray(x.value)) return x.value;
    return [x];
  }
  var LAUNCHERS = [[/^riot games$/i, 'Riot Games (Riot Client)'], [/^steam(library)?$/i, 'Steam (Steam library)'], [/^epic( games)?$/i, 'Epic Games (Epic library)'],
    [/^battle\.net$/i, 'Battle.net (Blizzard)'], [/^ubisoft( game launcher)?$/i, 'Ubisoft (Ubisoft Connect)'], [/^rockstar games$/i, 'Rockstar Games (Rockstar Launcher)'],
    [/^(ea games|electronic arts)$/i, 'EA (EA app)'], [/^gog( galaxy| games)?$/i, 'GOG (GOG Galaxy)'], [/^xboxgames$/i, 'Xbox games (Xbox app)'], [/^games$/i, 'Games (all installed games)']];
  function launcherLabel(name) {
    var n = String(name || '').trim();
    for (var i = 0; i < LAUNCHERS.length; i++) if (LAUNCHERS[i][0].test(n)) return LAUNCHERS[i][1];
    return null;
  }
  function normalize(d) {
    d = d && typeof d === 'object' ? d : {};
    ['drives', 'folders', 'models', 'history'].forEach(function (k) { d[k] = asArr(d[k]).filter(function (x) { return x && typeof x === 'object'; }); });
    d.folders.forEach(function (f) {
      f.children = asArr(f.children).filter(Boolean);
      // No individual game titles anywhere: a game launcher folder is shown as one block with its total size.
      var L = launcherLabel(f.name);
      if (L) { f.children = []; f.name = L; }
      else if (/(^|[\\/])(games|steamapps|steamlibrary|xboxgames)([\\/]|$)/i.test(String(f.path || ''))) f.children = [];
    });
    return d;
  }
  function charts() { return (S && S.ctx && S.ctx.charts) || window.HGCharts || null; }
  function toast(m) { try { if (S && S.ctx && S.ctx.toast) S.ctx.toast(m); } catch (e) {} }
  function fmtTemp(c) {
    if (c == null || !(c > 0)) return 'n/a';
    try { if (S.ctx && typeof S.ctx.temp === 'function') return S.ctx.temp(c); } catch (e) {}
    return Math.round(c) + ' °C / ' + Math.round(c * 9 / 5 + 32) + ' °F';
  }
  function tip(text) { return '<span class="hg-st-i" tabindex="0" role="note" title="' + esc(text) + '" aria-label="' + esc(text) + '">ⓘ</span>'; }

  /* ---------------- squarified treemap (Bruls, Huizing, van Wijk) ---------------- */
  function worst(row, side, sum) {
    var mx = -Infinity, mn = Infinity;
    for (var i = 0; i < row.length; i++) { var a = row[i].area; if (a > mx) mx = a; if (a < mn) mn = a; }
    var s2 = sum * sum, w2 = side * side;
    return Math.max(w2 * mx / s2, s2 / (w2 * mn));
  }
  function squarify(items, x, y, w, h) {
    var total = 0, out = [];
    items = items.filter(function (d) { return d.value > 0; }).sort(function (a, b) { return b.value - a.value; });
    items.forEach(function (d) { total += d.value; });
    if (!total || w <= 0 || h <= 0) return out;
    var scale = (w * h) / total;
    var nodes = items.map(function (d) { return { d: d, area: d.value * scale }; });
    var rect = { x: x, y: y, w: w, h: h }, row = [], rowSum = 0;
    function layoutRow() {
      var horiz = rect.w >= rect.h, side = horiz ? rect.h : rect.w, thick = rowSum / side, off = 0;
      row.forEach(function (n) {
        var len = n.area / thick;
        if (horiz) out.push({ d: n.d, x: rect.x, y: rect.y + off, w: thick, h: len });
        else out.push({ d: n.d, x: rect.x + off, y: rect.y, w: len, h: thick });
        off += len;
      });
      if (horiz) { rect.x += thick; rect.w -= thick; } else { rect.y += thick; rect.h -= thick; }
      row = []; rowSum = 0;
    }
    var i = 0;
    while (i < nodes.length) {
      var n = nodes[i], side = Math.min(rect.w, rect.h);
      if (!row.length || worst(row.concat([n]), side, rowSum + n.area) <= worst(row, side, rowSum)) { row.push(n); rowSum += n.area; i++; }
      else layoutRow();
    }
    if (row.length) layoutRow();
    return out;
  }

  function svgEl(tag, attrs) {
    var e = document.createElementNS(NS, tag);
    for (var k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
    return e;
  }

  // The 'G:' slot is the second SSD (Data drive): it shows whichever letter the server reports ({{GAMES_DRIVE}} before the move, D: after).
  function realLetter(slot) {
    if (slot !== 'G:' || !S || !S.data) return slot;
    var x = asArr(S.data.drives).filter(function (d) { return d.letter && d.letter !== 'C:'; })[0];
    return x ? x.letter : slot;
  }

  function driveItems(slot) {
    var letter = realLetter(slot);
    var d = S.data, drive = asArr(d.drives).filter(function (x) { return x.letter === letter; })[0];
    var folders = asArr(d.folders).filter(function (f) { return f.drive === letter; });
    var drill = S.drill[slot];
    if (drill) {
      var f = folders.filter(function (x) { return x.name === drill; })[0];
      if (!f) { S.drill[slot] = null; return driveItems(slot); }
      return { title: letter + '\\' + (f.path ? f.path.replace(/^[A-Z]:\\/i, '') : f.name), total: f.bytes,
        items: (f.children || []).map(function (c) { return { name: c.name, value: c.bytes, drill: false }; }) };
    }
    var items = folders.map(function (f) { return { name: f.name, value: f.bytes, drill: (f.children || []).length > 0, partial: f.partial }; });
    var sum = 0; folders.forEach(function (f) { sum += f.bytes || 0; });
    if (drive && drive.usedBytes > sum) items.push({ name: 'Everything else', value: drive.usedBytes - sum, color: OTHER_COLOR, drill: false, other: true });
    return { title: letter + ' used space', total: drive ? drive.usedBytes : sum, items: items };
  }

  function drawTreemap(letter) {
    var host = S.root.querySelector('[data-tm="' + letter + '"]');
    if (!host) return;
    var W = Math.max(280, Math.round(host.clientWidth || 600)), H = Math.round(Math.max(220, Math.min(380, W * 0.55)));
    var model = driveItems(letter);
    var crumb = S.root.querySelector('[data-crumb="' + letter + '"]');
    if (crumb) crumb.innerHTML = S.drill[letter]
      ? '<button class="hg-st-link" data-up="' + letter + '">' + esc(realLetter(letter)) + ' drive</button><span class="hg-st-sep">/</span><b>' + esc(S.drill[letter]) + '</b><span class="hg-st-crumbsize">' + fmtBytes(model.total) + '</span>'
      : '<b>' + esc(realLetter(letter)) + ' drive</b><span class="hg-st-crumbsize">' + fmtBytes(model.total) + ' used</span><span class="hg-st-hint">Click a block to look inside</span>';
    var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', height: H, role: 'img', 'aria-label': 'Treemap of ' + model.title, 'class': 'hg-st-tmsvg', xmlns: NS });
    var rects = squarify(model.items, 0, 0, W, H);
    if (!rects.length) {
      var t = svgEl('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', 'class': 'hg-st-tm-empty' }); t.textContent = 'No folder sizes yet'; svg.appendChild(t);
    }
    var rank = 0;
    rects.forEach(function (r) {
      var ri = r.d.other ? -1 : rank++;
      var g = svgEl('g', { 'class': 'hg-st-tile' + (r.d.drill ? ' hg-st-can' : ''), tabindex: r.d.drill ? '0' : null, role: r.d.drill ? 'button' : null, 'data-name': r.d.name });
      var title = svgEl('title', {}); title.textContent = r.d.name + ': ' + fmtBytes(r.d.value) + ' (' + pct(r.d.value, model.total) + '%)' + (r.d.partial ? ', scan stopped early' : '') + (r.d.drill ? '. Click to look inside.' : '');
      g.appendChild(title);
      var rw = Math.max(0, r.w - 2), rh = Math.max(0, r.h - 2), rad = Math.min(6, rw / 2, rh / 2);
      g.appendChild(svgEl('rect', { x: r.x + 1, y: r.y + 1, width: rw, height: rh, rx: rad, 'class': 'hg-st-rect', style: 'fill:' + tileFill(ri, r.d.other) + ';stroke:' + tileEdge(ri, r.d.other) }));
      if (r.w > 64 && r.h > 40) {
        var max = Math.floor((r.w - 20) / 6.4), nm = r.d.name.length > max ? r.d.name.slice(0, Math.max(1, max - 1)) + '...' : r.d.name;
        var a = svgEl('text', { x: r.x + 10, y: r.y + 21, 'class': 'hg-st-tl' }); a.textContent = nm; g.appendChild(a);
        if (r.h > 56) { var b = svgEl('text', { x: r.x + 10, y: r.y + 37, 'class': 'hg-st-ts' }); b.textContent = fmtBytes(r.d.value) + (r.w > 120 ? '  ' + pct(r.d.value, model.total) + '%' : ''); g.appendChild(b); }
      }
      svg.appendChild(g);
    });
    host.innerHTML = ''; host.appendChild(svg);
  }

  /* ---------------- donut ---------------- */
  function drawDonut() {
    var host = S.root.querySelector('.hg-st-donut'), leg = S.root.querySelector('.hg-st-legend');
    if (!host) return;
    var t = S.data.types || {}, total = 0;
    var parts = TYPE_META.map(function (m) { var v = +t[m[0]] || 0; total += v; return { key: m[0], name: m[1], color: m[2], value: v }; });
    var C = 88, R = 80, SW = 12, CIRC = 2 * Math.PI * R, GAP = 3;
    var svg = svgEl('svg', { viewBox: '0 0 176 176', width: 176, height: 176, role: 'img', 'aria-label': 'File types by size', xmlns: NS, 'class': 'hg-st-donutsvg' });
    svg.appendChild(svgEl('circle', { cx: C, cy: C, r: R, fill: 'none', 'stroke-width': SW, 'class': 'hg-st-ring' }));
    var live = parts.filter(function (p) { return p.value > 0; }), multi = live.length > 1, off = 0;
    live.forEach(function (p) {
      var frac = p.value / total;
      /* Round caps add SW/2 at each end, so each arc is shortened by SW plus the gap and nudged forward. */
      var len = multi ? Math.max(0.01, frac * CIRC - SW - GAP) : CIRC;
      var arc = svgEl('circle', { cx: C, cy: C, r: R, fill: 'none', 'stroke-width': SW, 'stroke-linecap': multi ? 'round' : 'butt', 'class': 'hg-st-slice',
        'stroke-dasharray': len + ' ' + CIRC, 'stroke-dashoffset': -(off * CIRC + (multi ? SW / 2 + GAP / 2 : 0)), transform: 'rotate(-90 ' + C + ' ' + C + ')', style: 'stroke:' + p.color });
      var ti = svgEl('title', {}); ti.textContent = p.name + ': ' + fmtBytes(p.value) + ' (' + pct(p.value, total) + '%)'; arc.appendChild(ti);
      svg.appendChild(arc); off += frac;
    });
    var big = fmtBytes(total).split(' ');
    var t1 = svgEl('text', { x: C, y: C + 4, 'text-anchor': 'middle', 'class': 'hg-st-dc1' }); t1.textContent = big[0];
    if (big[1]) { var tu = svgEl('tspan', { 'class': 'hg-st-dcu', dx: 3 }); tu.textContent = big[1]; t1.appendChild(tu); }
    var t2 = svgEl('text', { x: C, y: C + 24, 'text-anchor': 'middle', 'class': 'hg-st-dc2' }); t2.textContent = 'scanned';
    svg.appendChild(t1); svg.appendChild(t2);
    host.innerHTML = ''; host.appendChild(svg);
    var top = 0; parts.forEach(function (p) { if (p.value > top) top = p.value; });
    if (leg) leg.innerHTML = parts.slice().sort(function (a, b) { return b.value - a.value; }).map(function (p) {
      return '<li><span class="hg-st-sw" style="background:' + p.color + '"></span><span class="hg-st-lname">' + esc(p.name) + '</span>' +
        '<span class="hg-st-lbar"><i style="width:' + (top ? p.value / top * 100 : 0).toFixed(1) + '%;background:' + p.color + '"></i></span>' +
        '<b>' + fmtBytes(p.value) + '</b><span class="hg-st-lpct">' + pct(p.value, total) + '%</span></li>';
    }).join('');
  }

  /* ---------------- top 10, drives, models ---------------- */
  function topFolders() {
    var list = [];
    asArr(S.data.folders).forEach(function (f) {
      var kids = asArr(f.children);
      if (!kids.length) list.push({ name: f.name, where: f.drive, bytes: f.bytes });
      kids.forEach(function (c) { if (c.name !== '(files here)') list.push({ name: c.name, where: f.drive + '\\' + (f.path || f.name).replace(/^[A-Z]:\\/i, ''), bytes: c.bytes }); });
    });
    return list.sort(function (a, b) { return b.bytes - a.bytes; }).slice(0, 10);
  }
  function renderTop() {
    var box = S.root.querySelector('.hg-st-top'); if (!box) return;
    var top = topFolders(), mx = top.length ? top[0].bytes : 1;
    box.innerHTML = top.length ? top.map(function (t, i) {
      return '<li><span class="hg-st-rank">' + (i + 1) + '</span><div class="hg-st-tname"><b>' + esc(t.name) + '</b><span class="hg-st-muted">' + esc(t.where) + '</span>' +
        '<div class="hg-st-bar"><span style="width:' + Math.max(2, t.bytes / mx * 100).toFixed(1) + '%"></span></div></div><span class="hg-st-tval">' + fmtBytes(t.bytes) + '</span></li>';
    }).join('') : '<li class="hg-st-muted">No folders scanned yet.</li>';
  }
  function renderDrives() {
    var box = S.root.querySelector('.hg-st-drives'); if (!box) return;
    box.innerHTML = asArr(S.data.drives).map(function (d) {
      var p = pct(d.usedBytes, d.totalBytes), cls = p >= 90 ? ' hg-st-bad' : p >= 80 ? ' hg-st-warn' : '';
      var health = d.lifePct == null ? 'n/a' : Math.round(d.lifePct) + '% life left';
      return '<div class="hg-st-drive' + cls + '"><div class="hg-st-dhead"><div class="hg-st-dname"><b><span class="hg-st-letter">' + esc(d.letter) + '</span> ' + esc(d.label || '') + '</b><span class="hg-st-muted">' + esc(d.kind || '') + (d.model ? ', ' + esc(d.model) : '') + '</span></div>' +
        '<span class="hg-st-big">' + fmtBytes(d.freeBytes).replace(/ (\w+)$/, '<small>$1 free</small>') + '</span></div>' +
        '<div class="hg-st-meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + p + '" aria-label="' + esc(d.letter) + ' used"><span style="width:' + p + '%"></span></div>' +
        '<div class="hg-st-dstats"><span>' + fmtBytes(d.usedBytes) + ' used of ' + fmtBytes(d.totalBytes) + ' (' + p + '%)</span>' +
        '<span>Temp <b>' + esc(fmtTemp(d.temp)) + '</b></span><span>Health <b>' + esc(health) + '</b> ' + tip('SMART health from the drive itself. 100% means like new. Below 10% it is time to plan a replacement.') + '</span>' +
        (d.tbw != null ? '<span>Written <b>' + (+d.tbw).toFixed(2) + ' TB</b></span>' : '') + '</div></div>';
    }).join('') || '<p class="hg-st-muted">Drive info is not available.</p>';
  }
  function renderModels() {
    var box = S.root.querySelector('.hg-st-models'); if (!box) return;
    var m = asArr(S.data.models).filter(function (x) { return x.bytes > 0; }), tot = 0;
    m.forEach(function (x) { tot += x.bytes; });
    box.innerHTML = m.length ? '<p class="hg-st-muted">' + fmtBytes(tot) + ' in Developer\\AI\\Models</p><ul class="hg-st-mlist">' + m.slice(0, 12).map(function (x, i) {
      return '<li><span class="hg-st-mname">' + esc(x.name) + '</span><div class="hg-st-bar"><span style="width:' + (x.bytes / m[0].bytes * 100).toFixed(1) + '%"></span></div><b>' + fmtBytes(x.bytes) + '</b></li>';
    }).join('') + '</ul>' : '<p class="hg-st-muted">No AI models folder found.</p>';
  }

  function renderTrend() {
    var host = S.root.querySelector('.hg-st-trend'); if (!host) return;
    var H = asArr(S.data.history).filter(function (r) { return r && r.date; }), ch = charts();
    var card = host.closest('.hg-st-card');
    var note = S.root.querySelector('.hg-st-trendnote');
    // fewer than 2 daily points: no empty plot box, just a plain line saying when it will appear
    if (H.length < 2) {
      try { if (S.trend && S.trend.destroy) S.trend.destroy(); } catch (e) {}
      S.trend = null; host.innerHTML = ''; host.hidden = true;
      if (card) card.classList.add('hg-st-collapsed');
      if (note) note.textContent = 'One point is saved per day. The line appears after 2 days.';
      S.trendSeries = [];
      return;
    }
    host.hidden = false; if (card) card.classList.remove('hg-st-collapsed');
    function pts(k) { return H.filter(function (r) { return r[k] != null; }).map(function (r) { return [new Date(r.date + 'T12:00:00').getTime(), r[k]]; }); }
    var series = [{ name: 'C: free', points: pts('cFreeGB'), color: 'var(--accent)' }, { name: 'Data drive free', points: pts('gFreeGB'), color: 'var(--hgc-c2, var(--rust))' }];
    S.trendSeries = series;
    if (!ch || !ch.line) { host.innerHTML = '<p class="hg-st-muted">Charts are not loaded.</p>'; return; }
    if (note) note.textContent = H.length + ' days recorded.';
    try {
      if (S.trend && S.trend.update) S.trend.update({ series: series });
      else S.trend = ch.line(host, { height: 240, series: series, yUnit: 'GB', yMin: 0, gapMs: 3 * 86400000 });
    } catch (e) { host.innerHTML = '<p class="hg-st-muted">Could not draw the trend.</p>'; }
  }

  function renderStatus() {
    var el = S.root.querySelector('.hg-st-status'); if (!el) return;
    var d = S.data;
    if (S.loading) { el.innerHTML = '<span class="hg-st-spin" aria-hidden="true"></span> Scanning folders. This can take up to a minute.'; return; }
    if (!d.generatedAt) { el.textContent = ''; return; }
    var when = new Date(d.generatedAt);
    el.innerHTML = 'Scanned ' + esc(when.toLocaleString()) + (d.scanMs != null ? ' in ' + (d.scanMs / 1000).toFixed(1) + ' s' : '') + (d.cached ? ' (saved result, rescans every 30 min)' : '') +
      (d.partial ? ' <span class="hg-st-warnchip">stopped at the 60 s limit, sizes may be low</span>' : '');
  }

  /* While the first scan runs there is nothing to show yet: one calm skeleton card instead of empty boxes saying "0 B used". */
  function renderScanning() {
    var wrap = S.root.querySelector('.hg-st'), sk = S.root.querySelector('.hg-st-skel');
    var waiting = S.loading && !(S.data && asArr(S.data.drives).length && asArr(S.data.folders).length);
    if (wrap) wrap.classList.toggle('hg-st-scanning', !!waiting);
    if (sk) sk.hidden = !waiting;
  }
  function renderAll() {
    renderScanning();
    renderStatus(); renderDrives();
    ['C:', 'G:'].forEach(drawTreemap);
    drawDonut(); renderTop(); renderModels(); renderTrend();
  }

  /* ---------------- data, exports ---------------- */
  function load(refresh) {
    if (!S || !S.ctx || !S.ctx.api || !S.ctx.api.get) { S.data = { drives: [] }; renderAll(); return; }
    S.loading = true; renderStatus(); renderScanning();
    var my = ++S.req;
    Promise.resolve(S.ctx.api.get('/api/storage' + (refresh ? '?refresh=1' : ''))).then(function (d) {
      if (!S || my !== S.req) return;
      S.loading = false; S.data = normalize(d); renderAll();
      if (refresh) toast('Storage scan finished');
    }, function () {
      if (!S || my !== S.req) return;
      S.loading = false; renderStatus(); renderScanning();
      var el = S.root.querySelector('.hg-st-status'); if (el) el.textContent = 'Could not read storage right now. Try Refresh scan.';
    });
  }

  function download(name, text) {
    var blob = new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function q(v) { v = String(v == null ? '' : v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function exportCSV() {
    var d = S.data || {}, rows = ['section,drive,name,path,bytes,gb'];
    var gb = function (b) { return b == null ? '' : (b / 1073741824).toFixed(2); };
    (d.drives || []).forEach(function (x) { rows.push(['drive', x.letter, 'used', '', x.usedBytes, gb(x.usedBytes)].map(q).join(',')); rows.push(['drive', x.letter, 'free', '', x.freeBytes, gb(x.freeBytes)].map(q).join(',')); });
    (d.folders || []).forEach(function (f) {
      rows.push(['folder', f.drive, f.name, f.path, f.bytes, gb(f.bytes)].map(q).join(','));
      (f.children || []).forEach(function (c) { rows.push(['subfolder', f.drive, c.name, f.path + '\\' + c.name, c.bytes, gb(c.bytes)].map(q).join(',')); });
    });
    (d.models || []).forEach(function (m) { rows.push(['model', 'C:', m.name, '', m.bytes, gb(m.bytes)].map(q).join(',')); });
    TYPE_META.forEach(function (m) { var v = (d.types || {})[m[0]]; rows.push(['type', '', m[1], '', v, gb(v)].map(q).join(',')); });
    asArr(d.history).forEach(function (h) { rows.push(['history', '', h.date, '', '', 'C free ' + h.cFreeGB + ' / G free ' + h.gFreeGB].map(q).join(',')); });
    download('storage-' + new Date().toISOString().slice(0, 10) + '.csv', rows.join('\r\n') + '\r\n');
    toast('Saved storage CSV');
  }
  function exportPNG(sel, name) {
    var ch = charts(), host = S.root.querySelector(sel);
    if (!ch || !ch.exportPNG || !host) return toast('PNG export is not available');
    Promise.resolve(ch.exportPNG(host, name)).then(function () { toast('Saved ' + name); }, function () { toast('Could not save the picture'); });
  }

  function onClick(e) {
    var t = e.target, b;
    if (!t.closest) return;
    if ((b = t.closest('[data-up]'))) { S.drill[b.getAttribute('data-up')] = null; drawTreemap(b.getAttribute('data-up')); return; }
    if ((b = t.closest('.hg-st-can'))) { var host = b.closest('[data-tm]'); S.drill[host.getAttribute('data-tm')] = b.getAttribute('data-name'); drawTreemap(host.getAttribute('data-tm')); return; }
    if ((b = t.closest('[data-act]'))) {
      var a = b.getAttribute('data-act');
      if (a === 'refresh') load(true);
      else if (a === 'csv') exportCSV();
      else if (a === 'png-c') exportPNG('[data-tm="C:"]', 'storage-C-treemap.png');
      else if (a === 'png-g') exportPNG('[data-tm="G:"]', 'storage-G-treemap.png');
      else if (a === 'png-type') exportPNG('.hg-st-donut', 'storage-file-types.png');
      else if (a === 'png-trend') exportPNG('.hg-st-trend', 'storage-free-space.png');
      else if (a === 'wiztree') {
        var p = S.ctx && S.ctx.api && S.ctx.api.post ? S.ctx.api.post('/api/launch', { id: 'wiztree' }) : Promise.reject();
        Promise.resolve(p).then(function () { toast('Opening WizTree'); }, function () { toast('Could not open WizTree'); });
      }
    }
  }
  function onKey(e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('.hg-st-can')) { e.preventDefault(); onClick(e); }
  }

  HGViews.storage = {
    title: 'Storage',
    icon: ICON,
    render: function (container, ctx) {
      if (S) HGViews.storage.destroy();
      S = { ctx: ctx || {}, root: container, data: {}, drill: {}, req: 0, loading: false, trend: null };
      container.innerHTML =
        '<div class="hg-st">' +
        '<header class="hg-st-head"><div><h1>Storage</h1><p class="hg-st-status hg-st-muted"></p></div>' +
        '<div class="hg-st-actions"><button class="hg-st-btn" data-act="wiztree">' + bi('open') + 'Open WizTree for a deep scan</button>' +
        '<button class="hg-st-btn" data-act="csv">' + bi('csv') + 'Export CSV</button>' +
        '<button class="hg-st-btn hg-st-primary" data-act="refresh">' + bi('refresh') + 'Refresh scan</button></div></header>' +
        '<section class="hg-st-card hg-st-skel" hidden><div class="hg-st-skelrow"><span class="hg-st-spin" aria-hidden="true"></span><b>Scanning folders...</b></div><p class="hg-st-muted">Measuring what fills C: and {{GAMES_DRIVE}}. This can take up to a minute; the drives and charts appear here when it is done.</p><div class="hg-st-skelbar"></div><div class="hg-st-skelbar hg-st-short"></div></section>' +
        '<section class="hg-st-drives"></section>' +
        '<section class="hg-st-card"><div class="hg-st-ch"><h2>What fills C: ' + tip('Each block is a folder, sized by how much space it uses. "Everything else" is space not in the folders listed here, like system files.') + '</h2><button class="hg-st-btn hg-st-sm" data-act="png-c" title="Save as PNG">' + bi('png') + 'PNG</button></div>' +
        '<div class="hg-st-crumb" data-crumb="C:"></div><div class="hg-st-tm" data-tm="C:"></div></section>' +
        '<section class="hg-st-card"><div class="hg-st-ch"><h2>What fills the Data drive ' + tip('Clips live on the Data drive. Game libraries and recordings take the most room here, which is what this drive is for.') + '</h2><button class="hg-st-btn hg-st-sm" data-act="png-g" title="Save as PNG">' + bi('png') + 'PNG</button></div>' +
        '<div class="hg-st-crumb" data-crumb="G:"></div><div class="hg-st-tm" data-tm="G:"></div></section>' +
        '<div class="hg-st-grid">' +
        '<section class="hg-st-card"><div class="hg-st-ch"><h2>Free space over time ' + tip('One point per day. A slow drop is normal. A sudden drop usually means a big game or update was installed.') + '</h2><button class="hg-st-btn hg-st-sm" data-act="png-trend" title="Save as PNG">' + bi('png') + 'PNG</button></div>' +
        '<div class="hg-st-trend"></div><p class="hg-st-muted hg-st-trendnote"></p></section>' +
        '<section class="hg-st-card"><div class="hg-st-ch"><h2>File types ' + tip('Counted from the folders scanned above. Game files on {{GAMES_DRIVE}} count as Games, but videos anywhere count as Video.') + '</h2><button class="hg-st-btn hg-st-sm" data-act="png-type" title="Save as PNG">' + bi('png') + 'PNG</button></div>' +
        '<div class="hg-st-typewrap"><div class="hg-st-donut"></div><ul class="hg-st-legend"></ul></div></section>' +
        '</div><div class="hg-st-grid">' +
        '<section class="hg-st-card"><div class="hg-st-ch"><h2>Top 10 biggest folders ' + tip('Biggest folders one level inside the scanned places. This view only measures; it never deletes anything.') + '</h2></div><ol class="hg-st-top"></ol></section>' +
        '<section class="hg-st-card"><div class="hg-st-ch"><h2>AI models ' + tip('Models are big; that is normal. A single model is often 4 to 20 GB.') + '</h2></div><div class="hg-st-models"></div></section>' +
        '</div>' +
        '<section class="hg-st-card hg-st-tips"><div class="hg-st-ch"><h2>Good to know</h2></div><ul>' +
        '<li>' + tip('AI model files are large by design.') + ' Models are big; that is normal.</li>' +
        '<li>' + tip('Game clips and recordings are saved to the Gaming drive.') + ' Clips live on {{GAMES_DRIVE}}, so C: stays free for Windows and apps.</li>' +
        '<li>' + tip('SSDs slow down a little when nearly full.') + ' Try to keep at least 10 to 15% of each drive free.</li>' +
        '<li>' + tip('WizTree reads the whole drive in seconds and shows every file.') + ' For a full file by file look, use Open WizTree for a deep scan.</li>' +
        '</ul></section></div>';
      S.onClick = onClick; S.onKey = onKey;
      container.addEventListener('click', onClick);
      container.addEventListener('keydown', onKey);
      S.onResize = function () { cancelAnimationFrame(S.raf); S.raf = requestAnimationFrame(function () { if (S) ['C:', 'G:'].forEach(drawTreemap); }); };
      if (window.ResizeObserver) { S.ro = new ResizeObserver(S.onResize); S.ro.observe(container); } else window.addEventListener('resize', S.onResize);
      load(false);
    },
    destroy: function () {
      if (!S) return;
      try { if (S.ro) S.ro.disconnect(); else window.removeEventListener('resize', S.onResize); } catch (e) {}
      try { cancelAnimationFrame(S.raf); } catch (e) {}
      try { if (S.trend && S.trend.destroy) S.trend.destroy(); } catch (e) {}
      if (S.root) { S.root.removeEventListener('click', S.onClick); S.root.removeEventListener('keydown', S.onKey); S.root.innerHTML = ''; }
      S = null;
    }
  };
})();
