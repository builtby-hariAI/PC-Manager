/* PC Manager: weekly PC report card. A letter grade (A to F) per area for the last 7 days, one plain tip, and an overall grade.
   Computed in the page from the local helper only: /api/history?range=7d, /api/sessions, /api/crashes, /api/updates, /api/status.
   Views:  HGViews.reportcard   full card (Care group)
           HGViews.weeklyreport Home widget, shown on Sundays only (hidden on other days unless the dashboard is in Edit layout)
   Settings (ctx.settings keys, stored in settings.json under ui):
     fun.reportcard.enabled (bool, true)   fun.reportcard.homeSunday (bool, true)
   Never shows a game name. Class prefix: hg-rc- */
(function () {
  'use strict';
  var V = window.HGViews = window.HGViews || {};
  var GP = { A: 4, B: 3, C: 2, D: 1, F: 0 }, LETTERS = ['F', 'D', 'C', 'B', 'A'];

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(v) { return v !== null && v !== undefined && v !== '' && isFinite(+v) ? +v : null; }
  function asArr(r, key) {
    if (r == null) return [];
    if (Array.isArray(r)) return r;
    if (key && r[key] != null) return asArr(r[key]);
    if (Array.isArray(r.value)) return r.value;
    if (Array.isArray(r.items)) return r.items;
    if (Array.isArray(r.data)) return r.data;
    if (typeof r === 'object' && Object.keys(r).length) return [r];
    return [];
  }
  function tms(v) { if (v == null || v === '') return null; if (typeof v === 'number') return v < 1e12 ? v * 1000 : v; var x = Date.parse(v); return isNaN(x) ? null : x; }
  function tempOf(ctx, c) {
    if (c == null) return '--';
    try { if (ctx && typeof ctx.temp === 'function') { var t = ctx.temp(c); if (t) return String(t); } } catch (e) { /* fall back */ }
    return Math.round(c) + ' °C / ' + Math.round(c * 9 / 5 + 32) + ' °F';
  }
  function sget(ctx, k, def) {
    try { var v = ctx && ctx.settings && ctx.settings.get(k); if (v === undefined || v === null) v = ctx && ctx.settings && ctx.settings.get('ui.' + k); return v === undefined || v === null ? def : v; } catch (e) { return def; }
  }
  function safeGet(ctx, path) {
    try { if (!ctx || !ctx.api || typeof ctx.api.get !== 'function') return Promise.resolve(null); return Promise.resolve(ctx.api.get(path)).then(function (r) { return r && r.ok === false ? null : r; }, function () { return null; }); }
    catch (e) { return Promise.resolve(null); }
  }
  function maxOf(a) { var m = null; asArr(a).forEach(function (v) { v = num(v); if (v != null && v > 0 && v < 130 && (m == null || v > m)) m = v; }); return m; }
  function band(v, cuts) { for (var i = 0; i < cuts.length; i++) if (v <= cuts[i]) return 'ABCD'[i]; return 'F'; }
  function bandUp(v, cuts) { for (var i = 0; i < cuts.length; i++) if (v >= cuts[i]) return 'ABCD'[i]; return 'F'; }
  function lower(g, n) { return LETTERS[Math.max(0, GP[g] - (n || 1))]; }
  function worse(a, b) { return GP[a] <= GP[b] ? a : b; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  /* ---------- grading (pure: data in, grades out) ---------- */
  function grade(ctx, d) {
    var now = Date.now(), wk = now - 7 * 864e5, areas = [];

    /* Temperatures: hottest moment this week (10-second history plus each gaming session's peak) */
    var hist = d.history || {}, ser = hist.series || {};
    var cpuMax = maxOf(ser.cpu_temp), gpuMax = maxOf(ser.gpu_temp);
    asArr(d.sessions, 'sessions').forEach(function (s) {
      var t = tms(s && (s.end || s.start)); if (t == null || t < wk) return;
      var c = num(s.cpuTempMax), g = num(s.gpuTempMax);
      if (c != null && (cpuMax == null || c > cpuMax)) cpuMax = c;
      if (g != null && (gpuMax == null || g > gpuMax)) gpuMax = g;
    });
    if (cpuMax != null || gpuMax != null) {
      var gc = cpuMax == null ? 'A' : band(cpuMax, [78, 83, 86, 89]), gg = gpuMax == null ? 'A' : band(gpuMax, [74, 79, 84, 88]), gt = worse(gc, gg);
      areas.push({ id: 'temps', name: 'Temperatures', grade: gt,
        detail: 'Hottest this week: processor ' + tempOf(ctx, cpuMax) + ', graphics card ' + tempOf(ctx, gpuMax) + '.',
        info: 'Based on the hottest reading of the week. A means it never got close to warm. The processor is designed to run up to 89 °C / 192 °F and the graphics card is happiest below 84 °C / 183 °F.',
        tip: GP[gt] >= 3 ? 'Temperatures are fine. Nothing to do.' : 'Things ran warm this week. Clean the dust filters, make sure nothing blocks the case vents, and pick a stronger fan profile in Games > Fans & cooling.' });
    } else areas.push({ id: 'temps', name: 'Temperatures', grade: null, detail: 'Not enough temperature history yet.', info: 'Temperatures come from the sensor service. They show up after it has run for a while.' });

    /* Storage free: the fullest drive decides */
    var drives = asArr(d.status && d.status.drives).filter(function (x) { return x && num(x.totalGB) > 0 && num(x.freeGB) != null; });
    if (drives.length) {
      var worst = drives.reduce(function (a, x) { return x.freeGB / x.totalGB < a.freeGB / a.totalGB ? x : a; });
      var pct = worst.freeGB / worst.totalGB * 100, gs = bandUp(pct, [25, 15, 10, 5]), L = String(worst.letter || '').replace(/:$/, '');
      areas.push({ id: 'storage', name: 'Storage free', grade: gs,
        detail: 'Fullest drive: ' + L + ': with ' + Math.round(worst.freeGB) + ' GB free (' + Math.round(pct) + '%).',
        info: 'Drives slow down and Windows updates can fail when a drive is almost full. A means every drive has at least a quarter free.',
        tip: GP[gs] >= 3 ? 'Plenty of space. Nothing to do.' : 'Drive ' + L + ': is getting full. Care > Clean-up shows what is safe to remove, and old game installs you no longer play are the biggest win.' });
    } else areas.push({ id: 'storage', name: 'Storage free', grade: null, detail: 'Drive sizes are not available right now.', info: 'Read from the app\'s background part.' });

    /* Updates: days since Windows last installed an update, minus a step for a pending restart or a recent failure */
    var wu = d.updates && d.updates.windowsUpdate, rec = asArr(wu && wu.recent);
    if (wu) {
      var last = null, failed = 0;
      rec.forEach(function (u) { var t = tms(u && u.date); if (t == null) return; if (/install|succe/i.test(u.result || '') && (last == null || t > last)) last = t; if (/fail|error/i.test(u.result || '') && t >= now - 14 * 864e5) failed++; });
      var days = last == null ? null : Math.max(0, Math.floor((now - last) / 864e5));
      var gu = days == null ? 'C' : band(days, [14, 30, 45, 60]);
      if (wu.restartPending) gu = lower(gu); if (failed) gu = lower(gu);
      areas.push({ id: 'updates', name: 'Updates', grade: gu,
        detail: (days == null ? 'No recent Windows update found in the local history.' : 'Last Windows update installed ' + (days === 0 ? 'today' : plural(days, 'day', 'days') + ' ago') + '.') +
          (wu.restartPending ? ' A restart is waiting to finish an update.' : '') + (failed ? ' ' + plural(failed, 'update', 'updates') + ' failed recently.' : ''),
        info: 'Read from the local Windows Update history (nothing is checked online). A means Windows updated in the last two weeks and nothing is waiting.',
        tip: wu.restartPending ? 'Restart the PC when you are done playing so the waiting update can finish.' : failed ? 'An update failed. Open Settings > Windows Update and press Retry.' : GP[gu] >= 3 ? 'Up to date. Nothing to do.' : 'Open Settings > Windows Update and press "Check for updates".' });
    } else areas.push({ id: 'updates', name: 'Updates', grade: null, detail: 'Update history is not available right now.', info: 'Read from the local Windows Update history.' });

    /* Crashes: system crashes weigh much more than a single app crashing */
    if (d.crashes) {
      var list = asArr(d.crashes, 'crashes').filter(function (c) { var t = tms(c && c.time); return c && !c.simulated && t != null && t >= wk; });
      var app = list.filter(function (c) { return /app/i.test(String(c.type || '')); }).length, sys = list.length - app;
      var gk = sys >= 2 ? 'F' : sys === 1 ? 'D' : app >= 3 ? 'C' : app >= 1 ? 'B' : 'A';
      areas.push({ id: 'crashes', name: 'Crashes', grade: gk,
        detail: !list.length ? 'No crashes this week.' : [sys ? plural(sys, 'system crash', 'system crashes') : '', app ? plural(app, 'app crash', 'app crashes') : ''].filter(Boolean).join(' and ') + ' this week.',
        info: 'System crashes are blue screens, sudden restarts, hardware errors and graphics driver resets. An app closing by itself counts much less.',
        tip: sys ? 'Open Stats > Crash history for the likely cause and the next step. If it happens again, send Hari the report from Diagnostics.' : app ? 'An app crashed. If it is the same one again and again, update or reinstall it.' : 'Rock solid. Nothing to do.' });
    } else areas.push({ id: 'crashes', name: 'Crashes', grade: null, detail: 'Crash history is not available right now.', info: 'Read from the Windows event log by the sensor service.' });

    /* Uptime habits: a restart now and then keeps Windows fresh */
    var up = num(d.status && d.status.uptimeSec);
    if (up != null) {
      var ud = up / 86400, gup = band(ud, [3, 7, 14, 30]);
      areas.push({ id: 'uptime', name: 'Uptime habits', grade: gup,
        detail: 'Running for ' + (ud < 1 ? Math.max(1, Math.round(up / 3600)) + ' h' : plural(Math.floor(ud), 'day', 'days')) + ' since the last restart.',
        info: 'Sleep is fine. A full restart every few days clears memory leaks and lets updates finish. A means the PC restarted in the last 3 days.',
        tip: GP[gup] >= 3 ? 'Good restart habits. Nothing to do.' : 'Restart the PC once (Start > Power > Restart). Shut down or Sleep is not the same as a restart.' });
    } else areas.push({ id: 'uptime', name: 'Uptime habits', grade: null, detail: 'Uptime is not available right now.', info: 'Read from the app\'s background part.' });

    var graded = areas.filter(function (a) { return a.grade; });
    var avg = graded.length ? graded.reduce(function (s, a) { return s + GP[a.grade]; }, 0) / graded.length : null;
    var overall = avg == null ? null : avg >= 3.5 ? 'A' : avg >= 2.5 ? 'B' : avg >= 1.5 ? 'C' : avg >= 0.5 ? 'D' : 'F';
    var weakest = graded.slice().sort(function (a, b) { return GP[a.grade] - GP[b.grade]; })[0];
    var tip = !weakest ? 'Not enough data yet. Check back after the PC has run for a day.' : GP[weakest.grade] >= 4 ? 'Straight A. Nothing to fix this week.' : weakest.tip;
    return { areas: areas, overall: overall, tip: tip, weakest: weakest && weakest.id };
  }

  function load(ctx) {
    return Promise.all([safeGet(ctx, '/api/history?range=7d'), safeGet(ctx, '/api/sessions'), safeGet(ctx, '/api/crashes?days=7'), safeGet(ctx, '/api/updates'), safeGet(ctx, '/api/status')])
      .then(function (r) { return { history: r[0], sessions: r[1], crashes: r[2], updates: r[3], status: r[4] || (ctx.status && ctx.status()) }; });
  }
  function weekLabel() {
    var to = new Date(), from = new Date(to.getTime() - 6 * 864e5), o = { day: 'numeric', month: 'short' };
    return from.toLocaleDateString(undefined, o) + ' to ' + to.toLocaleDateString(undefined, o);
  }
  function chip(g) { return '<span class="hg-rc-grade" data-g="' + esc(g || 'na') + '">' + esc(g || 'n/a') + '</span>'; }

  function renderFull(box, ctx, compact) {
    if (!ctx || !ctx.online) { box.innerHTML = '<p class="hg-rc-muted">' + esc((ctx && ctx.offlineMessage) || 'Open the app from the desktop icon to see this.') + '</p>'; return; }
    box.innerHTML = '<p class="hg-rc-muted">Grading the week...</p>';
    load(ctx).then(function (d) {
      if (!box.isConnected) return;
      var g = grade(ctx, d);
      var head = '<div class="hg-rc-head">' + '<div class="hg-rc-overall">' + chip(g.overall) + '<div><b>Overall grade</b><span>' + esc(weekLabel()) + '</span></div></div>' +
        '<p class="hg-rc-tip"><b>Tip:</b> ' + esc(g.tip) + '</p></div>';
      var rows = g.areas.map(function (a) {
        return '<li class="hg-rc-row' + (a.id === g.weakest && GP[a.grade] < 4 ? ' weak' : '') + '">' + chip(a.grade) +
          '<div><b>' + esc(a.name) + ' <i data-info="rc.' + esc(a.id) + '" data-text="' + esc(a.info) + '"></i></b><span>' + esc(a.detail) + '</span></div></li>';
      }).join('');
      /* warranty line from mypc-specs.js (HGWarranty), highlighted with 60 days or less left */
      var wl = '';
      try { var w = window.HGWarranty && HGWarranty.status(ctx); if (w && w.reminders && w.line) wl = '<p class="hg-rc-warranty' + (w.remind ? ' remind' : '') + '"' + (w.remind ? ' role="note"' : '') + '>' + esc(w.line) + '</p>'; } catch (e) { wl = ''; }
      box.innerHTML = head + wl + (compact ? '<a href="#reportcard" class="wlink">See the full report card &rarr;</a>' : '<ul class="hg-rc-list">' + rows + '</ul>' +
        '<p class="hg-rc-foot">Graded from the last 7 days on this PC, nothing leaves it. A new card is ready every Sunday, and you can open it any time.</p>');
      try { ctx.enhance && ctx.enhance(box); } catch (e) { /* optional */ }
    });
  }

  V.reportcard = {
    title: 'Report card',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h4"/></svg>',
    render: function (box, ctx) {
      box.classList.add('hg-rc');
      var on = sget(ctx, 'fun.reportcard.enabled', true) !== false;
      box.innerHTML = '<section class="panel"><div class="panel-h"><span class="label">Weekly PC report card <i data-info="rc.card" data-text="A letter grade from A (great) to F (needs attention) for each part of looking after the PC, worked out from the last 7 days. The tip points at the one thing that would help most."></i></span></div><div data-rc-body></div></section>';
      try { ctx.enhance && ctx.enhance(box); } catch (e) { /* optional */ }
      var body = box.querySelector('[data-rc-body]');
      if (!on) { body.innerHTML = '<p class="hg-rc-muted">The report card is turned off in Settings.</p>'; return; }
      renderFull(body, ctx, false);
    },
    destroy: function () {}
  };

  V.weeklyreport = {
    title: 'Weekly report card',
    widget: true,
    render: function (el, ctx) {
      el.classList.add('hg-rc', 'hg-rc-w');
      var w = el.closest && el.closest('.widget'), dash = el.closest && el.closest('.dash'), editing = dash && dash.classList.contains('editing');
      var show = sget(ctx, 'fun.reportcard.enabled', true) !== false && sget(ctx, 'fun.reportcard.homeSunday', true) !== false && new Date().getDay() === 0;
      if (w) w.style.display = show || editing ? '' : 'none';
      if (!show) { el.innerHTML = '<p class="hg-rc-muted">Shows up here on Sundays. The full card is in Care > Report card.</p>'; return; }
      renderFull(el, ctx, true);
    },
    destroy: function () {}
  };
  V.reportcard._grade = grade;   // test hook, pure
})();
