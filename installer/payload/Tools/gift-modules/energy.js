/* PC Manager - ENERGY view. Offline, no deps beyond HGCharts. Talks only to ctx.api (127.0.0.1 helper).
   GET /api/energy?range=7d|30d|90d&rest=<W>  (see energy-server-snippet.ps1)
   Every number is an estimate from sensor readings, never a wall-meter reading. */
(function () {
  'use strict';
  window.HGViews = window.HGViews || {};

  const CUR = [{ id: 'USD', sym: '$' }, { id: 'GBP', sym: '\u00A3' }, { id: 'EUR', sym: '\u20AC' }, { id: 'INR', sym: '\u20B9' }];
  const RANGES = [['7d', '7 days'], ['30d', '30 days'], ['90d', '90 days']];
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  let S = null;
  const SVG = (w, d) => '<svg viewBox="0 0 24 24" width="' + w + '" height="' + w + '" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  const IC_CSV = SVG(14, '<path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 19h14"/>');
  const IC_PNG = SVG(14, '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m20.5 16-5-5-8 8"/>');
  const IC_BOLT = SVG(20, '<path d="M13 3 5 13.5h6L10 21l8-10.5h-6L13 3z"/>');
  function emptyBox(text, sub, retry, small) {
    return '<div class="hg-energy-empty' + (small ? ' hg-energy-empty-sm' : '') + '"><span class="hg-energy-empty-ic">' + IC_BOLT + '</span><div class="hg-energy-empty-t">' + text + '</div>' +
      (sub ? '<small>' + sub + '</small>' : '') + (retry ? '<button type="button" class="hg-energy-btn" data-retry="1">Try again</button>' : '') + '</div>';
  }

  function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function num(v) { return typeof v === 'number' && isFinite(v); }
  /* Accepts an array, a single object, or PowerShell's {value:[...],Count:n}; always returns an array. */
  function asArr(x) {
    if (Array.isArray(x)) return x;
    if (x == null || x === '') return [];
    if (typeof x === 'object' && Array.isArray(x.value)) return x.value;
    return [x];
  }
  function sget(k, d) { try { const v = S.ctx.settings && S.ctx.settings.get && S.ctx.settings.get(k); return v == null || v === '' ? d : v; } catch (_) { return d; } }
  function sset(k, v) { try { S.ctx.settings && S.ctx.settings.set && S.ctx.settings.set(k, v); } catch (_) { } }
  function toast(m) { try { S.ctx.toast && S.ctx.toast(m); } catch (_) { } }
  function price() { const p = parseFloat(S.price); return num(p) && p >= 0 ? p : 0.15; }
  function sym() { return (CUR.find(c => c.id === S.cur) || CUR[0]).sym; }
  function fKwh(v) { if (!num(v)) return '-'; return v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(3); }
  function fMoney(kwh) { if (!num(kwh)) return '-'; const c = kwh * price(); return sym() + (c >= 100 ? c.toFixed(0) : c.toFixed(2)); }
  function fW(v) { return num(v) ? Math.round(v) + ' W' : '-'; }
  function fH(h) { if (!num(h)) return '-'; return h >= 10 ? h.toFixed(0) + ' h' : h >= 1 ? h.toFixed(1) + ' h' : Math.round(h * 60) + ' min'; }
  function fDate(iso, opt) { const d = new Date(iso.length === 10 ? iso + 'T12:00:00' : iso); return isNaN(d) ? iso : d.toLocaleDateString(undefined, opt || { month: 'short', day: 'numeric' }); }

  // ---------- the (i) explainer ----------
  function method() { return 'How this is worked out: CPU package power + GPU board power from the sensors every 10 s, plus a fixed ' + S.rest + ' W for the rest of the PC (motherboard, RAM, drives, fans, power-supply losses). Time with the PC off or asleep counts as zero. It is an estimate, not a wall-meter reading; a plug-in meter would usually show a bit more.'; }
  function info(text) { return '<button type="button" class="hg-energy-i" aria-label="About this number" data-tip="' + esc(text) + '">i</button>'; }
  function tipShow(btn) {
    const t = S.tip; t.textContent = btn.dataset.tip; t.hidden = false;
    const r = btn.getBoundingClientRect(), host = S.root.getBoundingClientRect(), w = Math.min(300, host.width - 16);
    t.style.width = w + 'px';
    let x = r.left - host.left + r.width / 2 - w / 2; x = Math.max(8, Math.min(x, host.width - w - 8));
    let y = r.bottom - host.top + 6; const th = t.offsetHeight;
    if (r.bottom + th + 10 > window.innerHeight && r.top - th - 10 > 0) y = r.top - host.top - th - 6;
    t.style.left = x + 'px'; t.style.top = y + 'px'; S.tipFor = btn;
  }
  function tipHide() { if (S && S.tip) { S.tip.hidden = true; S.tipFor = null; } }

  // ---------- layout ----------
  function shell() {
    const r = S.root;
    r.innerHTML = '';
    const head = el('div', 'hg-energy-head');
    head.innerHTML = '<div class="hg-energy-title"><h2>Energy</h2><span class="hg-energy-sub">Estimated from sensor power readings ' + '<span class="hg-energy-badge">estimate</span></span></div>';
    const ctl = el('div', 'hg-energy-controls');
    const seg = el('div', 'hg-energy-seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Time range');
    RANGES.forEach(([k, label]) => { const b = el('button', '', label); b.type = 'button'; b.dataset.range = k; b.setAttribute('aria-pressed', String(k === S.range)); seg.appendChild(b); });
    seg.addEventListener('click', e => { const b = e.target.closest('button[data-range]'); if (!b || b.dataset.range === S.range) return; S.range = b.dataset.range; sset('energy.range', S.range); seg.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b))); load(); });
    const cost = el('label', 'hg-energy-field', '<span>Price per kWh</span>');
    const cur = el('select', 'hg-energy-input hg-energy-cur'); cur.setAttribute('aria-label', 'Currency');
    CUR.forEach(c => { const o = el('option', '', c.sym + ' ' + c.id); o.value = c.id; if (c.id === S.cur) o.selected = true; cur.appendChild(o); });
    const pr = el('input', 'hg-energy-input hg-energy-price'); pr.type = 'number'; pr.min = '0'; pr.max = '100'; pr.step = '0.01'; pr.value = price(); pr.setAttribute('aria-label', 'Price per kWh');
    const wrap = el('span', 'hg-energy-pricewrap'); wrap.append(cur, pr); cost.appendChild(wrap);
    const rest = el('label', 'hg-energy-field', '<span>Rest of PC ' + '<span class="hg-energy-inl">' + info('Your CPU and GPU report their own power. Everything else (motherboard, RAM, drives, fans, RGB, power-supply losses) has no sensor, so it is a fixed guess. 60 W is a typical desktop. Changing it re-reads the history.') + '</span></span>');
    const rw = el('input', 'hg-energy-input hg-energy-rest'); rw.type = 'number'; rw.min = '0'; rw.max = '400'; rw.step = '5'; rw.value = S.rest; rw.setAttribute('aria-label', 'Rest of PC watts');
    const rwrap = el('span', 'hg-energy-pricewrap'); rwrap.append(rw, el('span', 'hg-energy-unit', 'W')); rest.appendChild(rwrap);
    cur.addEventListener('change', () => { S.cur = cur.value; sset('energy.currency', S.cur); paint(); });
    pr.addEventListener('change', () => { const v = parseFloat(pr.value); if (!num(v) || v < 0 || v > 100) { pr.value = price(); return toast('Price must be between 0 and 100'); } S.price = v; sset('energy.pricePerKwh', v); paint(); });
    rw.addEventListener('change', () => { const v = parseFloat(rw.value); if (!num(v) || v < 0 || v > 400) { rw.value = S.rest; return toast('Rest of PC must be 0 to 400 W'); } S.rest = Math.round(v); sset('energy.restW', S.rest); load(); });
    ctl.append(seg, cost, rest);
    head.appendChild(ctl);
    r.appendChild(head);
    S.body = el('div', 'hg-energy-body'); r.appendChild(S.body);
    S.tip = el('div', 'hg-energy-tip'); S.tip.hidden = true; S.tip.setAttribute('role', 'tooltip'); r.appendChild(S.tip);
  }

  function card(title, key, opts) {
    const c = el('section', 'hg-energy-card' + (opts && opts.wide ? ' hg-energy-wide' : ''));
    const h = el('div', 'hg-energy-cardhead');
    h.innerHTML = '<h3>' + esc(title) + (opts && opts.info ? ' ' + info(opts.info) : '') + '</h3>';
    if (key) {
      const ex = el('div', 'hg-energy-export');
      ex.innerHTML = '<button type="button" data-csv="' + key + '" title="Save this data as a spreadsheet file">' + IC_CSV + '<span>CSV</span></button>' + (opts && opts.png === false ? '' : '<button type="button" data-png="' + key + '" title="Save this chart as a picture">' + IC_PNG + '<span>PNG</span></button>');
      h.appendChild(ex);
    }
    c.appendChild(h); return c;
  }

  // ---------- data ----------
  function load(quiet) {
    const my = ++S.seq;
    if (!quiet) { tipHide(); S.body.innerHTML = '<div class="hg-energy-empty hg-energy-loading">Adding up the watts...</div>'; }
    S.ctx.api.get('/api/energy?range=' + S.range + '&rest=' + S.rest).then(d => {
      if (!S || my !== S.seq) return;
      if (!d || d.ok === false) throw new Error(d && d.message || 'no data');
      // quiet 60 s refresh: only repaint when the numbers actually changed (no flicker otherwise)
      const key = JSON.stringify([d.totals, d.days, d.line, d.split, d.heat, d.topSessions]);
      if (quiet && key === S.key) return;
      S.key = key; S.data = d; paint();
    }).catch(e => {
      if (!S || my !== S.seq || (quiet && S.data)) return;
      S.data = null; killCharts();
      S.body.innerHTML = emptyBox('Energy data is not ready yet. It builds up from the sensor history, so leave the PC on for a while and check back.', '', true);
    });
  }
  function killCharts() { (S.charts || []).forEach(c => { try { c && c.destroy && c.destroy(); } catch (_) { } }); S.charts = []; }

  // ---------- paint ----------
  function paint() {
    if (!S || !S.data) return;
    const d = S.data, T = d.totals || {}, H = window.HGCharts;
    killCharts(); tipHide();
    const b = S.body; b.innerHTML = '';
    const rangeLabel = (RANGES.find(r => r[0] === S.range) || RANGES[0])[1];
    const per = ' at ' + sym() + price() + ' per kWh. Change the price at the top.';

    // stat tiles
    const tiles = el('div', 'hg-energy-tiles');
    const tile = (label, kwh, tip, extra) => {
      const t = el('div', 'hg-energy-tile');
      t.innerHTML = '<div class="hg-energy-tlabel">' + esc(label) + ' ' + info(tip) + '</div><div class="hg-energy-tval">' + fKwh(kwh) + '<span>kWh</span></div>' +
        '<div class="hg-energy-tcost">' + fMoney(kwh) + ' ' + info('Cost = kWh x your price' + per + ' Same estimate caveat: ' + method()) + (extra || '') + '</div>';
      tiles.appendChild(t);
    };
    tile('Today', T.todayKwh, 'Energy since midnight today. ' + method());
    tile('This week', T.weekKwh, 'Energy since Monday (' + esc(T.weekFrom || '') + '). ' + method());
    tile('This month', T.monthKwh, 'Energy since the 1st (' + esc(T.monthFrom || '') + '). ' + method());
    const t4 = el('div', 'hg-energy-tile');
    t4.innerHTML = '<div class="hg-energy-tlabel">Average while on ' + info('Average estimated draw over the ' + rangeLabel + ', counting only time the PC was on (' + fH(T.rangeHours) + '). ' + method()) + '</div><div class="hg-energy-tval">' + (num(T.avgW) ? Math.round(T.avgW) : '-') + '<span>W</span></div>' +
      '<div class="hg-energy-tcost">Peak ' + fW(T.peakW) + ' ' + info('Highest single 10 s reading in the range' + (T.peakAt ? ', on ' + fDate(T.peakAt, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '') + '. CPU + GPU sensors + ' + S.rest + ' W rest of PC. Short spikes above this can happen between samples.') + '</div>';
    tiles.appendChild(t4);
    b.appendChild(tiles);

    const grid = el('div', 'hg-energy-grid'); b.appendChild(grid);

    // daily bar
    const days = asArr(d.days).filter(x => x && x.date);
    const cBar = card('Daily energy, ' + rangeLabel, 'daily', { info: 'Each bar is one day of estimated kWh. ' + method() });
    const tot = days.reduce((a, x) => a + (x.kwh || 0), 0);
    cBar.appendChild(el('div', 'hg-energy-note', 'Total ' + fKwh(tot) + ' kWh, about ' + fMoney(tot) + ' ' + info('Sum of the bars, times your price' + per)));
    const barBox = el('div', 'hg-energy-chart'); cBar.appendChild(barBox); grid.appendChild(cBar);
    if (H && H.bar) S.charts.push(H.bar(barBox, { items: days.map(x => ({ label: S.range === '7d' ? fDate(x.date, { weekday: 'short' }) : fDate(x.date), value: +(x.kwh || 0).toFixed(3) })), unit: 'kWh', itemNoun: 'day', height: 240,
      summary: items => { const on = items.filter(i => i.value > 0); if (!on.length) return 'No energy used in this range yet.'; const top = on.reduce((m, i) => (i.value > m.value ? i : m), on[0]); return on.length === 1 ? 'The PC used ' + fKwh(top.value) + ' kWh on ' + top.label + ', about ' + fMoney(top.value) + '.' : 'The busiest day was ' + top.label + ' with ' + fKwh(top.value) + ' kWh (about ' + fMoney(top.value) + ').'; } }));

    // split
    const sp = d.split || {}, parts = [['gaming', 'Gaming', 'hg-energy-c1', 'Time inside a gaming session (GPU busy above 60 % for 3 min or more).'],
      ['active', 'Desktop use', 'hg-energy-c2', 'PC on, not gaming, and doing something (CPU at 15 % or more, or GPU working).'],
      ['idle', 'Idle', 'hg-energy-c3', 'PC on but quiet: CPU under 15 % and GPU not busy.']];
    const spSum = parts.reduce((a, p) => a + ((sp[p[0]] || {}).kwh || 0), 0);
    const cSp = card('Gaming vs idle', 'split', { png: false, info: 'Where the energy went in the ' + rangeLabel + '. Each 10 s sample is put in one group. ' + method() });
    const stack = el('div', 'hg-energy-stack'); stack.setAttribute('role', 'img');
    stack.setAttribute('aria-label', parts.map(p => p[1] + ' ' + fKwh((sp[p[0]] || {}).kwh) + ' kWh').join(', '));
    const legend = el('div', 'hg-energy-legend');
    parts.forEach(([k, name, cls, why]) => {
      const v = sp[k] || {}, pct = spSum > 0 ? (v.kwh || 0) / spSum * 100 : 0;
      if (pct > 0) { const s = el('div', 'hg-energy-seg-' + k + ' ' + cls); s.style.width = pct + '%'; s.title = name + ' ' + pct.toFixed(0) + '%'; stack.appendChild(s); }
      const avg = v.hours > 0 ? v.kwh * 1000 / v.hours : null;
      const row = el('div', 'hg-energy-lrow');
      row.innerHTML = '<span class="hg-energy-dot ' + cls + '"></span><b>' + name + '</b><span class="hg-energy-pct">' + pct.toFixed(0) + '%</span>' +
        '<span>' + fKwh(v.kwh) + ' kWh</span><span>' + fMoney(v.kwh) + '</span><span>' + fH(v.hours) + '</span><span>' + (num(avg) ? 'avg ' + Math.round(avg) + ' W' : 'avg n/a') + '</span>' +
        info(why + ' ' + method());
      legend.appendChild(row);
    });
    if (!(spSum > 0)) stack.appendChild(el('div', 'hg-energy-stack-empty', 'No samples yet'));
    cSp.append(stack, legend);
    if (sp.gaming && sp.idle && sp.idle.hours > 0 && sp.gaming.hours > 0) {
      const g = sp.gaming.kwh * 1000 / sp.gaming.hours, i = sp.idle.kwh * 1000 / sp.idle.hours;
      if (i > 0) cSp.appendChild(el('div', 'hg-energy-note', 'An hour of gaming uses about ' + (g / i).toFixed(1) + 'x the energy of an idle hour. ' + info('Average gaming watts divided by average idle watts, both estimated. ' + method())));
    }
    grid.appendChild(cSp);

    // watts line
    const L = d.line || {}, ts = asArr(L.t);
    const mk = (name, arr) => { arr = asArr(arr); return { name, points: ts.map((t, i) => [typeof t === 'number' ? t : Date.parse(t), arr[i]]).filter(p => num(p[1]) && num(p[0])) }; };
    S.lineSeries = [mk('Whole PC', L.total), mk('Processor (CPU)', L.cpu), mk('Graphics card (GPU)', L.gpu)];
    const cLine = card('Watts over time', 'line', { wide: true, info: 'Average estimated draw per ' + Math.round((d.bucketSec || 600) / 60) + '-minute slot. Total = CPU + GPU + ' + S.rest + ' W rest of PC. Gaps are times the PC was off or asleep. Not a wall-meter reading.' });
    const lineBox = el('div', 'hg-energy-chart hg-energy-chart-tall'); cLine.appendChild(lineBox); grid.appendChild(cLine);
    if (H && H.line) S.charts.push(H.line(lineBox, { series: S.lineSeries, yUnit: 'W', yMin: 0, height: 260 }));

    // heatmap
    const hw = (d.heat && d.heat.w) || [], hn = (d.heat && d.heat.n) || [];
    let mx = 0, mn = Infinity, best = null;
    hw.forEach((row, r) => (row || []).forEach((v, c) => { if (num(v)) { if (v > mx) { mx = v; best = [r, c]; } if (v < mn) mn = v; } }));
    const cHeat = card('When the PC draws the most', 'heat', { wide: true, png: false, info: 'Average estimated watts for each hour of each weekday over the ' + rangeLabel + ', only while the PC was on. Darker = more power. Blank = PC was off at that time. ' + method() });
    if (best) cHeat.appendChild(el('div', 'hg-energy-note', 'Busiest slot: ' + DAYS[best[0]] + ' ' + String(best[1]).padStart(2, '0') + ':00, about ' + Math.round(mx) + ' W on average.'));
    const hm = el('div', 'hg-energy-heat'); hm.setAttribute('role', 'grid'); hm.setAttribute('aria-label', 'Average watts by weekday and hour');
    hm.appendChild(el('div', 'hg-energy-hcorner'));
    for (let c = 0; c < 24; c++) hm.appendChild(el('div', 'hg-energy-hcol', c % 3 === 0 ? String(c).padStart(2, '0') : ''));
    for (let r = 0; r < 7; r++) {
      hm.appendChild(el('div', 'hg-energy-hrow', DAYS[r]));
      for (let c = 0; c < 24; c++) {
        const v = hw[r] && hw[r][c], cell = el('div', 'hg-energy-hcell');
        if (num(v)) {
          const k = mx > mn ? (v - mn) / (mx - mn) : 1;
          cell.dataset.l = String(1 + Math.min(3, Math.floor(k * 4)));
          cell.classList.add('hg-energy-hon');
          const nS = hn[r] && hn[r][c];
          cell.title = DAYS[r] + ' ' + String(c).padStart(2, '0') + ':00 to ' + String((c + 1) % 24).padStart(2, '0') + ':00, avg ' + Math.round(v) + ' W' + (num(nS) ? ' (' + fH(nS * 10 / 3600) + ' of data)' : '');
        } else cell.title = DAYS[r] + ' ' + String(c).padStart(2, '0') + ':00, no data';
        cell.setAttribute('aria-label', cell.title);
        hm.appendChild(cell);
      }
    }
    cHeat.appendChild(hm);
    const scale = el('div', 'hg-energy-scale');
    const showW = num(mn) && mn !== Infinity && mx && Math.round(mn) !== Math.round(mx);
    scale.innerHTML = '<span>Less' + (showW ? ' (' + Math.round(mn) + ' W)' : '') + '</span>' + [0, 1, 2, 3, 4].map(l => '<i data-l="' + l + '"></i>').join('') + '<span>More' + (showW ? ' (' + Math.round(mx) + ' W)' : '') + '</span>';
    cHeat.appendChild(scale);
    grid.appendChild(cHeat);

    // top sessions
    const top = asArr(d.topSessions).filter(s => s && typeof s === 'object');
    const cTop = card('Hungriest gaming sessions', 'sessions', { wide: true, png: false, info: 'Gaming sessions in the ' + rangeLabel + ', ranked by estimated kWh (CPU + GPU + ' + S.rest + ' W, 10 s samples inside the session). ' + method() });
    if (!top.length) cTop.insertAdjacentHTML('beforeend', emptyBox('No gaming sessions in this range yet.', 'Try a longer range at the top.', false, true));
    else {
      const tb = el('table', 'hg-energy-table');
      tb.innerHTML = '<thead><tr><th>Session</th><th>When</th><th class="n">Length</th><th class="n">kWh</th><th class="n">Cost</th><th class="n">Avg</th></tr></thead>';
      const body = el('tbody');
      const big = Math.max.apply(null, top.map(s => s.kwh || 0)) || 1;
      top.forEach(s => {
        const tr = el('tr');
        tr.innerHTML = '<td><span class="hg-energy-bar" style="--hg-energy-w:' + Math.round((s.kwh || 0) / big * 100) + '%"></span>Gaming session</td><td>' + esc(fDate(s.start, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })) + '</td>' +
          '<td class="n">' + fH((s.durationMin || 0) / 60) + '</td><td class="n">' + fKwh(s.kwh) + '</td><td class="n">' + fMoney(s.kwh) + '</td><td class="n">' + fW(s.avgW) + '</td>';
        body.appendChild(tr);
      });
      tb.appendChild(body); cTop.appendChild(tb);
    }
    grid.appendChild(cTop);

    b.appendChild(el('p', 'hg-energy-foot', 'All figures are estimates from the CPU and GPU power sensors plus ' + S.rest + ' W for the rest of the PC. They are not a wall-meter reading. Updated ' + esc(d.generatedAt ? fDate(d.generatedAt, { hour: '2-digit', minute: '2-digit' }) : '') + ', refreshed every 10 minutes.'));
  }

  // ---------- exports ----------
  function dl(name, text) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }));
    a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function csvRows(rows) { return rows.map(r => r.map(v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(',')).join('\r\n') + '\r\n'; }
  function exportCsv(key) {
    const d = S.data; if (!d) return toast('Nothing to export yet');
    const tag = 'hg-energy-' + key + '-' + S.range + '.csv', p = price(), cur = S.cur;
    if (key === 'daily') dl(tag, csvRows([['date', 'kwh_estimate', 'cpu_kwh', 'gpu_kwh', 'rest_of_pc_kwh', 'hours_on', 'cost_' + cur]].concat((d.days || []).map(x => [x.date, x.kwh, x.cpuKwh, x.gpuKwh, x.restKwh, x.hours, (x.kwh * p).toFixed(4)]))));
    else if (key === 'line') { if (window.HGCharts && window.HGCharts.exportCSV) window.HGCharts.exportCSV(tag, S.lineSeries); else return toast('Nothing to export yet'); }
    else if (key === 'split') { const sp = d.split || {}; dl(tag, csvRows([['group', 'kwh_estimate', 'hours', 'cost_' + cur]].concat(['gaming', 'active', 'idle'].map(k => [k, (sp[k] || {}).kwh, (sp[k] || {}).hours, (((sp[k] || {}).kwh || 0) * p).toFixed(4)])))); }
    else if (key === 'heat') { const w = (d.heat && d.heat.w) || []; dl(tag, csvRows([['day'].concat(Array.from({ length: 24 }, (_, i) => 'h' + String(i).padStart(2, '0') + '_avg_w'))].concat(w.map((r, i) => [DAYS[i]].concat(r || []))))); }
    else if (key === 'sessions') dl(tag, csvRows([['session', 'start', 'duration_min', 'kwh_estimate', 'avg_w', 'cost_' + cur]].concat(asArr(d.topSessions).map(s => ['Gaming session', s.start, s.durationMin, s.kwh, s.avgW, ((s.kwh || 0) * p).toFixed(4)]))));
    toast('CSV saved to Downloads');
  }
  function exportPng(key, btn) {
    const box = btn.closest('.hg-energy-card').querySelector('.hg-energy-chart');
    if (!box || !box.querySelector('svg') || !window.HGCharts || !window.HGCharts.exportPNG) return toast('No chart to save yet');
    window.HGCharts.exportPNG(box, 'hg-energy-' + key + '-' + S.range + '.png').then(() => toast('Picture saved to Downloads')).catch(() => toast('Could not save the picture'));
  }

  // ---------- events ----------
  function onClick(e) {
    const i = e.target.closest('.hg-energy-i');
    if (i) { e.preventDefault(); if (S.tipFor === i) tipHide(); else tipShow(i); return; }
    if (e.target.closest('button[data-retry]')) return load();
    const c = e.target.closest('button[data-csv]'); if (c) return exportCsv(c.dataset.csv);
    const p = e.target.closest('button[data-png]'); if (p) return exportPng(p.dataset.png, p);
    tipHide();
  }
  function onOver(e) { const i = e.target.closest && e.target.closest('.hg-energy-i'); if (i) tipShow(i); }
  function onOut(e) { const i = e.target.closest && e.target.closest('.hg-energy-i'); if (i && S.tipFor === i && !i.contains(e.relatedTarget)) tipHide(); }
  function onKey(e) { if (e.key === 'Escape') tipHide(); }

  window.HGViews.energy = {
    title: 'Energy',
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/></svg>',
    render(container, ctx) {
      if (S) this.destroy();
      S = { ctx, root: el('div', 'hg-energy'), seq: 0, charts: [], data: null };
      S.range = ['7d', '30d', '90d'].includes(sget('energy.range', '7d')) ? sget('energy.range', '7d') : '7d';
      S.price = parseFloat(sget('energy.pricePerKwh', 0.15)); if (!num(S.price) || S.price < 0) S.price = 0.15;
      S.cur = sget('energy.currency', 'USD'); if (!CUR.some(c => c.id === S.cur)) S.cur = 'USD';
      S.rest = Math.round(parseFloat(sget('energy.restW', 60))); if (!num(S.rest) || S.rest < 0 || S.rest > 400) S.rest = 60;
      S.container = container; container.appendChild(S.root);
      S.root.addEventListener('click', onClick); S.root.addEventListener('mouseover', onOver); S.root.addEventListener('mouseout', onOut);
      S.root.addEventListener('focusin', onOver); S.root.addEventListener('focusout', onOut); document.addEventListener('keydown', onKey);
      shell(); load();
      S.timer = setInterval(() => { if (S && !document.hidden) load(true); }, 60000);
    },
    destroy() {
      if (!S) return;
      killCharts(); clearInterval(S.timer); document.removeEventListener('keydown', onKey);
      try { S.root.remove(); } catch (_) { }
      S = null;
    }
  };
})();
