/* PC Manager: Milestones dashboard widget.
   Fully offline. Reads only the local helper through ctx.api. Every endpoint is optional:
   a milestone whose data is missing is simply not shown. Class prefix: hg-ms- */
(function () {
  'use strict';
  const V = window.HGViews = window.HGViews || {};
  const DAY = 864e5;
  const BIRTHDAY = new Date(2026, 10, 29); // 29 Nov 2026, local time
  const SEEN_KEY = 'milestones.seen';

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => (v !== null && v !== undefined && v !== '' && isFinite(+v) ? +v : null);
  const val = v => (v && typeof v === 'object' && !Array.isArray(v) ? num(v.value) : num(v));
  const fmtN = n => (n >= 100 || Number.isInteger(n) ? Math.round(n).toLocaleString() : n.toFixed(1));
  const plural = (n, w) => fmtN(n) + ' ' + w + (Math.round(n * 10) === 10 ? '' : 's');
  // Hard rule: never show a game title. Only known launcher ids map to a name; anything else (old
  // process names, gameTitle, title) is ignored and shown as no name at all.
  const LAUNCHERS = { steam: 'Steam', epic: 'Epic Games', xbox: 'Xbox', ea: 'EA app', ubisoft: 'Ubisoft Connect', battlenet: 'Battle.net', gog: 'GOG Galaxy', riot: 'Riot Client' };
  const launcherOf = v => (typeof v === 'string' && Object.prototype.hasOwnProperty.call(LAUNCHERS, v.toLowerCase()) ? v.toLowerCase() : null);
  function fmtMin(m) {
    m = Math.round(m);
    if (m < 60) return m + ' min';
    const h = Math.floor(m / 60), r = m % 60;
    return h + ' h' + (r ? ' ' + r + ' min' : '');
  }
  function toDate(v) {
    if (v === null || v === undefined || v === '') return null;
    const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
    return isNaN(d) ? null : d;
  }
  const dayStart = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const daysBetween = (a, b) => Math.floor((dayStart(a) - dayStart(b)) / DAY);
  const fmtDate = d => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  function listOf(r, key) {
    if (Array.isArray(r)) return r;
    if (r && Array.isArray(r[key])) return r[key];
    if (r && Array.isArray(r.items)) return r.items;
    return [];
  }
  function tempText(ctx, c) {
    try { if (ctx && typeof ctx.temp === 'function') { const t = ctx.temp(c); if (t) return String(t); } } catch (e) { /* fall back */ }
    return Math.round(c) + ' °C / ' + Math.round(c * 9 / 5 + 32) + ' °F';
  }
  function safeGet(ctx, path) {
    try {
      if (!ctx || !ctx.api || typeof ctx.api.get !== 'function') return Promise.resolve(null);
      return Promise.resolve(ctx.api.get(path)).then(r => (r && r.ok === false && r.status === 404 ? null : r), () => null);
    } catch (e) { return Promise.resolve(null); }
  }
  function settingsGet(ctx, k) {
    try { return Promise.resolve(ctx.settings && ctx.settings.get ? ctx.settings.get(k) : null).catch(() => null); }
    catch (e) { return Promise.resolve(null); }
  }
  function settingsSet(ctx, k, v) {
    try { if (ctx.settings && ctx.settings.set) Promise.resolve(ctx.settings.set(k, v)).catch(() => {}); } catch (e) { /* ignore */ }
  }

  /* A tiered milestone: earned once value >= first tier; the bar shows progress to the next tier. */
  function tiered(id, name, value, tiers, unitFmt, explain) {
    let reached = -1;
    tiers.forEach((t, i) => { if (value >= t) reached = i; });
    const next = tiers[reached + 1];
    const prev = reached >= 0 ? tiers[reached] : 0;
    const pct = next == null ? 100 : Math.max(0, Math.min(100, (value - prev) / (next - prev) * 100));
    return {
      id, name, earned: reached >= 0, pct,
      level: reached >= 0 ? unitFmt(tiers[reached]) : null,
      tierKeys: tiers.slice(0, reached + 1).map(t => id + ':' + t),
      tierLabel: reached >= 0 ? name + ' ' + unitFmt(tiers[reached]) : '',
      stat: unitFmt(value),
      next: next == null ? 'All tiers done' : 'Next: ' + unitFmt(next),
      dots: tiers.map((t, i) => i <= reached),
      text: explain(value, next)
    };
  }

  function build(ctx, d, now) {
    const out = [];
    const rec = d.records || {};
    const sessions = listOf(d.sessions, 'sessions').filter(s => s && typeof s === 'object');
    const sessMin = s => num(s.durationMin) != null ? +s.durationMin
      : (toDate(s.start) && toDate(s.end) ? (toDate(s.end) - toDate(s.start)) / 6e4 : null);

    // 1. PC birthday
    const age = daysBetween(now, BIRTHDAY);
    if (age < 0) {
      out.push({ id: 'birthday', name: 'PC birthday', earned: false, pct: 0, stat: 'Soon', next: fmtDate(BIRTHDAY), dots: [false],
        tierKeys: [], text: 'Starts counting on ' + fmtDate(BIRTHDAY) + '.' });
    } else {
      const m = tiered('birthday', 'PC birthday', age, [1, 7, 30, 100, 365, 730], n => plural(n, 'day'),
        (v, nx) => (v === 0 ? 'Born today.' : 'Built ' + fmtDate(BIRTHDAY) + '. ') +
          (nx != null ? (nx - v) + ' to the next badge.' : 'Two whole years.'));
      if (age === 0) { m.stat = 'Day 0'; }
      out.push(m);
    }

    // 2. Hours gamed
    let gameH = val(rec.totalGamingHours);
    if (gameH == null && sessions.length) gameH = sessions.reduce((a, s) => a + (sessMin(s) || 0), 0) / 60;
    if (gameH != null) {
      out.push(tiered('hours', 'Hours gamed', gameH, [1, 10, 50, 100, 500], n => fmtN(n) + ' h',
        (v, nx) => nx != null ? fmtN(Math.max(0, nx - v)) + ' h until the ' + nx + ' h badge.' : '500 hours. Absolute unit.'));
    }

    // 3. Longest session
    let longest = val(rec.longestSession), longestVia = rec.longestSession && launcherOf(rec.longestSession.game);
    if (longest == null && sessions.length) {
      sessions.forEach(s => { const mm = sessMin(s); if (mm != null && (longest == null || mm > longest)) { longest = mm; longestVia = launcherOf(s.game); } });
    }
    if (longest != null) {
      const m = tiered('longest', 'Longest session', longest, [60, 120, 180, 240, 360], fmtMin,
        () => longestVia ? 'One sitting, played via ' + LAUNCHERS[longestVia] + '.' : 'One sitting, no breaks.');
      out.push(m);
    }

    // 4. Hottest GPU (a record, not a goal: earned once anything is logged; bar is a 0 to 100 C heat scale)
    let gpuMax = val(rec.maxGpuTemp), gpuDate = rec.maxGpuTemp && toDate(rec.maxGpuTemp.date);
    if (gpuMax == null && sessions.length) {
      sessions.forEach(s => { const t = num(s.gpuTempMax); if (t != null && (gpuMax == null || t > gpuMax)) { gpuMax = t; gpuDate = toDate(s.start); } });
    }
    if (gpuMax != null && gpuMax > 0) {
      const lvl = gpuMax >= 85 ? 'bad' : gpuMax >= 78 ? 'warn' : 'ok';
      out.push({ id: 'gpuhot', name: 'Hottest GPU', earned: true, pct: Math.min(100, gpuMax), tone: lvl,
        tierKeys: ['gpuhot:logged'], tierLabel: 'Hottest GPU logged',
        stat: tempText(ctx, gpuMax), next: lvl === 'ok' ? 'Cool and calm' : lvl === 'warn' ? 'Warm but fine' : 'Running hot',
        dots: [true], text: 'Peak GPU core temp' + (gpuDate ? ', ' + fmtDate(gpuDate) : '') + '.' });
    }

    // 5. Benchmarks run
    const b = d.bench;
    if (b && typeof b === 'object') {
      const r = b.results;
      let runs = Array.isArray(r) ? r : listOf(r, 'results');
      let count = num(b.count) != null ? +b.count : runs.length;
      if (b.available !== false || count > 0) {
        out.push(tiered('bench', 'Benchmarks run', count, [1, 5, 10, 25, 50], n => fmtN(n),
          (v, nx) => (v === 0 ? 'Run one to unlock.' : '') +
            (nx != null ? (nx - v) + ' more for the next badge.' : 'Fifty runs. Data nerd.')));
      }
    }

    // 6. Crash-free streak
    let lastCrash = null, crashKnown = false;
    const rc = rec.lastCrash || rec.lastSystemCrash;
    if (num(rec.crashFreeDays) != null || val(rec.crashFreeDays) != null) {
      crashKnown = true;
      lastCrash = new Date(now - (val(rec.crashFreeDays) || 0) * DAY);
    } else if (rc) {
      crashKnown = true; lastCrash = toDate(rc.date || rc.time || rc);
    } else if (d.crashes) {
      crashKnown = true;
      listOf(d.crashes, 'crashes').forEach(c => {
        const t = toDate(c && (c.time || c.date));
        const appOnly = /app crash/i.test(String(c && c.type || '')) || /one-off crash/i.test(String(c && c.likelyCause || ''));
        if (t && !appOnly && (!lastCrash || t > lastCrash)) lastCrash = t;
      });
    }
    const upSec = d.status && (num(d.status.uptimeSec) != null ? +d.status.uptimeSec : num(d.status.uptimeSeconds) != null ? +d.status.uptimeSeconds : num(d.status.uptime));
    if (crashKnown || upSec != null) {
      const from = lastCrash && lastCrash > BIRTHDAY ? lastCrash : BIRTHDAY;
      let streak = crashKnown ? Math.max(0, daysBetween(now, from)) : Math.max(0, Math.floor(upSec / 86400));
      const m = tiered('crashfree', 'Crash-free streak', streak, [1, 7, 30, 100, 365], n => plural(n, 'day'),
        (v, nx) => crashKnown
          ? (lastCrash && lastCrash > BIRTHDAY ? 'Last system crash: ' + fmtDate(lastCrash) + '.' : 'No system crashes. App hiccups do not count.')
          : 'Counted from this boot, ' + fmtN(upSec / 3600) + ' h up.');
      out.push(m);
    }

    // 7. First AI image (only if the helper reports it)
    const imgs = d.status && d.status.ai && d.status.ai.outputs ? num(d.status.ai.outputs.images) : null;
    if (imgs != null) {
      out.push(tiered('aiimg', 'AI images made', imgs, [1, 10, 100, 1000], n => fmtN(n),
        (v, nx) => (v === 0 ? 'Make your first local image.' : 'Made offline on this PC.')));
    }

    // 8. Most played launcher (never a game title: only a known launcher id, else no card)
    let mpId = null, mpH = null;
    const mp = rec.mostPlayedGame;
    if (mp && typeof mp === 'object') { mpId = launcherOf(mp.value); if (mpId) mpH = num(mp.hours); }
    else mpId = launcherOf(mp);
    if (!mpId && sessions.length) {
      const by = {};
      sessions.forEach(s => { const k = launcherOf(s.game); if (k) by[k] = (by[k] || 0) + (sessMin(s) || 0); });
      Object.keys(by).forEach(k => { if (mpH == null || by[k] / 60 > mpH) { mpId = k; mpH = by[k] / 60; } });
    }
    const mpName = mpId ? LAUNCHERS[mpId] : null;
    if (mpName) {
      const share = mpH != null && gameH ? Math.min(100, mpH / gameH * 100) : null;
      out.push({ id: 'mostplayed', name: 'Most played', earned: true, pct: share == null ? 100 : share,
        tierKeys: ['mostplayed:' + mpId], tierLabel: 'Most played: ' + mpName,
        stat: mpName, next: mpH != null ? fmtN(mpH) + ' h' : '', dots: [true],
        text: share != null ? Math.round(share) + '% of all gaming time, via ' + mpName + '.' : 'Most hours on this PC, via ' + mpName + '.' });
    }
    return out;
  }

  const ICONS = {
    birthday: '<path d="M4 21h16M5 21v-7a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v7M5 17c1.5 0 1.5-1 3.5-1s2 1 3.5 1 1.5-1 3.5-1 2 1 3.5 1M12 13V9M12 6.5a1.2 1.2 0 0 1-1-1.8L12 3l1 1.7a1.2 1.2 0 0 1-1 1.8z"/>',
    hours: '<rect x="2.5" y="7" width="19" height="11" rx="4"/><path d="M7 10.5v4M5 12.5h4M15.5 11.5h.01M18 13.5h.01"/>',
    longest: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M10 2h4"/>',
    gpuhot: '<path d="M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0z"/><path d="M12 11v6"/>',
    bench: '<path d="M3 13a9 9 0 0 1 18 0"/><path d="M12 13l4-5M3 13h2M19 13h2M12 4v2"/>',
    crashfree: '<path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
    aiimg: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
    mostplayed: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>'
  };
  const svg = p => '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  const LOCK = svg('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>');

  function card(m) {
    const tone = m.tone ? ' hg-ms-tone-' + m.tone : '';
    const dots = (m.dots || []).length > 1 ? '<span class="hg-ms-dots" aria-hidden="true">' + m.dots.map(x => '<i class="' + (x ? 'on' : '') + '"></i>').join('') + '</span>' : '';
    return '<li class="hg-ms-item ' + (m.earned ? 'hg-ms-earned' : 'hg-ms-locked') + tone + '" data-id="' + esc(m.id) + '">' +
      '<span class="hg-ms-badge" title="' + (m.earned ? 'Earned' : 'Locked') + '">' + svg(ICONS[m.id] || ICONS.mostplayed) + (m.earned ? '' : '<span class="hg-ms-lock">' + LOCK + '</span>') + '</span>' +
      '<div class="hg-ms-body">' +
        '<div class="hg-ms-top"><span class="hg-ms-name">' + esc(m.name) + '</span>' + dots + '</div>' +
        '<div class="hg-ms-stat"><strong>' + esc(m.stat) + '</strong><span>' + esc(m.next || '') + '</span></div>' +
        '<div class="hg-ms-bar" role="progressbar" aria-label="' + esc(m.name) + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Math.round(m.pct) + '"><span style="width:' + m.pct.toFixed(1) + '%"></span></div>' +
        '<div class="hg-ms-text" title="' + esc(m.text) + '">' + esc(m.text) + '</div>' +
      '</div></li>';
  }

  let state = null;

  V.milestones = {
    title: 'Milestones',
    widget: true,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 6H4.5a2.5 2.5 0 0 0 0 5H7.3M17 6h2.5a2.5 2.5 0 0 1 0 5h-2.8"/></svg>',

    render(container, ctx) {
      this.destroy();
      ctx = ctx || {};
      const st = state = { alive: true, container, timer: null };
      const root = document.createElement('div');
      /* As a Home widget the shell already prints "Milestones" in the widget header: skip our own title there. */
      const inWidget = !!(container && container.closest && container.closest('.widget, .mw'));
      root.className = 'hg-ms-root' + (inWidget ? ' hg-ms-inwidget' : '');
      root.innerHTML = '<div class="hg-ms-head"><span class="hg-ms-title">Milestones</span><span class="hg-ms-count"></span></div>' +
        '<ul class="hg-ms-list"><li class="hg-ms-empty">Counting your numbers...</li></ul>';
      container.appendChild(root);
      st.root = root;
      const head = root.querySelector('.hg-ms-head');
      try {
        if (!inWidget && typeof ctx.info === 'function') {
          const i = ctx.info('milestones');
          if (i && i.nodeType === 1) head.querySelector('.hg-ms-title').after(i);
        }
      } catch (e) { /* optional */ }

      const load = () => Promise.all([
        safeGet(ctx, '/api/records'), safeGet(ctx, '/api/sessions'), safeGet(ctx, '/api/bench/status'),
        safeGet(ctx, '/api/status'), safeGet(ctx, '/api/crashes'), settingsGet(ctx, SEEN_KEY)
      ]).then(([records, sessions, bench, status, crashes, seenRaw]) => {
        if (!st.alive) return;
        const list = build(ctx, { records, sessions, bench, status, crashes }, new Date());
        const ul = root.querySelector('.hg-ms-list');
        if (!list.length) {
          ul.innerHTML = '<li class="hg-ms-empty">No milestone data yet. Play something, run a benchmark, and check back.</li>';
          root.querySelector('.hg-ms-count').textContent = '';
          return;
        }
        list.sort((a, b) => (b.earned - a.earned));
        ul.innerHTML = list.map(card).join('');
        const earned = list.filter(m => m.earned).length;
        root.querySelector('.hg-ms-count').innerHTML = '<span><b>' + earned + '</b> of ' + list.length + ' earned</span><span class="hg-ms-meter" aria-hidden="true"><i style="width:' + (earned / list.length * 100).toFixed(1) + '%"></i></span>';

        // Newly earned tiers: remember them and show a single subtle toast.
        let seen = seenRaw;
        if (typeof seen === 'string') { try { seen = JSON.parse(seen); } catch (e) { seen = null; } }
        const seenSet = new Set(Array.isArray(seen) ? seen : []);
        const fresh = [];
        list.forEach(m => {
          const keys = m.tierKeys || [];
          const newKeys = keys.filter(k => !seenSet.has(k));
          if (!newKeys.length) return;
          // Most played changes name over time; only toast the first time it is set.
          const quiet = m.id === 'mostplayed' && [...seenSet].some(k => k.indexOf('mostplayed:') === 0);
          newKeys.forEach(k => seenSet.add(k));
          if (!quiet) fresh.push(m.tierLabel || m.name);
        });
        if (fresh.length || (seenRaw == null && seenSet.size)) {
          settingsSet(ctx, SEEN_KEY, [...seenSet]);
          if (fresh.length && typeof ctx.toast === 'function') {
            try { ctx.toast(fresh.length === 1 ? 'Milestone earned: ' + fresh[0] : fresh.length + ' milestones earned, latest: ' + fresh[fresh.length - 1]); } catch (e) { /* ignore */ }
          }
        }
      });
      load();
      st.timer = setInterval(() => { if (st.alive && !document.hidden) load(); }, 5 * 60e3);
    },

    destroy() {
      if (!state) return;
      state.alive = false;
      clearInterval(state.timer);
      if (state.root && state.root.parentNode) state.root.parentNode.removeChild(state.root);
      state = null;
    }
  };
})();
