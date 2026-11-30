/* PC Manager - CODING STATS view. Offline. Reads only ctx.api GET /api/codestats (local helper runs git). */
(function () {
  'use strict';
  window.HGViews = window.HGViews || {};
  const SRC = (document.currentScript && document.currentScript.src) || '';
  const NS = 'http://www.w3.org/2000/svg';
  const EMPTY_MSG = 'Make your first commit in Playground and your stats start here';
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function ensureCss() {
    if (document.getElementById('hg-cs-css') || SRC.split('?')[0].slice(-13) !== '/codestats.js') return;  /* bundled build: CSS is already in the page */
    const l = document.createElement('link');
    l.id = 'hg-cs-css'; l.rel = 'stylesheet'; l.href = SRC.replace(/codestats\.js(\?.*)?$/, 'codestats.css');
    document.head.appendChild(l);
  }

  /* ---------- helpers ---------- */
  const ok = v => v != null && v !== '' && isFinite(v);
  /* Accepts an array, a single object, or PowerShell's {value:[...],Count:n}; always returns an array. */
  function asArr(x) {
    if (Array.isArray(x)) return x;
    if (x == null || x === '') return [];
    if (typeof x === 'object' && Array.isArray(x.value)) return x.value;
    return [x];
  }
  /* Makes every list field an array, so one odd shape from the helper never blanks the page. */
  function normalize(d) {
    ['days', 'weeks', 'languages', 'repos', 'roots', 'skipped'].forEach(k => { d[k] = asArr(d[k]).filter(x => x != null); });
    const hrs = asArr(d.hours).map(v => (ok(v) ? +v : 0));
    d.hours = hrs.length === 24 ? hrs : hrs.concat(new Array(24).fill(0)).slice(0, 24);
    d.streak = d.streak && typeof d.streak === 'object' ? d.streak : { current: 0, longest: 0 };
    if (Array.isArray(d.mostActiveRepo)) d.mostActiveRepo = d.mostActiveRepo[0] || null;
    if (!ok(d.totalCommits)) d.totalCommits = d.days.reduce((a, x) => a + (+x.count || 0), 0);
    return d;
  }
  function chartSum(text) { return h('p', 'sum', text); }
  function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls.split(' ').map(c => 'hg-cs-' + c).join(' ');
    if (text != null) e.textContent = text;
    return e;
  }
  function s(tag, attrs, cls) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (cls) e.setAttribute('class', cls.split(' ').map(c => 'hg-cs-' + c).join(' '));
    return e;
  }
  const n0 = v => (ok(v) ? (+v).toLocaleString() : '0');
  const plural = (n, w) => n0(n) + ' ' + w + (n === 1 ? '' : 's');
  function pday(k) { const p = String(k).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  const dlong = d => d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const dshort = d => MONTHS[d.getMonth()] + ' ' + d.getDate();
  function hourLabel(hr) { if (!ok(hr)) return 'n/a'; const a = hr % 12 === 0 ? 12 : hr % 12; return a + (hr < 12 ? ' am' : ' pm'); }
  function niceMax(v) { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))); const r = v / p; return (r <= 1 ? 1 : r <= 2 ? 2 : r <= 5 ? 5 : 10) * p; }
  const short = v => (v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + 'k' : String(Math.round(v)));

  /* Accepts both an api object with get() and a plain function. */
  function apiGet(ctx, path) {
    const a = ctx && ctx.api;
    if (a && typeof a.get === 'function') return a.get(path);
    if (typeof a === 'function') return a(path);
    return Promise.reject(new Error('no api'));
  }

  function download(blob, name) {
    const u = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 4000);
  }

  /* ---------- state ---------- */
  let S = null;

  function tipShow(text, x, y) {
    if (!S || !S.tip) return;
    const t = S.tip; t.textContent = text; t.classList.add('hg-cs-show');
    const r = t.getBoundingClientRect();
    let L = x + 12, T = y + 14;
    if (L + r.width > window.innerWidth - 8) L = x - r.width - 12;
    if (T + r.height > window.innerHeight - 8) T = y - r.height - 10;
    t.style.left = Math.max(4, L) + 'px'; t.style.top = Math.max(4, T) + 'px';
  }
  function tipHide() { if (S && S.tip) S.tip.classList.remove('hg-cs-show'); }
  /* Hover and keyboard tooltips via data-tip on any element inside root. */
  function wireTips(root) {
    const find = e => e.target && e.target.closest && e.target.closest('[data-tip]');
    root.addEventListener('mousemove', e => { const el = find(e); if (el) tipShow(el.getAttribute('data-tip'), e.clientX, e.clientY); else tipHide(); });
    root.addEventListener('mouseleave', tipHide);
    root.addEventListener('focusin', e => { const el = find(e); if (!el) return; const r = el.getBoundingClientRect(); tipShow(el.getAttribute('data-tip'), r.left, r.bottom); });
    root.addEventListener('focusout', tipHide);
  }
  function info(text) {
    const i = h('span', 'i', 'ⓘ');
    i.setAttribute('data-tip', text); i.setAttribute('aria-label', text); i.setAttribute('role', 'img'); i.tabIndex = 0;
    return i;
  }
  function card(title, tipText, subText) {
    const c = h('section', 'card'), hd = h('div', 'ch'), t = h('h3', null, title);
    t.appendChild(info(tipText)); hd.appendChild(t);
    if (subText) hd.appendChild(h('span', 'csub', subText));
    c.appendChild(hd); return c;
  }

  /* Soft graph-paper plot background: fine lines every 8px, major lines every 40px. */
  let gid = 0;
  function gridBg(svg, x, y, w, hh) {
    const id = 'hg-cs-grid' + (++gid);
    const defs = s('defs'), p = s('pattern', { id, width: 40, height: 40, patternUnits: 'userSpaceOnUse', x, y });
    let minor = '';
    for (let i = 8; i < 40; i += 8) minor += 'M' + i + ' 0V40M0 ' + i + 'H40';
    p.append(s('path', { d: minor, fill: 'none' }, 'gmin'), s('path', { d: 'M0 0V40M0 0H40', fill: 'none' }, 'gmaj'));
    defs.appendChild(p); svg.appendChild(defs);
    svg.appendChild(s('rect', { x, y, width: Math.max(0, w), height: Math.max(0, hh), fill: 'url(#' + id + ')' }, 'gbg'));
  }

  /* ---------- pieces ---------- */
  function tiles(d) {
    const wrap = h('div', 'tiles');
    const most = d.mostActiveRepo;
    const items = [
      ['Total commits', n0(d.totalCommits), 'in the last 365 days', 'Every commit you made in the last year across all repos in Playground and Personal, counted once even if it sits on several branches.'],
      ['Current streak', plural(d.streak && d.streak.current || 0, 'day'), (d.streak && d.streak.current) ? 'keep it going' : 'commit today to start one', 'Days in a row with at least one commit, counting back from today. If today has none yet, it counts from yesterday so the streak does not break before bedtime.'],
      ['Longest streak', plural(d.streak && d.streak.longest || 0, 'day'), 'best run this year', 'The longest run of back to back days with at least one commit in the last 365 days.'],
      ['Most active repo', most ? most.name : 'n/a', most ? plural(most.commits, 'commit') : 'no commits yet', 'The repo with the most commits in the last year.'],
      ['Busiest hour', hourLabel(d.busiestHour), ok(d.busiestHour) ? plural(d.hours[d.busiestHour], 'commit') + ' at this hour' : 'no commits yet', 'The hour of the day (your local time) when you made the most commits.'],
      ['Lines changed', '+' + short(d.linesAdded || 0), '-' + short(d.linesRemoved || 0) + ' removed', 'Lines added and removed across all commits in the last year, from git numstat. Binary files are not counted.']
    ];
    for (const [label, val, note, tip] of items) {
      const c = h('div', 'card tile');
      const l = h('div', 'label', label); l.appendChild(info(tip));
      const um = String(val).match(/^([\d.,]+) (days?)$/);
      const v = h('div', 'val' + (String(val).length > 11 ? ' sm' : '') + (label === 'Most active repo' ? ' wrap' : ''), um ? um[1] : val); v.title = val;
      if (um) v.appendChild(h('span', 'unit', um[2]));
      c.append(l, v, h('div', 'note', note)); wrap.appendChild(c);
    }
    return wrap;
  }

  function levelOf(c, max) {
    if (!c) return 0;
    if (max <= 4) return Math.min(4, c);
    const r = c / max; return r > 0.75 ? 4 : r > 0.5 ? 3 : r > 0.25 ? 2 : 1;
  }

  function heatmap(d) {
    const c = card('Contributions', 'One square per day for the last year. Columns are weeks (Sunday at the top), darker means more commits that day. Hover a square for the exact count.', plural(d.totalCommits || 0, 'commit') + ' in the last year');
    const days = d.days || [];
    const max = days.reduce((m, x) => Math.max(m, x.count || 0), 0);
    const first = days.length ? pday(days[0].date) : new Date();
    const pad = first.getDay();
    const wrap = h('div', 'heatwrap'), heat = h('div', 'heat');
    const months = h('div', 'months'); heat.appendChild(h('span'));
    const grid = h('div', 'grid'); grid.setAttribute('role', 'grid'); grid.setAttribute('aria-label', 'Commit heatmap');
    const wd = h('div', 'wd');
    ['', 'Mon', '', 'Wed', '', 'Fri', ''].forEach(x => wd.appendChild(h('span', null, x)));
    for (let i = 0; i < pad; i++) grid.appendChild(h('div', 'cell pad'));
    let lastM = -1;
    days.forEach((x, i) => {
      const dt = pday(x.date), col = Math.floor((i + pad) / 7);
      const lv = levelOf(x.count || 0, max);
      const cell = h('div', 'cell' + (lv ? ' l' + lv : ''));
      const txt = (x.count ? plural(x.count, 'commit') : 'No commits') + ' on ' + dlong(dt);
      cell.setAttribute('data-tip', txt); cell.setAttribute('aria-label', txt);
      grid.appendChild(cell);
      if (dt.getMonth() !== lastM && dt.getDate() <= 7 && col < 52) {
        const m = h('span', null, MONTHS[dt.getMonth()]); m.style.gridColumn = (col + 1) + ' / span 3'; months.appendChild(m);
      }
      if (dt.getDate() <= 7) lastM = dt.getMonth();
    });
    heat.appendChild(months); heat.append(wd, grid); wrap.appendChild(heat); c.appendChild(wrap);
    const active = days.filter(x => x.count > 0), best = days.reduce((m, x) => ((x.count || 0) > (m ? m.count || 0 : 0) ? x : m), null);
    c.insertBefore(chartSum(active.length ? 'You committed on ' + plural(active.length, 'day') + ' this year' + (best ? '. Busiest day: ' + dlong(pday(best.date)) + ' with ' + plural(best.count, 'commit') + '.' : '.') : 'No commits in the last year yet.'), wrap);
    const lg = h('div', 'legend'); lg.appendChild(h('span', null, 'Less'));
    for (let l = 0; l <= 4; l++) lg.appendChild(h('span', 'cell' + (l ? ' l' + l : '')));
    lg.appendChild(h('span', null, 'More')); c.appendChild(lg);
    requestAnimationFrame(() => { wrap.scrollLeft = wrap.scrollWidth; });
    return c;
  }

  function donut(d) {
    const c = card('Languages', 'Share of tracked files (git ls-files) by file extension across all your repos. Docs covers md and txt, Config covers json, yaml, toml and xml.', 'by tracked files');
    // "Other" (unknown extensions) and anything past the top 6 are shown as one "Other" slice
    const langs = d.languages.filter(x => x && x.files > 0);
    const named = langs.filter(x => !/^other$/i.test(x.name));
    const top = named.slice(0, 6), rest = named.slice(6).reduce((a, x) => a + x.files, 0) + langs.filter(x => /^other$/i.test(x.name)).reduce((a, x) => a + x.files, 0);
    if (rest) top.push({ name: 'Other', files: rest });
    const total = top.reduce((a, x) => a + x.files, 0);
    const box = h('div', 'donut');
    const svg = s('svg', { viewBox: '0 0 152 152', role: 'img', 'aria-label': 'Languages donut' });
    const R = 64, C = 2 * Math.PI * R, SW = 12, GAP = top.length > 1 ? 3 : 0;
    svg.appendChild(s('circle', { cx: 76, cy: 76, r: R, fill: 'none', stroke: 'var(--hg-cs-track)', 'stroke-width': SW }));
    let off = 0;
    const ul = h('ul', 'langs');
    top.forEach((x, i) => {
      const col = 'var(--hg-cs-c' + (i + 1) + ')', frac = total ? x.files / total : 0;
      const pct = Math.round(frac * 1000) / 10;
      /* Rounded ends add SW/2 on each side, so each arc is shortened by SW plus the gap and shifted in. */
      const multi = top.length > 1, len = multi ? Math.max(0.01, frac * C - SW - GAP) : C;
      const arc = s('circle', { cx: 76, cy: 76, r: R, fill: 'none', stroke: col, 'stroke-width': SW, 'stroke-linecap': multi ? 'round' : 'butt',
        'stroke-dasharray': len + ' ' + C, 'stroke-dashoffset': -(off * C + (multi ? SW / 2 + GAP / 2 : 0)), transform: 'rotate(-90 76 76)' }, 'arc');
      arc.setAttribute('data-tip', x.name + ': ' + plural(x.files, 'file') + ' (' + pct + '%)');
      svg.appendChild(arc); off += frac;
      const li = h('li'); li.setAttribute('data-tip', x.name + ': ' + plural(x.files, 'file'));
      const sw = h('span', 'sw'); sw.style.background = col;
      const bar = h('span', 'lbar'), fill = h('i');
      fill.style.width = (top[0] && top[0].files ? x.files / Math.max(...top.map(t => t.files)) * 100 : 0).toFixed(1) + '%'; fill.style.background = col; bar.appendChild(fill);
      li.append(sw, h('b', null, x.name), bar, h('em', null, pct + '%')); ul.appendChild(li);
    });
    const t1 = s('text', { x: 76, y: 80, 'text-anchor': 'middle', 'font-size': 28, 'font-weight': 600 }, 'dbig'); t1.textContent = n0(total);
    const t2 = s('text', { x: 76, y: 98, 'text-anchor': 'middle', 'font-size': 12 }, 'dsub'); t2.textContent = 'tracked files';
    svg.append(t1, t2);
    if (!total) ul.appendChild(h('li', null, 'No tracked files yet'));
    if (total && top.length) c.appendChild(chartSum((top[0].name === 'Other' ? 'Most of your files are other file types' : 'Your most common file type is ' + top[0].name) + ' (' + Math.round(top[0].files / total * 100) + '% of ' + plural(total, 'tracked file') + ').'));
    box.append(svg, ul); c.appendChild(box);
    return c;
  }

  function weekly(d, cw) {
    const c = card('Lines changed per week', 'Lines added (up, blue) and removed (down, rust) per week, Sunday to Saturday, from git log numstat. Hover a bar for the numbers.', '+' + short(d.linesAdded || 0) + ' added, -' + short(d.linesRemoved || 0) + ' removed');
    const wk = d.weeks;
    const bw0 = wk.reduce((m, x) => ((x.added || 0) + (x.removed || 0) > (m ? (m.added || 0) + (m.removed || 0) : 0) ? x : m), null);
    c.appendChild(chartSum(bw0 ? 'Your biggest week was ' + dshort(pday(bw0.week)) + ': ' + n0(bw0.added) + ' lines added and ' + n0(bw0.removed) + ' removed.' : 'No lines changed in the last year yet.'));
    const W = Math.max(280, Math.round(cw)), H = 200, L = 48, T = 10, B = 22, mid = T + (H - T - B) / 2;
    const maxA = niceMax(Math.max(1, ...wk.map(x => Math.max(x.added || 0, x.removed || 0))));
    const half = (H - T - B) / 2;
    const svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Weekly lines changed' }, 'svg');
    gridBg(svg, L, T, W - L, H - T - B);
    [[mid - half, '+' + short(maxA)], [mid, '0'], [mid + half, '-' + short(maxA)]].forEach(([y, lab]) => {
      svg.appendChild(s('line', { x1: L, x2: W, y1: y, y2: y }, lab === '0' ? 'gl zero' : 'gl'));
      const t = s('text', { x: L - 5, y: y + 3, 'text-anchor': 'end' }, 'ax'); t.textContent = lab; svg.appendChild(t);
    });
    const bw = (W - L) / Math.max(1, wk.length);
    let lastM = -1, lastX = -99;
    wk.forEach((x, i) => {
      const dt = pday(x.week), inset = Math.min(2, bw * 0.18), X = L + i * bw + inset, w = Math.max(1, bw - 2 * inset);
      const tip = 'Week of ' + dshort(dt) + ': +' + n0(x.added) + ' / -' + n0(x.removed);
      const ha = (x.added || 0) / maxA * half, hd = (x.removed || 0) / maxA * half;
      const a = s('rect', { x: X, y: mid - ha, width: w, height: Math.max(ha, 0), rx: Math.min(2, w / 2) }, 'add'); a.setAttribute('data-tip', tip);
      const r = s('rect', { x: X, y: mid, width: w, height: Math.max(hd, 0), rx: Math.min(2, w / 2) }, 'del'); r.setAttribute('data-tip', tip);
      const hit = s('rect', { x: X - 1, y: T, width: bw, height: H - T - B, fill: 'transparent' }); hit.setAttribute('data-tip', tip);
      svg.append(hit, a, r);
      if (dt.getMonth() !== lastM && dt.getDate() <= 7 && i < wk.length - 2 && X - lastX > 28) {
        lastM = dt.getMonth(); lastX = X;
        const t = s('text', { x: X, y: H - 4 }, 'ax'); t.textContent = MONTHS[lastM]; svg.appendChild(t);
      }
    });
    c.appendChild(svg);
    const k = h('div', 'keys');
    const ka = h('span'); const sa = h('span', 'sw'); sa.style.background = 'var(--hg-cs-add)'; ka.append(sa, 'Added');
    const kd = h('span'); const sd = h('span', 'sw'); sd.style.background = 'var(--hg-cs-del)'; kd.append(sd, 'Removed');
    k.append(ka, kd); c.appendChild(k);
    return c;
  }

  function hoursChart(d, cw) {
    const c = card('Busiest hour', 'Commits by hour of the day in your local time, all year combined. The brightest bar is your peak hour.', ok(d.busiestHour) ? 'peak at ' + hourLabel(d.busiestHour) : '');
    const hrs = d.hours;
    const tot = hrs.reduce((a, v) => a + v, 0), night = hrs.slice(0, 6).reduce((a, v) => a + v, 0) + hrs[22] + hrs[23];
    c.appendChild(chartSum(!tot ? 'No commits yet.' : 'You commit most around ' + hourLabel(d.busiestHour) + '.' + (night / tot > 0.5 ? ' Most of your commits happen late at night.' : '')));
    const W0 = Math.max(240, Math.round(cw)), H = 170, B = 20, T = 10, LA = 34;
    const top = Math.max(...hrs), stp = top <= 5 ? 1 : niceMax(top / 4), mx = Math.max(stp, Math.ceil(top / stp) * stp);
    const svg = s('svg', { viewBox: '0 0 ' + W0 + ' ' + H, role: 'img', 'aria-label': 'Commits by hour' }, 'svg');
    const W = W0 - LA, g0 = s('g', { transform: 'translate(' + LA + ' 0)' });
    gridBg(g0, 0, T, W, H - B - T);
    // y axis: commit counts at round steps
    for (let v = 0; v <= mx + 1e-9; v += stp) {
      const y = H - B - (v / mx) * (H - B - T);
      if (v > 0) g0.appendChild(s('line', { x1: 0, x2: W, y1: y, y2: y }, 'gl'));
      const tl = s('text', { x: -6, y: y + 4, 'text-anchor': 'end' }, 'ax'); tl.textContent = short(v); g0.appendChild(tl);
    }
    g0.appendChild(s('line', { x1: 0, x2: W, y1: H - B, y2: H - B }, 'gl zero'));
    svg.appendChild(g0);
    const bw = W / 24;
    hrs.forEach((v, i) => {
      const hh = (v / mx) * (H - B - T);
      const r = s('rect', { x: i * bw + bw * 0.16, y: H - B - hh, width: bw * 0.68, height: Math.max(hh, v ? 2 : 0), rx: Math.min(3, bw * 0.2) }, 'hb' + (v && v === top ? ' top' : ''));
      const tip = hourLabel(i) + ': ' + plural(v, 'commit');
      const hit = s('rect', { x: i * bw, y: T, width: bw, height: H - B - T, fill: 'transparent' });
      hit.setAttribute('data-tip', tip); r.setAttribute('data-tip', tip);
      g0.append(hit, r);
      if (v && v === top) { const vl = s('text', { x: i * bw + bw / 2, y: H - B - hh - 5, 'text-anchor': 'middle' }, 'ax vl'); vl.textContent = String(v); g0.appendChild(vl); }
      if (i % 6 === 0) { const t = s('text', { x: i * bw + 1, y: H - 4 }, 'ax'); t.textContent = hourLabel(i); g0.appendChild(t); }
    });
    c.appendChild(svg);
    return c;
  }

  /* ---------- exports ---------- */
  function toCSV(d) {
    const q = v => { v = v == null ? '' : String(v); return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    const rows = [];
    rows.push('section,key,value,extra');
    rows.push(['summary', 'total_commits', d.totalCommits, ''].map(q).join(','));
    rows.push(['summary', 'current_streak_days', d.streak.current, ''].map(q).join(','));
    rows.push(['summary', 'longest_streak_days', d.streak.longest, ''].map(q).join(','));
    rows.push(['summary', 'most_active_repo', d.mostActiveRepo ? d.mostActiveRepo.name : '', d.mostActiveRepo ? d.mostActiveRepo.commits : ''].map(q).join(','));
    rows.push(['summary', 'busiest_hour', ok(d.busiestHour) ? d.busiestHour : '', ''].map(q).join(','));
    rows.push(['summary', 'lines_added', d.linesAdded, ''].map(q).join(','));
    rows.push(['summary', 'lines_removed', d.linesRemoved, ''].map(q).join(','));
    (d.days || []).forEach(x => rows.push(['day', x.date, x.count, ''].map(q).join(',')));
    (d.weeks || []).forEach(x => rows.push(['week', x.week, x.added, x.removed].map(q).join(',')));
    (d.hours || []).forEach((v, i) => rows.push(['hour', i, v, ''].map(q).join(',')));
    (d.languages || []).forEach(x => rows.push(['language', x.name, x.files, ''].map(q).join(',')));
    (d.repos || []).forEach(x => rows.push(['repo', x.name, x.commits, ''].map(q).join(',')));
    return '﻿' + rows.join('\r\n') + '\r\n';
  }

  function resolveColors(root) {
    const probe = document.createElement('span'); probe.style.display = 'none'; root.appendChild(probe);
    const get = v => { probe.style.color = ''; probe.style.color = 'var(' + v + ')'; return getComputedStyle(probe).color; };
    const out = { card: get('--hg-cs-card'), text: get('--hg-cs-text'), muted: get('--hg-cs-muted'), line: get('--hg-cs-line'), accent: get('--hg-cs-accent'), empty: get('--hg-cs-empty'), add: get('--hg-cs-add'), del: get('--hg-cs-del') };
    probe.remove(); return out;
  }
  function rgb(str) {
    const m = String(str).match(/[\d.]+/g) || [0, 0, 0];
    if (/^color\(srgb/.test(str)) return m.slice(0, 3).map(v => Math.round(+v * 255));
    return m.slice(0, 3).map(Number);
  }
  const mix = (a, b, t) => 'rgb(' + a.map((v, i) => Math.round(v * t + b[i] * (1 - t))).join(',') + ')';

  /* Draws a self-contained summary picture: title, totals, heatmap, weekly bars. */
  function toPNG(d, root) {
    const col = resolveColors(root), acc = rgb(col.accent), emp = rgb(col.empty);
    const lvl = [col.empty, mix(acc, emp, .3), mix(acc, emp, .55), mix(acc, emp, .78), 'rgb(' + acc.join(',') + ')'];
    const sc = 2, W = 860, Hh = 430, cv = document.createElement('canvas');
    cv.width = W * sc; cv.height = Hh * sc;
    const g = cv.getContext('2d'); g.scale(sc, sc);
    const font = (sz, wt) => (wt || 400) + ' ' + sz + 'px "Segoe UI Variable","Segoe UI",system-ui,sans-serif';
    g.fillStyle = col.card; g.fillRect(0, 0, W, Hh);
    g.fillStyle = col.text; g.font = font(20, 600); g.fillText('Coding stats', 24, 36);
    g.fillStyle = col.muted; g.font = font(12); g.fillText('Last 365 days, generated ' + new Date().toLocaleString(), 24, 54);
    const stats = [['Commits', n0(d.totalCommits)], ['Current streak', plural(d.streak.current, 'day')], ['Longest streak', plural(d.streak.longest, 'day')],
      ['Top repo', d.mostActiveRepo ? d.mostActiveRepo.name : 'n/a'], ['Busiest hour', hourLabel(d.busiestHour)]];
    stats.forEach(([k, v], i) => {
      const x = 24 + i * 164;
      g.fillStyle = col.muted; g.font = font(11); g.fillText(k, x, 84);
      g.fillStyle = col.text; g.font = font(18, 600);
      let t = String(v); while (g.measureText(t).width > 150 && t.length > 3) t = t.slice(0, -2);
      g.fillText(t === String(v) ? t : t + '...', x, 106);
    });
    const days = d.days || [], max = days.reduce((m, x) => Math.max(m, x.count || 0), 0);
    const pad = days.length ? pday(days[0].date).getDay() : 0, cs = 13, gap = 2.5, X0 = 46, Y0 = 140;
    g.fillStyle = col.muted; g.font = font(10);
    ['Mon', 'Wed', 'Fri'].forEach((t, i) => g.fillText(t, 18, Y0 + (1 + i * 2) * (cs + gap) + 10));
    let lastM = -1;
    days.forEach((x, i) => {
      const k = i + pad, cx = X0 + Math.floor(k / 7) * (cs + gap), cy = Y0 + (k % 7) * (cs + gap), dt = pday(x.date);
      g.fillStyle = lvl[levelOf(x.count || 0, max)];
      g.beginPath(); g.roundRect ? g.roundRect(cx, cy, cs, cs, 2) : g.rect(cx, cy, cs, cs); g.fill();
      if (dt.getDate() <= 7 && dt.getMonth() !== lastM && Math.floor(k / 7) < 52) { lastM = dt.getMonth(); g.fillStyle = col.muted; g.font = font(10); g.fillText(MONTHS[lastM], cx, Y0 - 6); }
    });
    const wk = d.weeks || [], top = 290, half = 55, mid = top + half, maxA = niceMax(Math.max(1, ...wk.map(x => Math.max(x.added || 0, x.removed || 0))));
    g.fillStyle = col.text; g.font = font(13, 600); g.fillText('Lines changed per week', 24, top - 14);
    g.strokeStyle = col.line; g.beginPath(); g.moveTo(X0, mid + .5); g.lineTo(W - 24, mid + .5); g.stroke();
    const bw = (W - 24 - X0) / Math.max(1, wk.length);
    wk.forEach((x, i) => {
      const bx = X0 + i * bw + 1, w = Math.max(1, bw - 2);
      g.fillStyle = col.add; const ha = (x.added || 0) / maxA * half; g.fillRect(bx, mid - ha, w, ha);
      g.fillStyle = col.del; const hd = (x.removed || 0) / maxA * half; g.fillRect(bx, mid, w, hd);
    });
    g.fillStyle = col.muted; g.font = font(10);
    g.fillText('+' + short(maxA), 8, mid - half + 8); g.fillText('-' + short(maxA), 8, mid + half);
    g.fillText("PC Manager", W - 80, Hh - 12);
    return new Promise((res, rej) => cv.toBlob(b => (b ? res(b) : rej(new Error('png'))), 'image/png'));
  }

  /* ---------- render ---------- */
  function emptyState(d) {
    const c = h('section', 'card empty-state');
    c.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 3v6M12 15v6"/></svg>';
    c.appendChild(h('p', null, EMPTY_MSG));
    const sub = d && d.gitFound === false ? 'Git is not installed yet, so there is nothing to count.'
      : 'Looking in ' + ((d && d.roots) || ['Playground', 'Personal']).map(r => String(r).split(/[\\/]/).pop()).join(' and ') + '. ' + plural((d && d.repoCount) || 0, 'repo') + ' found so far.';
    c.appendChild(h('div', 'sub', sub));
    return c;
  }

  function draw(d) {
    if (!S) return;
    const body = S.body; body.textContent = '';
    S.data = d;
    const has = d && d.totalCommits > 0;
    S.btnCsv.disabled = !has; S.btnPng.disabled = !has;
    const when = d && d.generatedAt ? new Date(d.generatedAt) : null;
    S.sub.textContent = d ? plural(d.repoCount || 0, 'repo') + ' scanned' + (when && !isNaN(when) ? ', updated ' + when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '') : '';
    if (!has) { body.appendChild(emptyState(d)); return; }
    const bw = body.clientWidth || 900, half = bw >= 614 ? (bw - 14) / 2 : bw;
    S.lastW = bw;
    body.appendChild(tiles(d));
    body.appendChild(heatmap(d));
    const row = h('div', 'row'); row.append(donut(d), hoursChart(d, half - 42)); body.appendChild(row);
    body.appendChild(weekly(d, bw - 42));
    if (d.skipped && d.skipped.length) body.appendChild(h('div', 'sub', 'Skipped (git took too long): ' + d.skipped.join(', ')));
  }

  function load() {
    if (!S) return;
    const my = S;
    my.body.textContent = ''; my.body.appendChild(h('div', 'msg', 'Counting your commits...'));
    apiGet(my.ctx, '/api/codestats').then(d => {
      if (S !== my) return;
      if (!d || d.ok === false) throw new Error('bad');
      draw(normalize(d));
    }).catch(() => {
      if (S !== my) return;
      my.body.textContent = '';
      my.body.appendChild(h('div', 'msg', 'Could not read your coding stats right now. Try Refresh in a moment.'));
    });
  }

  window.HGViews.codestats = {
    title: 'Coding stats',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 7l-5 5 5 5"/><path d="M16 7l5 5-5 5"/><path d="M13.5 4l-3 16"/></svg>',
    render(container, ctx) {
      this.destroy();
      ensureCss();
      ctx = ctx || {};
      const toast = m => { try { (ctx.toast || (() => { }))(m); } catch (e) { } };
      const root = h('div', 'root');
      const head = h('div', 'head');
      const title = h('h2', null, 'Coding stats');
      const sub = h('span', 'sub');
      const btnR = h('button', 'btn', 'Refresh'), btnCsv = h('button', 'btn', 'Export CSV'), btnPng = h('button', 'btn', 'Save PNG');
      const IC = {
        r: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
        c: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
        p: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>'
      };
      [[btnR, IC.r], [btnCsv, IC.c], [btnPng, IC.p]].forEach(([b, ic]) => {
        b.type = 'button';
        b.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ic + '</svg>');
      });
      head.append(title, info('Built from git history in your Playground and Personal folders. Nothing leaves this PC. The numbers refresh every 5 minutes.'), sub, h('span', 'spacer'), btnR, btnCsv, btnPng);
      const body = h('div'); body.style.display = 'grid'; body.style.gap = '14px';
      const tip = h('div', 'tip'); tip.setAttribute('role', 'tooltip');
      root.append(head, body, tip);
      container.appendChild(root);
      S = { ctx, root, body, sub, tip, btnCsv, btnPng, data: null, container };
      wireTips(root);
      btnR.onclick = load;
      btnCsv.onclick = () => {
        if (!S || !S.data || !S.data.totalCommits) return toast('Nothing to export yet');
        try { download(new Blob([toCSV(S.data)], { type: 'text/csv;charset=utf-8' }), 'coding-stats.csv'); toast('CSV saved to Downloads'); } catch (e) { toast('Could not save the CSV'); }
      };
      btnPng.onclick = () => {
        if (!S || !S.data || !S.data.totalCommits) return toast('Nothing to save yet');
        toPNG(S.data, root).then(b => { download(b, 'coding-stats.png'); toast('Picture saved to Downloads'); }).catch(() => toast('Could not save the picture'));
      };
      window.addEventListener('scroll', tipHide, true);
      if (window.ResizeObserver) {
        let tm = 0;
        S.ro = new ResizeObserver(() => { clearTimeout(tm); tm = setTimeout(() => { if (S && S.data && S.data.totalCommits > 0 && Math.abs((S.body.clientWidth || 0) - (S.lastW || 0)) > 8) draw(S.data); }, 120); });
        S.ro.observe(body);
      }
      load();
    },
    destroy() {
      if (!S) return;
      window.removeEventListener('scroll', tipHide, true);
      if (S.ro) S.ro.disconnect();
      if (S.root && S.root.parentNode) S.root.parentNode.removeChild(S.root);
      S = null;
    }
  };
})();
