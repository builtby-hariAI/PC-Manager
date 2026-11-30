/* PC Manager - NETWORK & ACTIVITY view. Offline: reads /api/netstats from the local helper only. */
(function () {
  'use strict';
  window.HGViews = window.HGViews || {};
  const SRC = (document.currentScript && document.currentScript.src) || '';
  function ensureCss() {
    if (document.getElementById('hg-net-css') || SRC.split('?')[0].slice(-12) !== '/netstats.js') return;  /* bundled build: CSS is already in the page */
    const l = document.createElement('link');
    l.id = 'hg-net-css'; l.rel = 'stylesheet'; l.href = SRC.replace(/netstats\.js(\?.*)?$/, 'netstats.css');
    document.head.appendChild(l);
  }

  const ok = v => v != null && v !== '' && isFinite(v);
  /* Accepts an array, a single object, or PowerShell's {value:[...],Count:n}; always returns an array. */
  function asArr(x) {
    if (Array.isArray(x)) return x;
    if (x == null || x === '') return [];
    if (typeof x === 'object' && Array.isArray(x.value)) return x.value;
    return [x];
  }
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  /* One rounding rule for hours on this page (same as Stats): minutes under 1 h, else 1 decimal. */
  function fmtH(x) { return !ok(x) ? 'n/a' : x < 1 ? Math.round(x * 60) + ' min' : n0(x, 1) + ' h'; }
  function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls.split(' ').map(c => (c.startsWith('=') ? c.slice(1) : 'hg-net-' + c)).join(' ');
    if (text != null) e.textContent = text;
    return e;
  }
  const n0 = (v, d) => (+v).toLocaleString(undefined, { maximumFractionDigits: d == null ? 1 : d });
  function bytes(b) {
    if (!ok(b)) return 'n/a';
    const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, v = +b;
    while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
    return n0(v, v < 10 && i ? 2 : 1) + ' ' + u[i];
  }
  function kbps(v) { return !ok(v) ? 'n/a' : v >= 1000 ? n0(v / 1000, 1) + ' Mbps' : n0(v, 0) + ' kbps'; }
  function speed(bps) { return !ok(bps) || !bps ? 'n/a' : bps >= 1e9 ? n0(bps / 1e9, 1) + ' Gbps' : n0(bps / 1e6, 0) + ' Mbps'; }
  function hrs(x) { return fmtH(x); }
  function secs(s) { return s >= 3600 ? hrs(s / 3600) : s >= 60 ? Math.round(s / 60) + ' min' : s + ' s'; }
  const parseDay = d => { const p = d.split('-'); return new Date(+p[0], p[1] - 1, +p[2]); };
  const dayKey = dt => dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
  const shortDay = d => parseDay(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  function ms(v) { return !ok(v) ? 'n/a' : v < 1 ? 'under 1 ms' : n0(v, 1) + ' ms'; }

  function downloadCSV(name, header, rows) {
    const q = v => (v == null ? '' : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
    const txt = [header.map(q).join(',')].concat(rows.map(r => r.map(q).join(','))).join('\r\n') + '\r\n';
    const a = document.createElement('a'), url = URL.createObjectURL(new Blob(['﻿' + txt], { type: 'text/csv;charset=utf-8' }));
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  let S = null;
  const SVG = d => '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  const ICONS = {
    CSV: SVG('<path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 19h14"/>'),
    PNG: SVG('<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m20.5 16-5-5-8 8"/>'),
    Refresh: SVG('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/>'),
    empty: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h4l3 7 4-14 3 7h4"/></svg>'
  };

  function empty(title, text, action) {
    const e = h('div', 'empty'), ic = h('span', 'empty-ic'); ic.innerHTML = ICONS.empty; e.appendChild(ic);
    e.appendChild(h('b', null, title)); e.appendChild(h('span', null, text)); if (action) e.appendChild(action); return e;
  }
  function card(title, infoId, tools) {
    const c = h('section', 'card'), t = h('h3');
    t.appendChild(h('span', 'sp', title));
    if (infoId && S.ctx.info) t.insertBefore(S.ctx.info(infoId), t.lastChild.nextSibling);
    (tools || []).forEach(b => t.appendChild(b));
    c.appendChild(t); return c;
  }
  function btn(label, fn, aria) { const b = h('button', 'btn'); if (ICONS[label]) b.innerHTML = ICONS[label]; b.appendChild(h('span', null, label)); b.type = 'button'; if (aria) b.setAttribute('aria-label', aria); b.onclick = fn; return b; }
  function pngBtn(getEl, name) {
    return btn('PNG', () => {
      const el = getEl(); if (!el || !S.ctx.charts || !S.ctx.charts.exportPNG) return S.ctx.toast && S.ctx.toast('Nothing to export yet');
      S.ctx.charts.exportPNG(el, name).then(() => S.ctx.toast && S.ctx.toast('Saved ' + name)).catch(() => S.ctx.toast && S.ctx.toast('PNG export failed'));
    }, 'Save chart as PNG');
  }
  function kv(grid, label, value, infoId, extra) {
    const d = h('div'), k = h('div', 'k', label);
    if (S.ctx.info) k.appendChild(S.ctx.info(infoId));
    const v = h('div', 'v', value); if (extra) v.appendChild(extra);
    d.appendChild(k); d.appendChild(v); grid.appendChild(d);
  }

  /* ---------- sections ---------- */
  function connectionCard(c) {
    const el = card('Live connection', 'net-connection', [btn('Refresh', () => load(true))]);
    if (!c || !c.adapter) { el.appendChild(empty('No active adapter found', 'Plug in a cable or join Wi-Fi, then press Refresh.')); return el; }
    el.appendChild(h('div', 'sub', c.description || ''));
    const g = h('div', 'kv');
    kv(g, 'Adapter', c.adapter, 'net-adapter');
    kv(g, 'Type', c.type || 'n/a', 'net-type');
    kv(g, 'Link speed', speed(c.linkSpeedBps), 'net-link-speed');
    if (c.type === 'Wi-Fi') {
      const w = c.wifi || {}, bars = h('span', 'signal'), lv = ok(w.signalPct) ? Math.ceil(w.signalPct / 25) : 0;
      [5, 8, 11, 14].forEach((ht, i) => { const b = h('i', i < lv ? '=on' : null); b.style.height = ht + 'px'; bars.appendChild(b); });
      kv(g, 'Wi-Fi signal', ok(w.signalPct) ? w.signalPct + ' %' : 'n/a', 'net-wifi-signal', bars);
      kv(g, 'Wi-Fi band', w.band || 'n/a', 'net-wifi-band');
      if (w.ssid) kv(g, 'Network name', w.ssid, 'net-ssid');
    }
    kv(g, 'Local IP', c.localIp ? c.localIp + (ok(c.prefix) ? ' /' + c.prefix : '') : 'n/a', 'net-local-ip');
    kv(g, 'Router (gateway)', c.gateway || 'n/a', 'net-gateway');
    const p = c.ping;
    if (p && !p.skipped) {
      kv(g, 'Router ping', p.received ? ms(p.avgMs) : 'no reply', 'net-router-ping');
      kv(g, 'Ping range', p.received ? (ms(p.minMs) === ms(p.maxMs) ? ms(p.minMs) + ', every time' : ms(p.minMs) + ' to ' + ms(p.maxMs)) : 'n/a', 'net-ping-range');
      kv(g, 'Packet loss', p.lossPct + ' % (' + p.received + ' of ' + p.sent + ')', 'net-packet-loss');
    } else kv(g, 'Router ping', p && p.skipped ? 'skipped' : 'n/a', 'net-router-ping');
    el.appendChild(g); return el;
  }

  function usageCard(d) {
    const el = card('Data used', 'net-data-used', [
      btn('CSV', () => downloadCSV('data-used-daily.csv', ['date', 'download_bytes', 'upload_bytes', 'total_bytes'], asArr(d.daily).map(r => [r.date, r.downBytes, r.upBytes, r.downBytes + r.upBytes])), 'Export daily data used as CSV'),
      pngBtn(() => S.usageEl, 'data-used-daily.png')]);
    const t = h('div', 'tiles');
    [['Today', d.today], ['Last 7 days', d.week], ['This month', d.month]].forEach(([l, v]) => {
      const x = h('div', 'tile'); x.appendChild(h('small', null, l)); const bt = bytes(v && v.totalBytes).split(' '), big = h('b', null, bt[0]); if (bt[1]) big.appendChild(h('span', 'u', bt[1])); x.appendChild(big);
      x.appendChild(h('small', null, 'down ' + bytes(v && v.downBytes) + ', up ' + bytes(v && v.upBytes))); t.appendChild(x);
    });
    el.appendChild(t);
    const rows = asArr(d.daily).filter(r => r && r.date).slice(-30);
    if (!rows.length) { el.appendChild(empty('No traffic history yet', 'The sensor collector writes it every 10 s. Check back in a bit.')); return el; }
    const box = h('div'); el.appendChild(box); S.usageEl = box;
    const big = rows.reduce((m, r) => ((+r.downBytes || 0) + (+r.upBytes || 0) > (+m.downBytes || 0) + (+m.upBytes || 0) ? r : m), rows[0]);
    const sum = rows.length === 1 ? 'You used ' + bytes((+big.downBytes || 0) + (+big.upBytes || 0)) + ' on ' + shortDay(big.date) + ' (' + bytes(big.downBytes) + ' down, ' + bytes(big.upBytes) + ' up).'
      : 'Your biggest day was ' + shortDay(big.date) + ' with ' + bytes((+big.downBytes || 0) + (+big.upBytes || 0)) + '. Total ' + bytes(rows.reduce((a, r) => a + (+r.downBytes || 0) + (+r.upBytes || 0), 0)) + ' over ' + plural(rows.length, 'day') + '.';
    S.charts.push(S.ctx.charts.bar(box, { title: 'Data used per day', unit: 'MB', height: 220, itemNoun: 'day', summary: sum,
      items: rows.map(r => ({ label: String(parseDay(r.date).getDate()), value: Math.round((r.downBytes + r.upBytes) / 1e5) / 10 })) }));
    if (d.note) el.appendChild(h('div', 'sub', d.note)).style.margin = '8px 0 0';
    return el;
  }

  /* Traffic: 5-minute averages from the history, plus a live tail from the sensors every 2 s.
     The unit (kbps or Mbps) is chosen once from the biggest value and used for every tick, label and delta. */
  function trafficSeries() {
    const T = S.traffic, all = T.down.concat(T.up).map(p => p[1]).filter(ok);
    const mb = Math.max(0, ...all) >= 1000, f = mb ? 1000 : 1;
    const conv = arr => arr.map(p => [p[0], ok(p[1]) ? p[1] / f : null]);
    return { unit: mb ? 'Mbps' : 'kbps', series: [{ name: 'Download', color: 'var(--hg-net-accent)', points: conv(T.down) }, { name: 'Upload', color: 'var(--hg-net-up)', points: conv(T.up) }] };
  }
  function trafficOpts() {
    const t = trafficSeries();
    return { height: 240, yUnit: t.unit, yMin: 0, gapMs: 16 * 60e3, series: t.series, summary: p => {
      const dn = p.ser[0] && p.ser[0].st;
      if (!dn) return 'No traffic recorded yet.';
      const when = new Date(dn.maxT).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
      return 'Downloads peaked at ' + n0(dn.max, 1) + ' ' + t.unit + ' around ' + when + '. On average it was ' + n0(dn.avg, 1) + ' ' + t.unit + ' down and ' + n0(p.ser[1] && p.ser[1].st ? p.ser[1].st.avg : 0, 1) + ' ' + t.unit + ' up.';
    } };
  }
  function trafficCard(tr) {
    const rows = asArr(tr && tr.rows).filter(r => Array.isArray(r));
    const pts = i => rows.map(r => [Date.parse(r[0]), ok(r[i]) ? +r[i] : null]).filter(p => !isNaN(p[0]));
    S.traffic = { down: pts(2), up: pts(1) };
    const series = () => trafficSeries().series.map(s => Object.assign({}, s, { name: s.name + ' (' + trafficSeries().unit + ')' }));
    const el = card('Download and upload, last 24 hours', 'net-traffic', [
      btn('CSV', () => S.ctx.charts.exportCSV('traffic-24h.csv', series()), 'Export traffic as CSV'),
      pngBtn(() => S.trafficEl, 'traffic-24h.png')]);
    el.appendChild(h('div', 'sub', '5-minute averages from all physical adapters'));
    if (!rows.length) { el.appendChild(empty('No traffic samples yet', 'Traffic shows up here once the collector has been running for a few minutes.')); return el; }
    const box = h('div'); el.appendChild(box); S.trafficEl = box;
    S.trafficChart = S.ctx.charts.line(box, trafficOpts());
    S.charts.push(S.trafficChart);
    return el;
  }

  function heatCard(act) {
    const el = card('PC-on hours', 'net-heatmap', [btn('CSV', () => downloadCSV('activity-daily.csv', ['date', 'pc_on_hours', 'gaming_hours', 'other_hours'], act.map(a => [a.date, a.onHours, a.gamingHours, Math.max(0, +(a.onHours - a.gamingHours).toFixed(2))])), 'Export daily activity as CSV')]);
    if (!act.length) { el.appendChild(empty('No activity yet', 'Every day the PC is on adds a square here.')); return el; }
    const map = new Map(act.map(a => [a.date, +a.onHours || 0]));
    const end = new Date(); end.setHours(0, 0, 0, 0);
    const start = new Date(end); start.setDate(start.getDate() - 7 * 26 + 1); start.setDate(start.getDate() - start.getDay());
    const grid = h('div', 'heat-grid'); grid.setAttribute('role', 'img');
    let total = 0, daysOn = 0;
    for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const k = dayKey(d), v = map.get(k) || 0, c = h('div', 'cell');
      c.dataset.l = v <= 0 ? 0 : v < 2 ? 1 : v < 5 ? 2 : v < 9 ? 3 : 4;
      c.title = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) + ': ' + (v ? hrs(v) : 'off or no data');
      if (v > 0) { total += v; daysOn++; }
      grid.appendChild(c);
    }
    grid.setAttribute('aria-label', 'PC on ' + fmtH(total) + ' over ' + plural(daysOn, 'day') + ' in the last 26 weeks');
    el.appendChild(h('div', 'sub', 'The PC was on for ' + fmtH(total) + ' over ' + plural(daysOn, 'day') + ' in the last 26 weeks.'));
    const row = h('div', 'heat-row'), left = h('div', 'heat-main');
    const wrap = h('div', 'heat'); wrap.appendChild(grid); left.appendChild(wrap);
    const lg = h('div', 'legend'); lg.appendChild(h('span', null, 'Less'));
    [0, 1, 2, 3, 4].forEach(l => { const c = h('span', 'cell'); c.dataset.l = l; lg.appendChild(c); });
    lg.appendChild(h('span', null, 'More')); left.appendChild(lg); row.appendChild(left);
    const side = h('div', 'heat-side');
    const split = t => { const m = /^([\d.,]+) (.+)$/.exec(t); return m ? [m[1], m[2]] : [t, '']; };
    [[...split(fmtH(total)), 'PC on in 26 weeks'], [String(daysOn), daysOn === 1 ? 'day' : 'days', 'with the PC on'], [...split(fmtH(daysOn ? total / daysOn : 0)), 'average on those days']].forEach(([v, u, l]) => {
      const s = h('div', 'stat'), b = h('b', null, v); if (u) b.appendChild(h('span', 'u', u)); s.appendChild(b); s.appendChild(h('small', null, l)); side.appendChild(s);
    });
    row.appendChild(side); el.appendChild(row);
    requestAnimationFrame(() => { wrap.scrollLeft = wrap.scrollWidth; });
    return el;
  }

  function stackCard(act) {
    const el = card('Gaming vs other, per day', 'net-gaming-split');
    const rows = act.slice(-30);
    if (!rows.some(r => r.onHours > 0 || r.gamingHours > 0)) { el.appendChild(empty('Nothing to split yet', 'Gaming sessions and PC-on time will stack up here day by day.')); return el; }
    const lg = h('div', 'sub');
    lg.appendChild(h('span', 'sw')).style.background = 'var(--hg-net-game)'; lg.appendChild(document.createTextNode('Gaming'));
    const o = h('span', 'sw'); o.style.background = 'var(--hg-net-other)'; lg.appendChild(o); lg.appendChild(document.createTextNode('Other'));
    lg.firstChild.style.marginLeft = '0'; lg.className = 'hg-net-key';
    const peak = Math.max(...rows.map(r => Math.max(+r.onHours || 0, +r.gamingHours || 0)));
    const max = peak <= 1 ? 1 : peak <= 2 ? 2 : peak <= 4 ? 4 : peak <= 8 ? 8 : peak <= 12 ? 12 : 24;
    const plot = h('div', 'plot'), yax = h('div', 'yax');
    [1, 0.75, 0.5, 0.25, 0].forEach(f => { const t = h('span', null, fmtH(max * f).replace(' min', ' m')); t.style.top = ((1 - f) * 100) + '%'; yax.appendChild(t); });
    const st = h('div', 'stack'), ax = h('div', 'axis');
    [0.25, 0.5, 0.75].forEach(f => { const gl = h('i', 'hl'); gl.style.bottom = (f * 100) + '%'; st.appendChild(gl); });
    rows.forEach((r, i) => {
      const on = +r.onHours || 0, gm = +r.gamingHours || 0, g = Math.min(gm, Math.max(on, gm)), ot = Math.max(0, on - g);
      const col = h('div', 'col'); col.tabIndex = 0;
      const label = shortDay(r.date) + ': gaming ' + hrs(g) + ', other ' + hrs(ot);
      col.title = label; col.setAttribute('aria-label', label);
      const gb = h('div', '=g'); gb.style.height = (g / max * 100) + '%';
      const ob = h('div', '=o'); ob.style.height = (ot / max * 100) + '%';
      col.appendChild(gb); col.appendChild(ob); st.appendChild(col);
      ax.appendChild(h('span', null, i % Math.ceil(rows.length / 8) === 0 ? String(parseDay(r.date).getDate()) : ''));
    });
    plot.appendChild(yax); const right = h('div', 'plot-main'); right.appendChild(st); right.appendChild(ax); plot.appendChild(right);
    el.appendChild(plot); el.appendChild(lg);
    const tg = rows.reduce((a, r) => a + (+r.gamingHours || 0), 0), to = rows.reduce((a, r) => a + (+r.onHours || 0), 0);
    el.querySelector('h3').after(h('div', 'sub', 'Gaming was ' + (to ? Math.round(tg / to * 100) : 0) + '% of PC-on time (' + fmtH(tg) + ' of ' + fmtH(to) + ') over the last ' + plural(rows.length, 'day') + '.'));
    return el;
  }

  function appsCard(t) {
    if (t) t.apps = asArr(t.apps).filter(a => a && a.name);
    const el = card('Top apps by time', 'net-top-apps', t && t.apps && t.apps.length ? [btn('CSV', () => downloadCSV('top-apps.csv', ['app', 'seconds'], t.apps.map(a => [a.name, a.seconds])), 'Export top apps as CSV')] : []);
    if (!t || !t.apps || !t.apps.length) { el.appendChild(empty('App names are not recorded', 'For privacy this PC does not log which app or game is in front.')); return el; }
    el.appendChild(h('div', 'sub', 'From the last ' + secs(t.windowSec) + ' of samples. ' + t.apps[0].name + ' was in front most of the time.'));
    const max = t.apps[0].seconds || 1, list = h('div', 'apps');
    t.apps.forEach(a => {
      const r = h('div', 'app'), b = h('div', '=bar');
      b.style.width = (a.seconds / max * 100) + '%';
      r.appendChild(h('span', '=name', a.name)); const w = h('div'); w.appendChild(b); r.appendChild(w); r.appendChild(h('span', '=t', secs(a.seconds)));
      list.appendChild(r);
    });
    el.appendChild(list); return el;
  }

  /* ---------- lifecycle ---------- */
  function clearCharts() { (S.charts || []).forEach(c => { try { c && c.destroy && c.destroy(); } catch (e) { } }); S.charts = []; }
  function paint(d) {
    clearCharts(); S.body.textContent = '';
    if (!d || d.ok === false) { S.body.appendChild(empty('Could not read network stats', 'The app\'s background part did not answer.', btn('Refresh', () => load(true)))); return; }
    const act = asArr(d.activity).filter(a => a && a.date).sort((a, b) => (a.date < b.date ? -1 : 1));
    S.cards = { conn: connectionCard(d.connection) };
    S.body.appendChild(S.cards.conn);
    const g1 = h('div', 'grid'); g1.appendChild(trafficCard(d.traffic)); g1.appendChild(usageCard(d.dataUsed || {})); S.body.appendChild(g1);
    S.body.appendChild(heatCard(act));
    S.cards.apps = appsCard(d.topApps);
    const g2 = h('div', 'grid'); g2.appendChild(stackCard(act)); g2.appendChild(S.cards.apps); S.body.appendChild(g2);
    S.key = stableKey(d);
  }
  /* What decides a full repaint: daily totals and activity. Ping, apps and traffic are updated in place. */
  function stableKey(d) { return JSON.stringify([d && d.dataUsed, d && d.activity]); }
  /* Live tail for the traffic chart: newest reading every 2 s, window slides, chart updates in place. */
  function liveTick() {
    if (!S || document.hidden || !S.trafficChart || !S.traffic || S.liveBusy) return;
    S.liveBusy = true;
    const my = S;
    Promise.resolve().then(() => my.ctx.api.get('/api/sensors')).then(r => {
      if (S !== my || !r || r.available === false || !r.network) return;
      const now = Date.now(), n = r.network, cut = now - 864e5;
      if (ok(n.downBps)) S.traffic.down.push([now, n.downBps * 8 / 1000]);
      if (ok(n.upBps)) S.traffic.up.push([now, n.upBps * 8 / 1000]);
      ['down', 'up'].forEach(k => { const a = S.traffic[k]; let i = 0; while (i < a.length && a[i][0] < cut) i++; if (i) a.splice(0, i); });
      S.trafficChart.update(trafficOpts()); S.trafficChart.touch && S.trafficChart.touch();
    }).catch(() => { }).then(() => { if (S === my) S.liveBusy = false; });
  }
  function load(manual) {
    const my = S;
    if (manual) my.stamp.textContent = 'Refreshing...';
    return Promise.resolve().then(() => my.ctx.api.get('/api/netstats')).then(d => {
      if (S !== my) return; my.data = d;
      if (!manual && S.cards && d && d.ok !== false && stableKey(d) === S.key) {
        // quiet refresh: swap the small cards, keep charts (and their live tails) in place
        const c2 = connectionCard(d.connection); S.cards.conn.replaceWith(c2); S.cards.conn = c2;
        const a2 = appsCard(d.topApps); S.cards.apps.replaceWith(a2); S.cards.apps = a2;
      } else paint(d);
      my.stamp.textContent = 'Updated ' + new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    }).catch(() => { if (S !== my) return; if (!my.data) paint(null); my.stamp.textContent = 'Offline'; });
  }

  HGViews.netstats = {
    title: 'Network & activity',
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
    render(container, ctx) {
      if (S) this.destroy();
      ensureCss();
      S = { ctx, container, charts: [], data: null };
      const root = h('div', 'root'), head = h('div', 'head');
      head.appendChild(h('h2', null, 'Network & activity'));
      S.stamp = h('span', 'sub', 'Loading...'); S.stamp.style.margin = '0'; head.appendChild(S.stamp);
      root.appendChild(head);
      S.body = h('div'); S.body.style.cssText = 'display:grid;gap:16px'; root.appendChild(S.body);
      container.textContent = ''; container.appendChild(root); S.root = root;
      load();
      S.timer = setInterval(() => { if (!document.hidden) load(); }, 60000);
      S.liveTimer = setInterval(liveTick, 2000);
    },
    destroy() {
      if (!S) return;
      clearInterval(S.timer); clearInterval(S.liveTimer); clearCharts();
      if (S.root && S.root.parentNode) S.root.parentNode.removeChild(S.root);
      S = null;
    }
  };
})();
