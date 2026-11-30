/* PC Manager - STATS view. Offline, no deps beyond HGCharts. Talks only to ctx.api (127.0.0.1 helper). */
(function () {
  'use strict';
  window.HGViews = window.HGViews || {};
  const SRC = (document.currentScript && document.currentScript.src) || '';

  function ensureCss() {
    if (document.getElementById('hg-stats-css') || SRC.split('?')[0].slice(-9) !== '/stats.js') return;  /* bundled build: CSS is already in the page */
    const l = document.createElement('link');
    l.id = 'hg-stats-css'; l.rel = 'stylesheet'; l.href = SRC.replace(/stats\.js(\?.*)?$/, 'stats.css');
    document.head.appendChild(l);
  }

  /* ---------- helpers ---------- */
  const EMDASH = new RegExp(String.fromCharCode(8212), 'g');
  const ok = v => v != null && v !== '' && isFinite(v);
  const num = v => (ok(v) ? +v : null);
  /* Accepts an array, a single object, or PowerShell's {value:[...],Count:n}; always returns an array. */
  function asArr(x) {
    if (Array.isArray(x)) return x;
    if (x == null || x === '') return [];
    if (typeof x === 'object' && Array.isArray(x.value)) return x.value;
    return [x];
  }
  /* Fan labels come from the page's shared namer ("Fan #1" is the CPU fan), user-renamable in settings. */
  const fanName = raw => { try { return window.HGFanName ? window.HGFanName(raw) : raw; } catch (_) { return raw; } };
  /* One rounding rule for hours across the page: minutes under 1 h, else 1 decimal. */
  function fmtH(hrs) {
    if (!ok(hrs)) return 'n/a';
    return hrs < 1 ? Math.round(hrs * 60) + ' min' : fmt(hrs, 1) + ' h';
  }
  function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls.split(' ').map(c => 'hg-stats-' + c).join(' ');
    if (text != null) e.textContent = text;
    return e;
  }
  function fmt(v, d) {
    if (!ok(v)) return 'n/a';
    return (+v).toLocaleString(undefined, { maximumFractionDigits: d == null ? 1 : d, minimumFractionDigits: 0 });
  }
  function fmtBps(b) {
    if (!ok(b)) return 'n/a';
    const bits = b * 8;
    if (bits >= 1e6) return fmt(bits / 1e6, 1) + ' Mbps';
    return fmt(bits / 1e3, 0) + ' kbps';
  }
  function parseT(t) {
    if (typeof t === 'number') return t < 1e12 ? t * 1000 : t;
    const n = Date.parse(t); return isNaN(n) ? null : n;
  }
  function when(t) {
    const ms = parseT(t); if (ms == null) return 'unknown time';
    return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function dur(min) {
    if (!ok(min)) return 'n/a';
    const m = Math.round(min), hh = Math.floor(m / 60);
    return hh ? hh + ' h ' + (m % 60) + ' min' : m + ' min';
  }
  function downloadCSV(name, header, rows) {
    const q = v => (v == null ? '' : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
    const txt = [header.map(q).join(',')].concat(rows.map(r => r.map(q).join(','))).join('\r\n') + '\r\n';
    const a = document.createElement('a'), url = URL.createObjectURL(new Blob(['﻿' + txt], { type: 'text/csv;charset=utf-8' }));
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  const RANGE_LABEL = { '1h': '1 hour', '24h': '24 hours', '7d': '7 days', '30d': '30 days', '90d': '90 days', all: 'All time' };
  const COLORS = { cpu: 'var(--accent)', gpu: 'var(--hgc-c2, var(--rust))', hot: 'var(--muted)', mem: 'var(--muted)', fan: 'var(--accent)', ram: 'var(--accent)' };
  /* At most 3 clearly different colours per chart. */
  const PAL3 = ['var(--accent)', 'var(--hgc-c2, var(--rust))', 'var(--muted)'];
  const ICON = {
    clock: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16 10"/></svg>',
    csv: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 19h14"/></svg>',
    png: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m20.5 16-5-5-8 8"/></svg>',
    chev: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>'
  };
  function iconBtn(btn, svg, label) { btn.innerHTML = svg + '<span>' + label + '</span>'; return btn; }
  /* split '56 °C' into a big number and a small muted unit */
  function setNum(el, text) {
    const m = /^(-?[\d.,]+)\s*(.*)$/.exec(String(text));
    el.textContent = m ? m[1] : text;
    if (m && m[2]) { const u = document.createElement('span'); u.className = 'hg-stats-unit'; u.textContent = m[2]; el.appendChild(u); }
  }

  /* ---------- view ---------- */
  let S = null; // state of the mounted view

  function apiGet(path) {
    return S.ctx.api.get(path).then(r => {
      if (r == null || r.ok === false || r.available === false) throw new Error('empty');
      return r;
    });
  }

  function emptyState(el, msg, sub) {
    el.innerHTML = '';
    const d = h('div', 'empty');
    const ic = h('div', 'empty-icon'); ic.innerHTML = ICON.clock; d.appendChild(ic);
    d.appendChild(h('div', 'empty-title', msg || 'Collecting data, check back in a few minutes'));
    if (sub !== null) d.appendChild(h('div', 'empty-sub', sub || 'Your PC records this in the background. Nothing to do.'));
    el.appendChild(d);
  }

  function info(id) {
    try { const e = S.ctx.info && S.ctx.info(id); if (e instanceof Node) return e; } catch (_) { }
    return document.createTextNode('');
  }

  function chart(kind, el, opts) {
    const C = window.HGCharts;
    if (!C || !C[kind]) { el.textContent = ''; return null; }
    try { const c = kind === 'spark' ? C.spark(el, opts.values, opts) : C[kind](el, opts); S.charts.add(el); return c; }
    catch (e) { console.warn('stats chart', e); return null; }
  }

  /* Puts the (i) right after the chart's own title (drawn inside the SVG), so the title is not shown twice. */
  function titleInfo(box, id) {
    const n = info(id); if (!n || !n.nodeType || n.nodeType === 3) return;
    const w = h('span', 'tinfo'); w.appendChild(n); box.classList.add('hg-stats-has-tinfo'); box.appendChild(w);
    const place = () => { const t = box.querySelector('svg text.hgc-title'); if (!t || !t.getComputedTextLength) return; const r = box.getBoundingClientRect(), b = t.getBoundingClientRect(); w.style.left = Math.ceil(b.right - r.left + 6) + 'px'; w.style.top = Math.round(b.top - r.top + b.height / 2 - 9) + 'px'; };
    requestAnimationFrame(place); setTimeout(place, 400);
    if (window.ResizeObserver) new ResizeObserver(() => requestAnimationFrame(place)).observe(box);
  }

  /* A section card: title, info, range picker, CSV + PNG */
  function card(opt) {
    const c = h('section', 'card');
    const head = h('div', 'card-head');
    const t = h('div', 'card-title');
    t.appendChild(h('h2', 'h2', opt.title));
    if (opt.info) t.appendChild(info(opt.info));
    head.appendChild(t);
    const tools = h('div', 'tools');
    let sel = null;
    if (opt.ranges) {
      sel = h('div', 'seg');
      sel.setAttribute('role', 'group'); sel.setAttribute('aria-label', 'Time range');
      const saved = (S.ctx.settings && S.ctx.settings.get && S.ctx.settings.get('stats.range.' + opt.key)) || opt.def;
      opt.current = opt.ranges.indexOf(saved) >= 0 ? saved : opt.def;
      opt.ranges.forEach(r => {
        const b = h('button', 'seg-btn', opt.labels ? opt.labels[r] : (r === 'all' ? 'All' : r));
        b.type = 'button'; b.dataset.r = r;
        b.setAttribute('aria-pressed', r === opt.current);
        b.title = RANGE_LABEL[r] || b.textContent;
        b.onclick = () => {
          opt.current = r;
          sel.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.r === r));
          try { S.ctx.settings && S.ctx.settings.set && S.ctx.settings.set('stats.range.' + opt.key, r); } catch (_) { }
          opt.load(r);
        };
        sel.appendChild(b);
      });
      tools.appendChild(sel);
    }
    const csv = h('button', 'btn', 'CSV'); iconBtn(csv, ICON.csv, 'CSV'); csv.type = 'button'; csv.title = 'Save this data as a spreadsheet file';
    const png = h('button', 'btn', 'PNG'); iconBtn(png, ICON.png, 'PNG'); png.type = 'button'; png.title = 'Save this chart as a picture';
    csv.onclick = () => { try { if (opt.csv() === false) S.ctx.toast('Nothing to export yet'); } catch (e) { S.ctx.toast('Nothing to export yet'); } };
    png.onclick = () => {
      const el = opt.png && opt.png();
      if (!el || !el.querySelector('svg') || !window.HGCharts) return S.ctx.toast('No chart to save yet');
      window.HGCharts.exportPNG(el, 'hg-' + opt.key + '.png').then(() => S.ctx.toast('Picture saved to Downloads')).catch(() => S.ctx.toast('Could not save the picture'));
    };
    tools.append(csv, png);
    head.appendChild(tools);
    c.appendChild(head);
    if (opt.sub) c.appendChild(h('p', 'sub', opt.sub));
    const body = h('div', 'card-body');
    c.appendChild(body);
    S.root.appendChild(c);
    opt.body = body;
    return opt;
  }

  /* ---------- history ---------- */
  function normHistory(r) {
    // server: { t:[iso...], series:{col:[v...]}, columns, stepSec }
    const out = {};
    if (!r) return out;
    if (r.t != null && r.series && !Array.isArray(r.series) && !Array.isArray(r.series.value)) {
      const ts = asArr(r.t).map(parseT);
      for (const k in r.series) out[k] = asArr(r.series[k]).map((v, i) => [ts[i], num(v)]);
    } else if (r.series && Array.isArray(r.series)) {
      asArr(r.series).forEach(s => { out[s.name || s.id] = asArr(s.points).map(p => [parseT(p[0]), num(p[1])]); });
    } else if (r.series) {
      for (const k in r.series) out[k] = (r.series[k] || []).map(p => [parseT(p[0]), num(p[1])]);
    }
    // sensors that read 0 when unavailable (CPU temp/power without admin) -> gaps
    ['cpu_temp', 'cpu_power'].forEach(k => { if (out[k]) out[k] = out[k].map(p => [p[0], p[1] > 0 ? p[1] : null]); });
    out.__step = r.stepSec || null;
    out.__columns = r.columns ? asArr(r.columns) : null;
    return out;
  }
  function hasData(pts) { return !!(pts && pts.some(p => p && ok(p[1]))); }

  function loadHistory(range, want) {
    const go = cols => apiGet('/api/history?range=' + encodeURIComponent(range) + '&series=' + cols.join(',')).then(normHistory);
    const filt = () => (S.known ? want.filter(c => S.known.indexOf(c) >= 0) : want);
    const first = S.known ? Promise.resolve() : S.ctx.api.get('/api/history?range=1h').then(r => { if (r && r.columns) S.known = asArr(r.columns); }).catch(() => { });
    return first.then(() => {
      const cols = filt().slice(0, 16);
      if (!cols.length) throw new Error('no columns');
      return go(cols);
    });
  }

  function seriesOf(defs, data) {
    return defs.filter(d => hasData(data[d.col])).map(d => ({ name: d.name, color: d.color, points: d.scale ? data[d.col].map(p => [p[0], ok(p[1]) ? p[1] * d.scale : null]) : data[d.col].slice() }));
  }
  function lineSection(cardOpt, el, defs, data, extra) {
    const series = seriesOf(defs, data);
    if (!series.length) return null;
    const box = h('div', 'chart'); el.appendChild(box);
    const inst = chart('line', box, Object.assign({ series, height: 260 }, extra));
    return { box, series, inst, defs };
  }

  /* ---------- truly live history charts ----------
     1h / 24h views get the newest sensor reading appended every 2 s (window slides, chart updates in place).
     Every view is re-read from the history every 60 s (1h / 24h every 5 min) so nothing drifts. */
  const RANGE_MS = { '1h': 36e5, '24h': 864e5 };
  function sensorCols(L) {
    const cpu = L.cpu || {}, gpu = L.gpu || {}, mb = L.motherboard || {}, ram = L.ram || {}, net = L.network || {};
    const pos = v => (ok(v) && v > 0 ? +v : null), out = {
      cpu_temp: pos(cpu.packageTemp), cpu_load: num(cpu.load), cpu_power: pos(cpu.packagePower), cpu_clock_mhz: pos(cpu.clockAvgMHz),
      gpu_temp: num(gpu.temp), gpu_hotspot: num(gpu.hotspot), gpu_load: num(gpu.load), gpu_power: num(gpu.power), gpu_core_clock: num(gpu.coreClockMHz),
      gpu_vram_used_mb: num(gpu.vramUsedMB), ram_used_gb: num(ram.usedGB),
      net_up_kbps: ok(net.upBps) ? net.upBps * 8 / 1000 : null, net_down_kbps: ok(net.downBps) ? net.downBps * 8 / 1000 : null
    };
    asArr(mb.fans).forEach((f, i) => { const m = /#\s*(\d+)/.exec(f && f.name || ''); out['fan_fan_' + (m ? m[1] : i + 1)] = num(f && (f.rpm != null ? f.rpm : f.value)); });
    const gf = asArr(gpu.fans)[0]; out.gpu_gpu_fan_rpm = num(gf ? gf.rpm : gpu.fanRpm);
    asArr(L.drives).forEach(d => { const l = asArr(d && d.letters)[0]; if (l) out['drive_' + String(l).replace(':', '').toLowerCase() + '_temp'] = num(d.temp); });
    return out;
  }
  function trackLive(o, want) { o.want = want; o.syncAt = Date.now(); if (S.liveCards.indexOf(o) < 0) S.liveCards.push(o); }
  function refreshBoxes(o, live) {
    (o.boxes || []).forEach(b => {
      if (!b.inst || !b.inst.update || !b.defs) return;
      const series = seriesOf(b.defs, o.data);
      if (!series.length) return;
      b.inst.update({ series }); b.series = series;
      if (live && b.inst.touch) b.inst.touch();
    });
  }
  function liveHistory(L) {
    const now = Date.now(), vals = sensorCols(L);
    S.liveCards.forEach(o => {
      const span = RANGE_MS[o.current];
      if (!span || !o.data || !o.boxes || !o.boxes.length) return;
      Object.keys(vals).forEach(c => {
        const arr = o.data[c]; if (!arr) return;
        arr.push([now, vals[c]]);
        let k = 0; while (k < arr.length && arr[k][0] < now - span) k++;
        if (k) arr.splice(0, k);
      });
      refreshBoxes(o, true);
    });
  }
  function resyncSlow() {
    if (!S || document.hidden) return;
    S.liveCards.forEach(o => {
      if (!o.want || !o.data || (RANGE_MS[o.current] && Date.now() - o.syncAt < 3e5)) return;
      const r = o.current;
      loadHistory(r, o.want).then(data => { if (!S || o.current !== r) return; o.data = data; o.syncAt = Date.now(); refreshBoxes(o, !!RANGE_MS[r]); }).catch(() => { });
    });
  }

  /* ---------- 1. Live now ---------- */
  const LIVE_WIN = { '1m': 30, '5m': 150, '15m': 450, all: 1e9 };
  function liveDefs(L) {
    const d = [];
    const cpu = L.cpu || {}, gpu = L.gpu || {}, mb = L.motherboard || {}, ram = L.ram || {};
    const pos = v => (ok(v) && v > 0 ? +v : null);
    d.push({ g: 'CPU', k: 'cpu.temp', label: 'Temperature', info: 'cpu.temp', kind: 'temp', v: pos(cpu.packageTemp), warn: 80, crit: 85, col: COLORS.cpu });
    d.push({ g: 'CPU', k: 'cpu.load', label: 'Load', info: 'cpu.load', unit: '%', v: num(cpu.load), max: 100, col: COLORS.cpu });
    d.push({ g: 'CPU', k: 'cpu.clock', label: 'Clock speed', info: 'cpu.clock', unit: 'MHz', d: 0, v: pos(cpu.clockAvgMHz), col: COLORS.cpu });
    d.push({ g: 'CPU', k: 'cpu.power', label: 'Power', info: 'cpu.power', unit: 'W', v: pos(cpu.packagePower), col: COLORS.cpu });
    // The sensor list calls every logical processor a "core". Ryzen runs 2 threads per core, so label them as threads.
    const thr = asArr(cpu.cores), phys = thr.filter(c => c && ok(c.clockMHz)).length || Math.round(thr.length / 2);
    S.cpuTopo = thr.length ? (phys && phys < thr.length ? phys + ' cores / ' + thr.length + ' threads' : thr.length + ' threads') : '';
    thr.forEach((c, i) => { if (c) d.push({ g: 'CPU threads', k: 'cpu.thr' + i, label: 'Thread ' + (i + 1), info: 'cpu.load', unit: '%', v: num(c.load), col: COLORS.cpu, extra: true }); });
    d.push({ g: 'GPU', k: 'gpu.temp', label: 'Temperature', info: 'gpu.temp', kind: 'temp', v: num(gpu.temp), warn: 80, crit: 87, col: COLORS.gpu });
    d.push({ g: 'GPU', k: 'gpu.hotspot', label: 'Hotspot', info: 'gpu.hotspot', kind: 'temp', v: num(gpu.hotspot), warn: 95, crit: 100, col: COLORS.hot, opt: true });
    d.push({ g: 'GPU', k: 'gpu.memj', label: 'Memory temp', info: 'gpu.memjunction', kind: 'temp', v: num(gpu.memJunction), warn: 95, crit: 105, col: COLORS.mem, opt: true });
    d.push({ g: 'GPU', k: 'gpu.load', label: 'Load', info: 'gpu.load', unit: '%', v: num(gpu.load), col: COLORS.gpu });
    const vt = num(gpu.vramTotalMB);
    d.push({ g: 'GPU', k: 'gpu.vram', label: 'VRAM used', info: 'gpu.vram', unit: 'GB', d: 1, v: ok(gpu.vramUsedMB) ? gpu.vramUsedMB / 1024 : null, note: vt ? 'of ' + fmt(vt / 1024, 0) + ' GB' : '', warn: vt ? vt / 1024 * 0.9 : null, col: COLORS.gpu });
    d.push({ g: 'GPU', k: 'gpu.clock', label: 'Core clock', info: 'gpu.clock', unit: 'MHz', d: 0, v: num(gpu.coreClockMHz), col: COLORS.gpu });
    d.push({ g: 'GPU', k: 'gpu.power', label: 'Power', info: 'gpu.power', unit: 'W', v: num(gpu.power), note: ok(gpu.powerLimit) ? 'limit ' + fmt(gpu.powerLimit, 0) + ' W' : '', col: COLORS.gpu });
    (asArr(gpu.fans).length ? asArr(gpu.fans) : ok(gpu.fanRpm) ? [{ name: 'GPU fan', rpm: gpu.fanRpm, pct: gpu.fanPct }] : []).forEach((f, i) =>
      d.push({ g: 'Fans', k: 'fan.gpu' + i, label: fanName(f.name || 'GPU Fan ' + (i + 1)), info: 'fan.rpm', unit: 'RPM', d: 0, v: num(f.rpm), note: ok(f.pct) ? fmt(f.pct, 0) + ' % power' : '', col: COLORS.fan }));
    asArr(mb.fans).forEach((f, i) =>
      d.push({ g: 'Fans', k: 'fan.mb' + i + (f.name || ''), label: fanName(f.name || 'Fan #' + (i + 1)), info: 'fan.rpm', unit: 'RPM', d: 0, v: num(f.rpm != null ? f.rpm : f.value), col: COLORS.fan }));
    const volts = [['v12', '+12 V', 'volt.12v', 11.4, 12.6], ['v5', '+5 V', 'volt.5v', 4.75, 5.25], ['v3_3', '+3.3 V', 'volt.3v3', 3.14, 3.47], ['vcore', 'CPU core', 'volt.vcore']];
    volts.forEach(v => { if (ok(mb[v[0]])) d.push({ g: 'Voltages', k: 'volt.' + v[0], label: v[1], info: v[2], unit: 'V', d: 3, v: +mb[v[0]], lo: v[3], hi: v[4], col: COLORS.mem }); });
    Object.keys(mb.voltages || {}).forEach(n => { if (ok(mb.voltages[n])) d.push({ g: 'Voltages', k: 'volt.x.' + n, label: n, info: 'volt.other', unit: 'V', d: 3, v: +mb.voltages[n], col: COLORS.mem, extra: /^(Voltage|Temperature) #\d+$/i.test(n) }); });
    d.push({ g: 'Memory', k: 'ram.used', label: 'RAM used', info: 'ram.used', unit: 'GB', d: 1, v: num(ram.usedGB), note: ok(ram.totalGB) ? 'of ' + fmt(ram.totalGB, 0) + ' GB' : '', col: COLORS.ram });
    d.push({ g: 'Memory', k: 'ram.pct', label: 'RAM load', info: 'ram.load', unit: '%', v: num(ram.loadPct), warn: 90, col: COLORS.ram });
    asArr(L.drives).forEach((dr, i) => {
      dr.letters = asArr(dr.letters);
      const nm = (dr.letters && dr.letters.length ? dr.letters.join(' ') + ' ' : '') + (dr.name || 'Drive ' + (i + 1));
      const key = 'drive.' + ((dr.letters && dr.letters[0]) || i);
      d.push({ g: 'Drives', k: key + '.t', label: nm + ' temp', info: 'drive.temp', kind: 'temp', v: num(dr.temp), warn: 60, crit: 70, col: COLORS.fan });
      if (ok(dr.lifePct)) d.push({ g: 'Drives', k: key + '.h', label: nm + ' health', info: 'drive.smart', unit: '%', d: 0, v: +dr.lifePct, low: true, warn: 30, crit: 10, col: 'var(--ok)', spark: false });
      if (ok(dr.freeGB)) d.push({ g: 'Drives', k: key + '.f', label: nm + ' free', info: 'drive.free', unit: 'GB', d: 0, v: +dr.freeGB, note: ok(dr.totalGB) ? 'of ' + fmt(dr.totalGB, 0) + ' GB' : '', low: true, warn: ok(dr.totalGB) ? dr.totalGB * 0.15 : null, crit: ok(dr.totalGB) ? dr.totalGB * 0.05 : null, col: COLORS.cpu, spark: false });
    });
    const net = L.network || {};
    d.push({ g: 'Network', k: 'net.down', label: 'Download', info: 'net.down', kind: 'bps', v: num(net.downBps), col: COLORS.cpu });
    d.push({ g: 'Network', k: 'net.up', label: 'Upload', info: 'net.up', kind: 'bps', v: num(net.upBps), col: COLORS.gpu });
    return d;
  }
  function level(def, v) {
    if (!ok(v)) return '';
    if (def.lo != null && (v < def.lo || v > def.hi)) return 'bad';
    if (def.low) return def.crit != null && v <= def.crit ? 'bad' : def.warn != null && v <= def.warn ? 'warn' : '';
    return def.crit != null && v >= def.crit ? 'bad' : def.warn != null && v >= def.warn ? 'warn' : '';
  }
  function valText(def, v, bare) {
    if (def.kind === 'temp') {
      const s = ok(v) ? String(S.ctx.temp(v)) : 'n/a'; const p = s.split(' / ');
      return [p[0], p[1] || ''];
    }
    if (def.kind === 'bps') return [fmtBps(v), ''];
    if (bare) return [ok(v) ? fmt(v, def.d) : 'n/a', ''];
    return [ok(v) ? fmt(v, def.d) + (def.unit === '%' ? ' %' : ' ' + (def.unit || '')) : 'n/a', ''];
  }

  function buildLive() {
    const L = { key: 'live', title: 'Live now', info: 'stats.live', ranges: ['1m', '5m', '15m', 'all'], def: '5m',
      labels: { '1m': '1 min', '5m': '5 min', '15m': '15 min', all: 'Since open' },
      sub: 'Updates every 2 seconds. Min, average and max are since you opened this page.',
      load: () => { renderTiles(); drawLiveChart(); },
      csv: () => {
        const keys = Object.keys(S.live.stats); if (!keys.length) return false;
        downloadCSV('hg-live-now.csv', ['sensor', 'group', 'latest', 'min', 'avg', 'max', 'unit'],
          keys.map(k => { const s = S.live.stats[k], d = s.def; return [d.label, d.g, s.last, s.min, s.n ? +(s.sum / s.n).toFixed(2) : '', s.max, d.kind === 'temp' ? 'C' : d.kind === 'bps' ? 'bytes/s' : d.unit]; }));
      },
      png: () => S.live.chartBox };
    card(L);
    S.live = { card: L, stats: {}, tiles: {}, groups: {}, t: [] };
    const chartBox = h('div', 'chart'); L.body.appendChild(chartBox); S.live.chartBox = chartBox;
    const wrap = h('div', 'groups'); L.body.appendChild(wrap); S.live.wrap = wrap;
    const more = h('button', 'btn more', 'Show all sensors'); more.type = 'button'; more.hidden = true;
    more.setAttribute('aria-expanded', 'false');
    more.onclick = () => { S.live.showAll = !S.live.showAll; more.textContent = S.live.showAll ? 'Show fewer sensors' : 'Show all sensors'; more.setAttribute('aria-expanded', String(S.live.showAll)); renderTiles(); };
    L.body.appendChild(more); S.live.more = more;
    emptyState(wrap, 'Connecting to the sensors...', null);
  }
  function liveSample(data) {
    const st = S.live.stats, now = Date.now();
    S.live.t.push(now); if (S.live.t.length > 1800) S.live.t.shift();
    liveDefs(data).forEach(def => {
      let s = st[def.k];
      if (!s) s = st[def.k] = { def, vals: [], min: null, max: null, sum: 0, n: 0, last: null, born: S.live.t.length - 1 };
      s.def = def;
      const v = def.v;
      s.vals.push(ok(v) ? v : null); if (s.vals.length > 1800) s.vals.shift();
      s.last = v;
      if (ok(v)) { s.min = s.min == null ? v : Math.min(s.min, v); s.max = s.max == null ? v : Math.max(s.max, v); s.sum += v; s.n++; }
    });
    S.live.ageSec = data.ageSec;
    renderTiles(); drawLiveChart();
    if (S.live.chart && S.live.chart.touch) S.live.chart.touch();
    try { liveHistory(data); } catch (e) { console.warn('stats live', e); }
  }
  function renderTiles() {
    const lv = S.live, wrap = lv.wrap, win = LIVE_WIN[lv.card.current] || 150;
    if (!Object.keys(lv.stats).length) return;
    if (wrap.querySelector('.hg-stats-empty')) wrap.innerHTML = '';
    const order = ['CPU', 'CPU threads', 'GPU', 'Fans', 'Voltages', 'Memory', 'Drives', 'Network'];
    let extras = 0;
    Object.keys(lv.stats).forEach(k => {
      const s = lv.stats[k], d = s.def;
      if (d.extra) extras++;
      // hidden: optional sensors that never reported, fans that never spun, unnamed sensors until "Show all"
      const hide = (d.opt && s.n === 0) || (d.g === 'Fans' && !(s.max > 0)) || (d.extra && !lv.showAll);
      if (hide) { if (lv.tiles[k]) lv.tiles[k].hidden = true; return; }
      let g = lv.groups[d.g];
      if (!g) {
        g = lv.groups[d.g] = h('div', 'group');
        g.appendChild(h('h3', 'h3', d.g === 'CPU threads' ? 'CPU load per thread' + (S.cpuTopo ? ' (' + S.cpuTopo + ')' : '') : d.g));
        g.grid = h('div', 'tiles'); g.appendChild(g.grid);
        const idx = order.indexOf(d.g), after = order.slice(idx + 1).map(n => lv.groups[n]).find(Boolean);
        wrap.insertBefore(g, after || null);
      }
      let t = lv.tiles[k];
      if (!t) {
        t = lv.tiles[k] = h('div', 'tile');
        const top = h('div', 'tile-top'); top.appendChild(h('span', 'tile-label', d.label)); top.appendChild(info(d.info)); t.appendChild(top);
        const vrow = h('div', 'tile-val'); t.v1 = h('span', 'big'); t.v2 = h('span', 'alt'); vrow.append(t.v1, t.v2); t.appendChild(vrow);
        t.note = h('div', 'note'); t.appendChild(t.note);
        t.mm = h('div', 'mma'); t.appendChild(t.mm);
        if (d.spark !== false) { t.sp = h('div', 'spark'); t.appendChild(t.sp); }
        g.grid.appendChild(t);
      }
      t.hidden = false;
      const lvl = level(d, s.last);
      t.className = 'hg-stats-tile' + (lvl ? ' hg-stats-' + lvl : '');
      const [a, b] = valText(d, s.last);
      if (ok(s.last)) setNum(t.v1, a); else t.v1.textContent = 'Waiting...'; t.v2.textContent = ok(s.last) ? b : '';
      t.note.textContent = d.note || '';
      t.mm.innerHTML = '';
      [['min', s.min], ['avg', s.n ? s.sum / s.n : null], ['max', s.max]].forEach(([n, v]) => {
        const c = h('div', 'mm'); c.appendChild(h('span', 'mm-k', n));
        const [x, y] = valText(d, v, true); c.appendChild(h('span', 'mm-v', ok(v) ? x : 'n/a'));
        if (y && ok(v)) c.appendChild(h('span', 'mm-f', y));
        t.mm.appendChild(c);
      });
      if (t.sp) {
        const vals = s.vals.slice(-win);
        if (vals.filter(ok).length > 1) {
          if (t.spc && t.spc.update) t.spc.update(vals);
          else t.spc = chart('spark', t.sp, { values: vals, color: d.col, height: 26, label: d.label, unit: d.kind === 'temp' ? '°C' : d.unit, format: d.kind === 'temp' ? (v => Math.round(v) + ' °C / ' + Math.round(v * 9 / 5 + 32) + ' °F') : undefined, caption: false });
        }
      }
    });
    Object.keys(lv.groups).forEach(n => { const g = lv.groups[n]; g.hidden = !Array.prototype.some.call(g.grid.children, t => !t.hidden); });
    if (lv.more) lv.more.hidden = !extras;
  }
  function drawLiveChart() {
    const lv = S.live, win = LIVE_WIN[lv.card.current] || 150, ts = lv.t.slice(-win);
    const pick = (k, name, color) => {
      const s = lv.stats[k]; if (!s || !s.n) return null;
      const off = lv.t.length - s.vals.length, vals = s.vals;
      const pts = ts.map((t, i) => { const j = lv.t.length - ts.length + i - off; return [t, j >= 0 && j < vals.length ? vals[j] : null]; });
      return pts.some(p => ok(p[1])) ? { name, color, points: pts } : null;
    };
    const series = [pick('cpu.temp', 'Processor (CPU)', COLORS.cpu), pick('gpu.temp', 'Graphics card (GPU)', COLORS.gpu), pick('gpu.hotspot', 'GPU hottest spot', COLORS.hot)].filter(Boolean);
    lv.series = series;
    if (!series.length || ts.length < 2) return;
    const o = { series, yUnit: '°C', height: 210, title: 'Live temperatures', thresholds: [{ value: 85, label: 'CPU limit 85 °C', color: 'var(--bad)' }] };
    if (lv.chart && lv.chart.update && lv.chartN === series.length) lv.chart.update(o);
    else { lv.chart = chart('line', lv.chartBox, o); lv.chartN = series.length; }
  }
  function poll() {
    if (!S || S.busy || document.hidden) return;
    S.busy = true;
    S.ctx.api.get('/api/sensors').then(r => {
      if (!S) return;
      if (!r || r.available === false || r.ok === false) { if (!Object.keys(S.live.stats).length) emptyState(S.live.wrap, 'Waiting for the sensor collector', null); return; }
      liveSample(r);
    }).catch(() => { if (S && !Object.keys(S.live.stats).length) emptyState(S.live.wrap, 'Waiting for the sensor collector', null); })
      .finally(() => { if (S) S.busy = false; });
  }

  /* ---------- 2/3. History charts ---------- */
  const HR = ['1h', '24h', '7d', '30d', '90d', 'all'];
  function historyCard(key, title, infoId, sub, groups) {
    const o = { key, title, info: infoId, sub, ranges: HR, def: '24h', data: null, boxes: [] };
    o.load = r => {
      o.body.innerHTML = ''; o.boxes = []; o.data = null; o.body.appendChild(h('div', 'loading', 'Loading...'));
      const want = []; groups.forEach(g => g.defs.forEach(d => { if (want.indexOf(d.col) < 0) want.push(d.col); }));
      if (groups.some(g => g.fans)) (S.known || []).forEach(c => { if (/(^fan_|_rpm$)/.test(c) && want.indexOf(c) < 0) want.push(c); });
      const seq = o.seq = (o.seq || 0) + 1;
      loadHistory(r, want).then(data => {
        if (!S || seq !== o.seq) return;
        o.data = data; o.body.innerHTML = ''; trackLive(o, want);
        groups.forEach(g => {
          let defs = g.defs;
          // fans: drop series that never spun (all zero), keep the 3 busiest, colour by position after filtering
          if (g.fans) {
            const peak = c => Math.max(0, ...(data[c] || []).map(p => (p && ok(p[1]) ? p[1] : 0)));
            defs = Object.keys(data).filter(c => /(^fan_|_rpm$)/.test(c) && peak(c) > 0).sort((a, b) => peak(b) - peak(a)).slice(0, 3)
              .map((c, i) => ({ col: c, name: fanName(/^gpu_gpu_fan(_\d+)?_rpm$/.test(c) ? 'GPU Fan ' + ((c.match(/_(\d+)_rpm$/) || [0, 1])[1]) : /^fan_fan_\d+$/.test(c) ? 'Fan #' + c.replace(/^fan_fan_/, '') : c.replace(/^fan_/, '').replace(/_rpm$/, '').replace(/_/g, ' ').replace(/^\w/, m => m.toUpperCase())), color: PAL3[i] }));
          }
          if (!defs.some(d => hasData(data[d.col]))) return;
          const wrap = h('div', 'sub-chart');
          o.body.appendChild(wrap);
          const res = lineSection(o, wrap, defs, data, Object.assign({ title: g.title }, g.opts));
          if (res) { if (g.info) titleInfo(res.box, g.info); o.boxes.push({ box: res.box, series: res.series, title: g.title, inst: res.inst, defs: res.defs }); }
        });
        if (!o.boxes.length) emptyState(o.body);
      }).catch(() => { if (S) emptyState(o.body); });
    };
    o.csv = () => {
      if (!o.boxes.length || !window.HGCharts) return false;
      window.HGCharts.exportCSV('hg-' + key + '-' + o.current + '.csv', [].concat(...o.boxes.map(b => b.series.map(s => Object.assign({}, s, { name: b.title + ' ' + s.name })))));
    };
    o.png = () => o.boxes[0] && o.boxes[0].box;
    card(o); o.load(o.current);
    return o;
  }

  /* ---------- 4. Sessions ---------- */
  function buildSessions() {
    const o = { key: 'sessions', title: 'Gaming sessions', info: 'stats.sessions', ranges: ['7d', '30d', '90d', 'all'], def: '30d',
      sub: 'A session is counted when the graphics card works hard for 3 minutes or more.' };
    o.load = r => {
      o.body.innerHTML = ''; o.body.appendChild(h('div', 'loading', 'Loading...'));
      apiGet('/api/sessions').then(res => {
        if (!S) return;
        const all = asArr(Array.isArray(res) ? res : res.sessions).filter(s => s && parseT(s.start || s.startTime) != null);
        const days = { '7d': 7, '30d': 30, '90d': 90, all: 1e5 }[r], cut = Date.now() - days * 864e5;
        const list = all.filter(s => parseT(s.start || s.startTime) >= cut).sort((a, b) => parseT(b.start || b.startTime) - parseT(a.start || a.startTime));
        o.list = list; o.body.innerHTML = '';
        const cur = res.current;
        // Hari's rule: never name games. Sessions are only ever called "Gaming session".
        if (cur && cur.active) { const b = h('div', 'banner'); b.textContent = 'A gaming session is running now, ' + dur(cur.minutes) + ' so far.'; o.body.appendChild(b); }
        if (!list.length) { emptyState(o.body, 'No gaming sessions in this range yet'); if (cur && cur.active) o.body.prepend(o.body.querySelector('.hg-stats-banner') || h('span')); return; }
        const total = list.reduce((a, s) => a + (+s.durationMin || 0) / 60, 0);
        const longest = list.reduce((m, s) => (+s.durationMin > +(m ? m.durationMin : -1) ? s : m), null);
        const kpis = h('div', 'kpis');
        [['Total gaming time', fmtH(total)], ['Gaming sessions', fmt(list.length, 0)], ['Longest gaming session', dur(longest.durationMin)],
          ['Average session', dur(total * 60 / list.length)]].forEach(([k, v]) => {
          const x = h('div', 'kpi'); x.appendChild(h('div', 'kpi-k', k)); x.appendChild(h('div', 'kpi-v', v)); kpis.appendChild(x);
        });
        o.body.appendChild(kpis);
        // gaming hours per day (per week for long ranges)
        const weekly = days > 31, per = {}, keyOf = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); if (weekly) d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
        list.forEach(s => { const k = keyOf(parseT(s.start || s.startTime)); per[k] = (per[k] || 0) + (+s.durationMin || 0) / 60; });
        const keys = Object.keys(per).map(Number).sort((a, b) => a - b).slice(-31);
        o.barBox = h('div', 'chart'); o.body.appendChild(o.barBox);
        chart('bar', o.barBox, { unit: 'h', height: 220, itemNoun: weekly ? 'week' : 'day', title: weekly ? 'Gaming hours per week' : 'Gaming hours per day',
          items: keys.map(k => ({ label: (weekly ? 'Wk ' : '') + new Date(k).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), value: +per[k].toFixed(1) })),
          summary: 'You played for ' + fmtH(total) + ' across ' + list.length + (list.length === 1 ? ' gaming session' : ' gaming sessions') + '. The longest lasted ' + dur(longest.durationMin) + '.' });
        const tbl = h('div', 'table');
        const hd = h('div', 'row row5 row-head'); ['Session', 'Date and time', 'Length', 'Temps, avg / peak', 'Energy'].forEach(x => hd.appendChild(h('span', '', x))); tbl.appendChild(hd);
        const tt = v => (ok(v) ? Math.round(v) + ' °C / ' + Math.round(v * 9 / 5 + 32) + ' °F' : null);
        list.slice(0, 25).forEach(s => {
          const rw = h('div', 'row row5');
          rw.appendChild(h('span', 'strong', 'Gaming session'));
          rw.appendChild(h('span', '', when(s.start || s.startTime)));
          rw.appendChild(h('span', 'num', dur(s.durationMin)));
          const avg = tt(s.gpuTempAvg != null ? s.gpuTempAvg : s.cpuTempAvg), peak = tt(Math.max(num(s.gpuTempMax) || -1e9, num(s.cpuTempMax) || -1e9) > -1e9 ? Math.max(num(s.gpuTempMax) || -1e9, num(s.cpuTempMax) || -1e9) : null);
          rw.appendChild(h('span', 'num', (avg || 'n/a') + ', peak ' + (peak || 'n/a')));
          const kwh = ok(s.kwh) ? +s.kwh : ok(s.gpuPowerAvg) && ok(s.durationMin) ? null : null;
          rw.appendChild(h('span', 'num', kwh != null ? fmt(kwh, 2) + ' kWh' : ok(s.gpuPowerAvg) ? 'GPU ' + fmt(s.gpuPowerAvg, 0) + ' W avg' : 'n/a'));
          tbl.appendChild(rw);
        });
        o.body.appendChild(tbl);
      }).catch(() => { if (S) emptyState(o.body); });
    };
    o.csv = () => { if (!o.list || !o.list.length) return false; downloadCSV('hg-gaming-sessions.csv', ['session', 'start', 'end', 'minutes', 'cpu_temp_max_c', 'gpu_temp_max_c', 'gpu_power_avg_w', 'kwh'], o.list.map(s => ['Gaming session', s.start, s.end, s.durationMin, s.cpuTempMax, s.gpuTempMax, s.gpuPowerAvg, s.kwh])); };
    o.png = () => o.barBox;
    card(o); o.load(o.current);
  }

  /* Daily PC-on hours (and gaming hours), fetched once per page view. */
  function activity() {
    if (!S.actP) S.actP = S.ctx.api.get('/api/netstats').then(r => asArr(r && r.activity).filter(x => x && x.date).sort((a, b) => (a.date < b.date ? -1 : 1))).catch(() => []);
    return S.actP;
  }

  /* ---------- 5. Storage & health ---------- */
  function buildStorage() {
    const o = { key: 'storage', title: 'Storage and health', info: 'drive.smart', ranges: ['24h', '7d', '30d'], def: '7d',
      sub: 'Space, drive temperatures, drive life (SMART) and total data written (TBW).' };
    o.load = r => {
      o.body.innerHTML = ''; o.body.appendChild(h('div', 'loading', 'Loading...'));
      Promise.all([S.ctx.api.get('/api/sensors').catch(() => null), S.ctx.api.get('/api/records').catch(() => null)]).then(([live, rec]) => {
        if (!S) return;
        o.body.innerHTML = '';
        const drives = asArr(live && live.drives);
        if (drives.length) {
          const grid = h('div', 'drives');
          drives.forEach(d => {
            const c = h('div', 'drive');
            const top = h('div', 'drive-top'); top.appendChild(h('span', 'strong', (asArr(d.letters).join(' ') + ' ' + (d.name || 'Drive')).trim())); c.appendChild(top);
            if (ok(d.totalGB) && ok(d.usedGB)) {
              const pct = Math.min(100, d.usedGB / d.totalGB * 100), bar = h('div', 'meter'), fill = h('div', 'meter-fill' + (pct > 95 ? ' bad' : pct > 85 ? ' warn' : ''));
              fill.style.width = pct.toFixed(1) + '%'; bar.appendChild(fill); c.appendChild(bar);
              c.appendChild(h('div', 'note', fmt(d.freeGB, 0) + ' GB free of ' + fmt(d.totalGB, 0) + ' GB'));
            }
            const kv = h('div', 'kv');
            const add = (k, v, id) => { const l = h('span', 'kv-k', k); if (id) l.appendChild(info(id)); kv.append(l, h('span', 'kv-v', v)); };
            add('Temperature', ok(d.temp) ? S.ctx.temp(d.temp) : 'n/a', 'drive.temp');
            add('Health (life left)', ok(d.lifePct) ? fmt(d.lifePct, 0) + ' %' : 'n/a', 'drive.smart');
            add('Data written (TBW)', ok(d.tbw) ? fmt(d.tbw, 2) + ' TB' : 'n/a', 'drive.tbw');
            c.appendChild(kv); grid.appendChild(c);
          });
          o.body.appendChild(grid);
        }
        // PC-on hours: one source for the whole page (the same daily figures the Network page uses).
        return activity().then(act => {
          if (!S) return;
          const recorded = act.length ? act.reduce((a, x) => a + (+x.onHours || 0), 0) : rec && rec.totalUptimeHours && ok(rec.totalUptimeHours.value) ? +rec.totalUptimeHours.value : null;
          const up = h('div', 'kpis');
          [['On since the last restart', live && ok(live.uptimeSec) ? fmtH(live.uptimeSec / 3600) : 'n/a', 'includes time before tracking began'],
            ['Total time recorded', fmtH(recorded), act.length ? 'over ' + act.length + (act.length === 1 ? ' day' : ' days') + ' of tracking' : '']].forEach(([k, v, n]) => {
            const x = h('div', 'kpi'); x.appendChild(h('div', 'kpi-k', k)); x.appendChild(h('div', 'kpi-v', v)); if (n) x.appendChild(h('div', 'note', n)); up.appendChild(x);
          });
          o.body.appendChild(up);
          o.drives = drives;
          const want = (S.known || []).filter(c => /^drive_.*_temp$/.test(c));
          return (want.length ? loadHistory(r, want) : Promise.resolve({})).then(data => {
            if (!S) return;
            const defs = Object.keys(data).filter(c => /^drive_.*_temp$/.test(c)).slice(0, 3).map((c, i) => ({ col: c, name: c.replace(/^drive_(.*)_temp$/, (m, x) => x.toUpperCase() + ': drive'), color: PAL3[i] }));
            o.boxes = [];
            if (defs.some(d => hasData(data[d.col]))) {
              const res = lineSection(o, o.body, defs, data, { yUnit: '°C', height: 240, title: 'Drive temperatures', thresholds: [{ value: 70, label: 'Drive limit 70 °C / 158 °F', color: 'var(--bad)' }] });
              if (res) { titleInfo(res.box, 'drive.temp'); o.boxes.push(res); o.data = data; trackLive(o, want); }
            }
            const days = { '24h': 1, '7d': 7, '30d': 30 }[r] || 7, cut = new Date(); cut.setHours(0, 0, 0, 0); cut.setDate(cut.getDate() - days + 1);
            const pd = x => { const p = String(x.date).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); };
            const items = act.filter(x => pd(x).getTime() >= cut.getTime()).map(x => ({ label: pd(x).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), value: +Math.min(24, +x.onHours || 0).toFixed(1) }));
            if (items.length && r !== '24h') {
              const b = h('div', 'chart'); o.body.appendChild(b);
              const hs = act.filter(x => pd(x).getTime() >= cut.getTime()), topD = hs.reduce((m, x) => (+x.onHours > +m.onHours ? x : m), hs[0]);
              chart('bar', b, { items: items.slice(-31), unit: 'h', title: 'Hours the PC was on, per day', itemNoun: 'day', height: 240, summary: hs.length === 1 ? 'The PC was on for ' + fmtH(+topD.onHours) + ' on ' + pd(topD).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + '.' : 'The PC was on for ' + fmtH(hs.reduce((a, x) => a + (+x.onHours || 0), 0)) + ' over ' + hs.length + ' days, most on ' + pd(topD).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' (' + fmtH(+topD.onHours) + ').' });
              o.upItems = items; if (!o.boxes.length) o.boxes.push({ box: b, series: [] });
            }
          });
        }).catch(() => { });
      }).then(() => { if (S && !o.body.children.length) emptyState(o.body); });
    };
    o.csv = () => {
      if (!o.drives || !o.drives.length) return false;
      downloadCSV('hg-storage.csv', ['drive', 'letters', 'total_gb', 'free_gb', 'temp_c', 'life_pct', 'tbw_tb'], o.drives.map(d => [d.name, asArr(d.letters).join(' '), d.totalGB, d.freeGB, d.temp, d.lifePct, d.tbw]));
    };
    o.png = () => o.boxes && o.boxes[0] && o.boxes[0].box;
    card(o); o.load(o.current);
  }

  /* ---------- 6. Crashes ---------- */
  function buildCrashes() {
    const o = { key: 'crashes', title: 'Crash history', info: 'stats.crashes', ranges: ['30d', '90d', 'all'], def: '90d',
      sub: 'Tap a crash to see what the PC was doing in the 10 minutes before it.' };
    o.load = r => {
      o.body.innerHTML = ''; o.body.appendChild(h('div', 'loading', 'Loading...'));
      apiGet('/api/crashes').then(res => {
        if (!S) return;
        const days = { '30d': 30, '90d': 90, all: 1e5 }[r], cut = Date.now() - days * 864e5;
        const list = asArr(Array.isArray(res) ? res : res.crashes).filter(c => (parseT(c.time) || 0) >= cut);
        o.list = list; o.body.innerHTML = '';
        if (!list.length) {
          const g = h('div', 'empty'); const ic = h('div', 'empty-icon'); ic.innerHTML = ICON.check; g.appendChild(ic); g.appendChild(h('div', 'empty-title', 'No crashes recorded in this range'));
          g.appendChild(h('div', 'empty-sub', 'Nice. If the PC ever crashes, the details show up here.')); o.body.appendChild(g); return;
        }
        const tbl = h('div', 'crashes');
        list.forEach(c => {
          const b = h('button', 'crash'); b.type = 'button';
          const sev = /BSOD|hard reset|power/i.test(c.type || '') ? 'bad' : /GPU/i.test(c.type || '') ? 'warn' : 'muted';
          b.appendChild(h('span', 'pill pill-' + sev, c.type || 'crash'));
          const mid = h('span', 'crash-main'); mid.appendChild(h('span', 'strong', c.likelyCause || 'Unclear from the available data'));
          mid.appendChild(h('span', 'note', when(c.time) + (c.confidence ? ', ' + c.confidence + ' confidence' : '') + (c.simulated ? ' (test)' : ''))); b.appendChild(mid);
          const chv = h('span', 'chev'); chv.innerHTML = ICON.chev; b.appendChild(chv);
          const det = h('div', 'crash-detail'); det.hidden = true;
          b.onclick = () => { det.hidden = !det.hidden; b.setAttribute('aria-expanded', !det.hidden); if (!det.hidden && !det.loaded) crashDetail(o, c, det); };
          b.setAttribute('aria-expanded', 'false');
          tbl.append(b, det);
        });
        o.body.appendChild(tbl);
      }).catch(() => { if (S) emptyState(o.body); });
    };
    o.csv = () => { if (!o.list || !o.list.length) return false; downloadCSV('hg-crashes.csv', ['time', 'type', 'likely_cause', 'confidence', 'bugcheck', 'app'], o.list.map(c => [c.time, c.type, c.likelyCause, c.confidence, c.bugcheck, c.app])); };
    o.png = () => o.bbBox;
    card(o); o.load(o.current);
  }
  function crashDetail(o, c, det) {
    det.loaded = true; det.innerHTML = ''; det.appendChild(h('div', 'loading', 'Loading...'));
    apiGet('/api/crashes?id=' + encodeURIComponent(c.id)).then(rec => {
      if (!S) return;
      det.innerHTML = '';
      const lc = rec.likelyCause || {};
      const ev = asArr(lc.evidence).filter(Boolean);
      if (ev.length) { det.appendChild(h('h4', 'h4', 'Evidence')); const ul = h('ul', 'list'); ev.forEach(e => ul.appendChild(h('li', '', String(e).replace(EMDASH, '-')))); det.appendChild(ul); }
      if (asArr(rec.nextSteps).length) { det.appendChild(h('h4', 'h4', 'What to try')); const ul = h('ul', 'list'); asArr(rec.nextSteps).forEach(e => ul.appendChild(h('li', '', String(e).replace(EMDASH, '-')))); det.appendChild(ul); }
      const bb = rec.blackbox;
      if (bb && bb.columns && asArr(bb.data).length) {
        bb.columns = asArr(bb.columns); bb.data = asArr(bb.data);
        const ci = n => bb.columns.indexOf(n), ti = ci('time');
        const ser = [['cpu_temp', 'Processor (CPU)', COLORS.cpu], ['gpu_temp', 'Graphics card (GPU)', COLORS.gpu], ['gpu_hotspot', 'GPU hottest spot', COLORS.hot]].map(([col, name, color]) => {
          const i = ci(col); if (i < 0) return null;
          const pts = bb.data.map(rw => [parseT(rw[ti]), num(rw[i]) > 0 ? +rw[i] : null]).filter(p => p[0] != null);
          return pts.some(p => ok(p[1])) ? { name, color, points: pts } : null;
        }).filter(Boolean);
        const pwr = ci('gpu_power') >= 0 ? bb.data.map(rw => [parseT(rw[ti]), num(rw[ci('gpu_power')])]) : null;
        det.appendChild(h('h4', 'h4', 'Black box: the 10 minutes before'));
        if (ser.length) { const b = h('div', 'chart'); det.appendChild(b); chart('line', b, { series: ser, yUnit: '°C', height: 180, title: 'Temperatures before the crash', thresholds: [{ value: 85, label: 'CPU limit 85 °C', color: 'var(--bad)' }, { value: 100, label: 'GPU hotspot limit 100 °C', color: 'var(--warn)' }] }); o.bbBox = b; }
        if (pwr && pwr.some(p => ok(p[1]))) { const b = h('div', 'chart'); det.appendChild(b); chart('line', b, { series: [{ name: 'GPU power', color: COLORS.gpu, points: pwr }], yUnit: 'W', height: 140, title: 'GPU power before the crash' }); if (!o.bbBox) o.bbBox = b; }
      } else det.appendChild(h('p', 'note', 'No black-box data for this crash (the recorder was not running yet).'));
    }).catch(() => { det.loaded = false; emptyState(det, 'Details are not available yet, check back in a few minutes'); });
  }

  /* ---------- 7. Records ---------- */
  function buildRecords() {
    const o = { key: 'records', title: 'All-time records', info: 'stats.records', ranges: ['24h', '7d', '30d', 'all'], def: '30d',
      sub: 'Record highs since tracking started. The chart shows the selected range against the records.' };
    o.load = r => {
      o.body.innerHTML = ''; o.body.appendChild(h('div', 'loading', 'Loading...'));
      Promise.all([apiGet('/api/records'), activity()]).then(([rec, act]) => {
        if (!S) return;
        o.rec = rec; o.body.innerHTML = '';
        // Same PC-on figure as the Storage card above (daily tracking), so the page never shows two different totals.
        if (act.length) rec.totalUptimeHours = Object.assign({}, rec.totalUptimeHours, { value: act.reduce((a, x) => a + (+x.onHours || 0), 0) });
        const rows = [
          ['Hottest CPU', rec.maxCpuTemp, v => S.ctx.temp(v), 'cpu.temp'],
          ['Hottest GPU', rec.maxGpuTemp, v => S.ctx.temp(v), 'gpu.temp'],
          ['Most GPU power', rec.maxGpuPower, v => fmt(v, 0) + ' W', 'gpu.power'],
          ['Total time on', rec.totalUptimeHours, v => fmtH(v), 'stats.uptime'],
          ['Total gaming time', rec.totalGamingHours, v => fmtH(v), 'stats.sessions'],
          ['Longest gaming session', rec.longestSession, v => dur(v), 'stats.sessions']
        ];
        const grid = h('div', 'records'); o.rows = [];
        rows.forEach(([label, x, f, id, extra, alt]) => {
          if (!x) return;
          const has = alt ? !!(extra && extra(x)) : ok(x.value);
          const c = h('div', 'record');
          const top = h('div', 'tile-top'); top.appendChild(h('span', 'tile-label', label)); top.appendChild(info(id)); c.appendChild(top);
          const val = alt ? (extra(x) || 'Not yet') : has ? f(x.value) : 'Not yet';
          c.appendChild(h('div', 'record-v', val));
          const sub = [alt ? alt(x) : extra && extra(x), has && x.date ? when(x.date) : ''].filter(Boolean).join(', ');
          c.appendChild(h('div', 'note', sub || (has ? '' : 'Will appear after more use')));
          grid.appendChild(c); o.rows.push([label, val, x.date || '']);
        });
        o.body.appendChild(grid);
        return loadHistory(r, ['cpu_temp', 'gpu_temp']).then(data => {
          if (!S) return;
          const th = [];
          if (rec.maxCpuTemp && ok(rec.maxCpuTemp.value)) th.push({ value: +rec.maxCpuTemp.value, label: 'CPU record', color: COLORS.cpu });
          if (rec.maxGpuTemp && ok(rec.maxGpuTemp.value)) th.push({ value: +rec.maxGpuTemp.value, label: 'GPU record', color: COLORS.gpu });
          const pts = [].concat(data.cpu_temp || [], data.gpu_temp || []).filter(p => p && ok(p[1]) && p[0] != null);
          const span = pts.length ? Math.max(...pts.map(p => p[0])) - Math.min(...pts.map(p => p[0])) : 0;
          if (pts.length < 3 || span < 10 * 60e3) { const e = h('div'); o.body.appendChild(e); emptyState(e, 'Collecting. Check back after a day of use.', null); return; }
          const res = lineSection(o, o.body, [{ col: 'cpu_temp', name: 'Processor (CPU)', color: COLORS.cpu }, { col: 'gpu_temp', name: 'Graphics card (GPU)', color: COLORS.gpu }], data, { yUnit: '°C', height: 240, title: 'Temperatures vs records', thresholds: th });
          o.box = res && res.box;
          if (res) { o.data = data; o.boxes = [res]; trackLive(o, ['cpu_temp', 'gpu_temp']); }
        }).catch(() => { });
      }).catch(() => { if (S) emptyState(o.body); });
    };
    o.csv = () => { if (!o.rows || !o.rows.length) return false; downloadCSV('hg-records.csv', ['record', 'value', 'date'], o.rows); };
    o.png = () => o.box;
    card(o); o.load(o.current);
  }

  /* ---------- 8. Benchmark ---------- */
  /* The test reports separate numbers (CPU, disks, GPU), no single score. When there is no score we work out a
     "speed index": every measured number compared with the first run (first run = 100), averaged. Higher is faster. */
  const BENCH_KEYS = [['cpuMulti', 'CPU, all threads', 'MiB/s'], ['cpuSingle', 'CPU, one thread', 'MiB/s'], ['gpuTFLOPS', 'Graphics card', 'TFLOPS'],
    ['diskC_readMBs', 'C: read', 'MB/s'], ['diskC_writeMBs', 'C: write', 'MB/s'], ['diskG_readMBs', 'D: read', 'MB/s'], ['diskG_writeMBs', 'D: write', 'MB/s']];
  function benchList(res) {
    let arr = res && res.results != null ? res.results : res && res.runs != null ? res.runs : res;
    if (arr && !Array.isArray(arr) && !Array.isArray(arr.value) && (Array.isArray(arr.results) || Array.isArray(arr.runs))) arr = arr.results || arr.runs;
    const list = asArr(arr).filter(x => x && typeof x === 'object').map(x => ({ x, t: parseT(x.time || x.date || x.finishedAt || x.startedAt) })).filter(b => b.t != null).sort((a, b) => a.t - b.t);
    const base = {};
    list.forEach(b => BENCH_KEYS.forEach(([k]) => { if (base[k] == null && ok(b.x[k]) && b.x[k] > 0) base[k] = +b.x[k]; }));
    list.forEach(b => {
      const given = num(b.x.score != null ? b.x.score : b.x.total != null ? b.x.total : b.x.overall);
      if (given != null) { b.score = given; return; }
      const rs = BENCH_KEYS.map(([k]) => (ok(b.x[k]) && base[k] ? b.x[k] / base[k] : null)).filter(v => v != null && v > 0);
      b.score = rs.length ? 100 * Math.exp(rs.reduce((a, v) => a + Math.log(v), 0) / rs.length) : null;
      b.derived = true;
    });
    return list.filter(b => ok(b.score));
  }
  function buildBench() {
    const o = { key: 'bench', title: 'Benchmark', info: 'stats.bench', ranges: ['30d', '90d', 'all'], def: 'all',
      sub: 'A quick 60 second test. Run it now and then to see if your PC is getting slower. Higher is better.' };
    o.load = r => {
      o.body.innerHTML = '';
      const top = h('div', 'bench-top');
      const btn = h('button', 'btn btn-primary', 'Run quick test (60 s)'); btn.type = 'button';
      const prog = h('div', 'progress'); prog.hidden = true; const bar = h('div', 'progress-fill'); prog.appendChild(bar);
      const msg = h('div', 'note', '');
      top.append(btn, prog, msg); o.body.appendChild(top);
      const res = h('div', 'bench-res'); o.body.appendChild(res);
      o.btn = btn; o.prog = prog; o.bar = bar; o.msg = msg; o.res = res;
      btn.onclick = () => startBench(o);
      S.ctx.api.get('/api/bench/status').then(st => { if (S) { showBench(o, st, r); if (st && st.running) watchBench(o); } }).catch(() => { if (S) emptyState(res, 'No benchmark results yet. Press the button to run the first one.', null); });
    };
    o.csv = () => { if (!o.runs || !o.runs.length) return false; downloadCSV('hg-benchmark.csv', ['time', 'score'], o.runs.map(b => [new Date(b.t).toISOString(), b.score])); };
    o.png = () => o.box;
    card(o); o.load(o.current);
  }
  function showBench(o, st, r) {
    r = r || o.current;
    const all = benchList(st && st.results);
    const days = { '30d': 30, '90d': 90, all: 1e5 }[r], cut = Date.now() - days * 864e5;
    const runs = all.filter(b => b.t >= cut); o.runs = runs;
    o.res.innerHTML = '';
    if (st && st.available === false) o.msg.textContent = 'The test is not installed yet.';
    if (!all.length) return emptyState(o.res, 'No benchmark results yet. Press the button to run the first one.', null);
    const last = all[all.length - 1], best = all.reduce((m, b) => (b.score > m.score ? b : m), all[0]);
    const lbl = last.derived ? 'speed index' : 'score';
    const prev = all.length > 1 ? all.slice(0, -1).slice(-5) : [];
    const avgPrev = prev.length ? prev.reduce((a, b) => a + b.score, 0) / prev.length : null;
    const diff = avgPrev ? (last.score - avgPrev) / avgPrev * 100 : null;
    const kpis = h('div', 'kpis');
    [['Latest ' + lbl, fmt(last.score, 0), when(last.t)], ['Best ' + lbl, fmt(best.score, 0), when(best.t)],
      ['Compared to before', diff == null ? 'First run' : (diff >= 0 ? '+' : '') + fmt(diff, 1) + ' %', diff == null ? '' : Math.abs(diff) < 3 ? 'Same as usual, all good' : diff > 0 ? 'Faster than usual' : 'Slower than usual']].forEach(([k, v, n]) => {
      const x = h('div', 'kpi'); x.appendChild(h('div', 'kpi-k', k)); x.appendChild(h('div', 'kpi-v', v)); if (n) x.appendChild(h('div', 'note', n)); kpis.appendChild(x);
    });
    o.res.appendChild(kpis);
    if (last.derived) o.res.appendChild(h('p', 'note', 'Speed index is worked out on this page: each result below compared with your first run (first run = 100), then averaged. Higher is faster.'));
    // the real measured numbers from the latest run
    const mt = h('div', 'kv bench-kv');
    BENCH_KEYS.forEach(([k, name, unit]) => { if (ok(last.x[k])) mt.append(h('span', 'kv-k', name), h('span', 'kv-v', fmt(last.x[k], unit === 'TFLOPS' ? 1 : 0) + ' ' + unit)); });
    if (ok(last.x.cpuTempMaxC)) mt.append(h('span', 'kv-k', 'Hottest CPU during the test'), h('span', 'kv-v', S.ctx.temp(last.x.cpuTempMaxC)));
    if (ok(last.x.gpuTempMaxC)) mt.append(h('span', 'kv-k', 'Hottest GPU during the test'), h('span', 'kv-v', S.ctx.temp(last.x.gpuTempMaxC)));
    if (mt.children.length) { o.res.appendChild(h('h3', 'h3', 'Latest run, measured')); o.res.appendChild(mt); }
    if (runs.length > 1) {
      o.res.appendChild(h('h3', 'h3', 'Is my PC getting slower?'));
      o.box = h('div', 'chart'); o.res.appendChild(o.box);
      chart('line', o.box, { series: [{ name: last.derived ? 'Speed index' : 'Score', color: COLORS.cpu, points: runs.map(b => [b.t, b.score]) }], yUnit: '', height: 200, title: last.derived ? 'Speed index over time' : 'Benchmark score over time' });
    } else o.res.appendChild(h('p', 'note', 'Run the test again another day to see a trend line.'));
  }
  function watchBench(o) {
    o.btn.disabled = true; o.prog.hidden = false; const t0 = Date.now();
    clearInterval(S.benchTimer); let fails = 0;
    S.benchTimer = setInterval(() => {
      if (!S) return;
      S.ctx.api.get('/api/bench/status').then(st => {
        if (!S) return;
        fails = 0;
        const p = st && st.progress, pct = p && ok(p.pct) ? +p.pct : p && ok(p.percent) ? +p.percent : Math.min(95, (Date.now() - t0) / 600);
        o.bar.style.width = Math.max(2, Math.min(100, pct)) + '%';
        o.msg.textContent = (p && (p.step || p.phase || p.message)) || 'Testing... keep the PC idle';
        if (!st || !st.running) {
          clearInterval(S.benchTimer); o.btn.disabled = false; o.prog.hidden = true;
          o.msg.textContent = st && st.exitCode && st.exitCode !== 0 ? 'The test stopped early. Try again later.' : 'Done.';
          showBench(o, st);
          if (!(st && st.exitCode)) S.ctx.toast('Benchmark finished');
        }
      }).catch(() => {
        if (!S || ++fails < 4) return;
        clearInterval(S.benchTimer); o.btn.disabled = false; o.prog.hidden = true;
        o.msg.textContent = 'The test stopped early. Try again.';
      });
    }, 1500);
  }
  function startBench(o) {
    if (!S.ctx.api.post) return;
    o.btn.disabled = true; o.msg.textContent = 'Starting...';
    S.ctx.api.post('/api/action', { id: 'benchmark' }).then(r => {
      if (!S) return;
      if (r && r.ok === false && !r.running) { o.btn.disabled = false; o.msg.textContent = r.message ? String(r.message).replace(EMDASH, '-') : 'The test could not start. Try again later.'; return; }
      watchBench(o);
    }).catch(() => { if (S) { o.btn.disabled = false; o.msg.textContent = 'The test could not start. Try again later.'; } });
  }

  /* ---------- view entry ---------- */
  HGViews.stats = {
    title: 'Stats',
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 5-7"/></svg>',
    render(container, ctx) {
      this.destroy();
      ensureCss();
      ctx = Object.assign({ temp: c => Math.round(c) + ' °C / ' + Math.round(c * 9 / 5 + 32) + ' °F', toast: () => { }, settings: { get: () => null, set: () => { } } }, ctx);
      S = { ctx, charts: new Set(), known: null, liveCards: [] };
      const root = h('div', 'root');
      S.root = root; container.innerHTML = ''; container.appendChild(root);
      const head = h('div', 'head');
      head.appendChild(h('h1', 'h1', 'Stats'));
      head.appendChild(h('p', 'sub', 'Everything your PC measures, in numbers. Temperatures show °C and °F.'));
      root.appendChild(head);
      if (ctx.online === false) { const b = h('div', 'banner'); b.textContent = 'The app\'s background part is starting. Numbers will appear in a moment.'; root.appendChild(b); }
      buildLive();
      const T = { yUnit: '°C' };
      // first fetch the column list once so all cards request only existing series
      const ready = ctx.api.get('/api/history?range=1h').then(r => { if (S && r && r.columns) S.known = r.columns; }).catch(() => { });
      ready.then(() => {
        if (!S) return;
        historyCard('temps', 'Temperatures and fans over time', 'stats.temps', 'Lines above the red marks mean the part is running hot.', [
          { title: 'Temperatures', info: 'cpu.temp', defs: [{ col: 'cpu_temp', name: 'Processor (CPU)', color: COLORS.cpu }, { col: 'gpu_temp', name: 'Graphics card (GPU)', color: COLORS.gpu }, { col: 'gpu_hotspot', name: 'GPU hottest spot', color: COLORS.hot }],
            opts: Object.assign({ yMin: 20, yMax: 110, thresholds: [{ value: 85, label: 'CPU limit 85 °C', color: 'var(--bad)' }, { value: 100, label: 'GPU hotspot limit 100 °C', color: 'var(--warn)' }] }, T) },
          { title: 'Fan speeds', info: 'fan.rpm', fans: true, defs: [], opts: { yUnit: 'RPM' } }
        ]);
        historyCard('perf', 'Performance and power', 'stats.perf', 'How hard the parts worked and how much power they used.', [
          { title: 'Load', info: 'cpu.load', defs: [{ col: 'cpu_load', name: 'Processor (CPU)', color: COLORS.cpu }, { col: 'gpu_load', name: 'Graphics card (GPU)', color: COLORS.gpu }], opts: { yUnit: '%', yMin: 0, yMax: 100 } },
          { title: 'Power', info: 'gpu.power', defs: [{ col: 'cpu_power', name: 'Processor (CPU)', color: COLORS.cpu }, { col: 'gpu_power', name: 'Graphics card (GPU)', color: COLORS.gpu }], opts: { yUnit: 'W' } },
          { title: 'Clock speeds', info: 'gpu.clock', defs: [{ col: 'cpu_clock_mhz', name: 'Processor (CPU)', color: COLORS.cpu }, { col: 'gpu_core_clock', name: 'Graphics card (GPU)', color: COLORS.gpu }], opts: { yUnit: 'MHz' } },
          { title: 'VRAM used', info: 'gpu.vram', defs: [{ col: 'gpu_vram_used_mb', name: 'Graphics memory (VRAM)', color: COLORS.gpu, scale: 1 / 1024 }], opts: { yUnit: 'GB', yMin: 0 } },
          { title: 'RAM used', info: 'ram.used', defs: [{ col: 'ram_used_gb', name: 'RAM', color: COLORS.ram }], opts: { yUnit: 'GB' } }
        ]);
        buildSessions(); buildStorage(); buildCrashes(); buildRecords(); buildBench();
      });
      poll();
      S.timer = setInterval(poll, 2000);
      S.slowTimer = setInterval(resyncSlow, 60000);
    },
    destroy() {
      if (!S) return;
      clearInterval(S.timer); clearInterval(S.benchTimer); clearInterval(S.slowTimer);
      S.charts.forEach(el => { try { el.__hgc && el.__hgc.destroy(); } catch (_) { } });
      if (S.root && S.root.parentNode) S.root.parentNode.removeChild(S.root);
      S = null;
    }
  };
})();
