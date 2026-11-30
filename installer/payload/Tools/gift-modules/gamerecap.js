/* PC Manager: post-game summary card (Home widget) + "Gaming sessions" list view.
   Reads only the local helper: /api/sessions, /api/energy?range=7d. Fully offline, no AI.
   Never shows a game name: every session is "Gaming session" plus date, time and duration.
   Settings (ctx.settings keys, stored in settings.json under ui):
     fun.recap.enabled (bool, true)        fun.recap.hours (number, 24)
     alerts.warm.inRecap (bool, true)      alerts.warm.gpuC (number, 84)   alerts.warm.cpuC (number, 86)
     energy.pricePerKwh / energy.currency  (shared with the Energy page)
   Class prefix: hg-gr- */
(function () {
  'use strict';
  var V = window.HGViews = window.HGViews || {};
  var DISMISS_KEY = 'harisGift.recap.dismissed';
  var REST_W = 60, CPU_W_GUESS = 55, GPU_W_GUESS = 150;

  /* ---------- small helpers ---------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(v) { return v !== null && v !== undefined && v !== '' && isFinite(+v) ? +v : null; }
  /* arrays that may arrive as a single object, {value:[...]}, {sessions:[...]} or {items:[...]} */
  function asArr(r, key) {
    if (r == null) return [];
    if (Array.isArray(r)) return r;
    if (key && r[key] != null) return asArr(r[key]);
    if (Array.isArray(r.value)) return r.value;
    if (Array.isArray(r.items)) return r.items;
    if (Array.isArray(r.data)) return r.data;
    if (typeof r === 'object' && (r.start || r.end)) return [r];
    return [];
  }
  function tms(v) { if (v == null || v === '') return null; if (typeof v === 'number') return v < 1e12 ? v * 1000 : v; var x = Date.parse(v); return isNaN(x) ? null : x; }
  function tempOf(ctx, c) {
    if (c == null) return '--';
    try { if (ctx && typeof ctx.temp === 'function') { var t = ctx.temp(c); if (t) return String(t); } } catch (e) { /* fall back */ }
    return Math.round(c) + ' °C / ' + Math.round(c * 9 / 5 + 32) + ' °F';
  }
  function hm(min) { min = Math.round(+min || 0); var h = Math.floor(min / 60), m = min % 60; return h ? h + ' h' + (m ? ' ' + m + ' min' : '') : m + ' min'; }
  function sget(ctx, k, def) {
    try { var v = ctx && ctx.settings && ctx.settings.get(k); if (v === undefined || v === null) v = ctx && ctx.settings && ctx.settings.get('ui.' + k); return v === undefined || v === null ? def : v; } catch (e) { return def; }
  }
  function sNum(ctx, k, def) { var v = num(sget(ctx, k, def)); return v == null ? def : v; }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } return null; }
  function safeGet(ctx, path) {
    try { if (!ctx || !ctx.api || typeof ctx.api.get !== 'function') return Promise.resolve(null); return Promise.resolve(ctx.api.get(path)).then(function (r) { return r; }, function () { return null; }); }
    catch (e) { return Promise.resolve(null); }
  }
  function when(ms) {
    var d = new Date(ms), now = new Date(), y = new Date(now); y.setDate(y.getDate() - 1);
    var t = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return 'today at ' + t;
    if (d.toDateString() === y.toDateString()) return 'yesterday at ' + t;
    return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) + ' at ' + t;
  }

  /* ---------- data ---------- */
  /* finished sessions, newest first; only the fields this card needs (never the game name) */
  function cleanSessions(r) {
    return asArr(r, 'sessions').map(function (x) {
      if (!x || typeof x !== 'object') return null;
      var s = tms(x.start), e = tms(x.end), dur = num(x.durationMin);
      if (s == null) return null;
      if (e == null && dur != null) e = s + dur * 60000;
      if (e == null) return null;                      // still running
      if (dur == null) dur = (e - s) / 60000;
      return { id: String(x.start), start: s, end: e, min: dur,
        gpuAvg: num(x.gpuTempAvg), gpuMax: num(x.gpuTempMax), cpuAvg: num(x.cpuTempAvg), cpuMax: num(x.cpuTempMax), gpuW: num(x.gpuPowerAvg) };
    }).filter(Boolean).sort(function (a, b) { return b.end - a.end; });
  }
  /* kWh for a session: integrate the Energy page's 10-minute power line when it covers the session, else estimate */
  function sessionKwh(s, energy) {
    var line = energy && energy.line, t = line && asArr(line.t), w = line && asArr(line.total), b = num(energy && energy.bucketSec) || 600;
    if (t && w && t.length && t.length === w.length) {
      var kwh = 0, covered = 0;
      for (var i = 0; i < t.length; i++) {
        var t0 = tms(t[i]), wv = num(w[i]); if (t0 == null || wv == null) continue;
        var a = Math.max(t0, s.start), z = Math.min(t0 + b * 1000, s.end);
        if (z > a) { kwh += wv * (z - a) / 3.6e9; covered += z - a; }
      }
      if (covered >= 0.5 * (s.end - s.start)) return kwh * (s.end - s.start) / covered;
    }
    var watts = (s.gpuW != null ? s.gpuW : GPU_W_GUESS) + CPU_W_GUESS + (num(energy && energy.restW) || REST_W);
    return watts * (s.end - s.start) / 3.6e9;
  }
  function kwhText(ctx, kwh) {
    if (kwh == null || !isFinite(kwh)) return '';
    var pr = sNum(ctx, 'energy.pricePerKwh', 0.17), cur = sget(ctx, 'energy.currency', '$') || '$';
    var k = kwh >= 1 ? kwh.toFixed(1) : kwh >= 0.1 ? kwh.toFixed(1) : kwh.toFixed(2);
    return 'About ' + k + ' kWh (' + cur + (kwh * pr).toFixed(2) + ').';
  }
  function summary(ctx, s, energy) {
    var parts = ['Gaming session: ' + hm(s.min) + '.'];
    if (s.gpuAvg != null || s.gpuMax != null) {
      parts.push('GPU averaged ' + tempOf(ctx, s.gpuAvg) + (s.gpuMax != null ? ', peaked ' + tempOf(ctx, s.gpuMax) : '') + '.');
    } else if (s.cpuMax != null) parts.push('Processor peaked at ' + tempOf(ctx, s.cpuMax) + '.');
    parts.push(kwhText(ctx, sessionKwh(s, energy)));
    return parts.filter(Boolean).join(' ');
  }
  /* "warm" line: no interruption during the game, just a note here afterwards */
  function warmLine(ctx, s) {
    if (sget(ctx, 'alerts.warm.inRecap', true) === false) return '';
    var g = sNum(ctx, 'alerts.warm.gpuC', 84), c = sNum(ctx, 'alerts.warm.cpuC', 86), out = [];
    if (s.gpuMax != null && s.gpuMax >= g) out.push('the graphics card reached ' + tempOf(ctx, s.gpuMax));
    if (s.cpuMax != null && s.cpuMax >= c) out.push('the processor reached ' + tempOf(ctx, s.cpuMax));
    if (!out.length) return '';
    var t = out.join(' and ');
    return 'Ran warm: ' + t + '. That is safe for a while, but if it keeps happening, check the fans and dust.';
  }

  /* ---------- Home widget ---------- */
  var cards = [];
  function hideHost(el, hide) {
    var w = el.closest && el.closest('.widget'), dash = el.closest && el.closest('.dash');
    var editing = dash && dash.classList.contains('editing');
    if (w) w.style.display = hide && !editing ? 'none' : '';
    return editing;
  }
  function renderCard(el, ctx) {
    el.classList.add('hg-gr');
    if (sget(ctx, 'fun.recap.enabled', true) === false) {
      var ed = hideHost(el, true);
      el.innerHTML = ed ? '<p class="hg-gr-muted">The post-game summary is turned off in Settings.</p>' : ''; return;
    }
    if (!ctx || !ctx.online) { hideHost(el, true); el.innerHTML = '<p class="hg-gr-muted">Shows up here after a gaming session.</p>'; return; }
    var seq = (el.__grSeq = (el.__grSeq || 0) + 1);
    Promise.all([safeGet(ctx, '/api/sessions'), safeGet(ctx, '/api/energy?range=7d')]).then(function (res) {
      if (seq !== el.__grSeq) return;
      var list = cleanSessions(res[0]), energy = res[1] && res[1].ok !== false ? res[1] : null;
      var hours = Math.max(1, sNum(ctx, 'fun.recap.hours', 24)), s = list[0];
      var fresh = s && Date.now() - s.end <= hours * 3600000 && store(DISMISS_KEY) !== s.id;
      if (!fresh) { hideHost(el, true); el.innerHTML = '<p class="hg-gr-muted">Shows up here after a gaming session, for ' + hm(hours * 60) + '.</p>' + (list.length ? '<a href="#gamesessions" class="wlink">See all sessions &rarr;</a>' : ''); return; }
      hideHost(el, false);
      var warm = warmLine(ctx, s);
      el.innerHTML =
        '<p class="hg-gr-when">Ended ' + esc(when(s.end)) + ' <i data-info="recap.card" data-text="A short summary of your last gaming session: how long it lasted, how warm the graphics card got, and roughly how much electricity it used (estimated from the power sensors, priced with your rate from Settings). It stays here for ' + esc(hm(hours * 60)) + ' or until you dismiss it."></i></p>' +
        '<p class="hg-gr-text">' + esc(summary(ctx, s, energy)) + '</p>' +
        (warm ? '<p class="hg-gr-warm" role="note">' + esc(warm) + '</p>' : '') +
        '<div class="hg-gr-actions"><a href="#gamesessions" class="act">See all</a><button type="button" class="act ghost" data-gr-dismiss>Dismiss</button></div>';
      var b = el.querySelector('[data-gr-dismiss]');
      if (b) b.addEventListener('click', function () { store(DISMISS_KEY, s.id); hideHost(el, true); el.innerHTML = '<p class="hg-gr-muted">Dismissed. It comes back after your next session.</p>'; });
      try { ctx.enhance && ctx.enhance(el); } catch (e) { /* tooltips are optional */ }
    });
  }
  var subscribed = false;
  V.gamerecap = {
    title: 'Your last gaming session',
    widget: true,
    render: function (el, ctx) {
      cards = cards.filter(function (c) { return c.el.isConnected; }); cards.push({ el: el, ctx: ctx });
      if (!subscribed && ctx && ctx.settings && ctx.settings.onChange) {
        subscribed = true;
        ctx.settings.onChange(function (k) {
          if (!/^(ui\.)?(fun\.recap|alerts\.warm|energy\.)/.test(String(k))) return;
          cards.forEach(function (c) { if (c.el.isConnected) renderCard(c.el, c.ctx); });
        });
      }
      renderCard(el, ctx);
    },
    destroy: function () { cards = []; }
  };

  /* ---------- full list view ---------- */
  V.gamesessions = {
    title: 'Gaming sessions',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="7" width="19" height="11" rx="4"/><path d="M7 11v3M5.5 12.5h3M15.5 12h.01M18 13.5h.01"/></svg>',
    render: function (box, ctx) {
      box.classList.add('hg-gr-view');
      box.innerHTML = '<section class="panel"><div class="panel-h"><span class="label">Gaming sessions <i data-info="recap.list" data-text="Every gaming session the PC noticed (the graphics card busy for 3 minutes or more). Games are not named here, only the date, time, length and temperatures. Energy is an estimate."></i></span><span class="count" data-gr-count></span></div><div data-gr-body><p class="hg-gr-muted">Loading...</p></div></section>';
      try { ctx.enhance && ctx.enhance(box); } catch (e) { /* optional */ }
      var body = box.querySelector('[data-gr-body]'), count = box.querySelector('[data-gr-count]');
      if (!ctx || !ctx.online) { body.innerHTML = '<p class="hg-gr-muted">' + esc((ctx && ctx.offlineMessage) || 'Open the app from the desktop icon to see this.') + '</p>'; return; }
      Promise.all([safeGet(ctx, '/api/sessions'), safeGet(ctx, '/api/energy?range=7d')]).then(function (res) {
        if (!box.isConnected) return;
        var list = cleanSessions(res[0]).slice(0, 60), energy = res[1] && res[1].ok !== false ? res[1] : null;
        if (!list.length) { body.innerHTML = '<p class="hg-gr-muted">No gaming sessions yet. One shows up here a few minutes after you start playing.</p>'; count.textContent = ''; return; }
        var wk = Date.now() - 7 * 864e5, week = list.filter(function (s) { return s.end >= wk; });
        count.textContent = list.length + (list.length === 1 ? ' session' : ' sessions');
        var g = sNum(ctx, 'alerts.warm.gpuC', 84), c = sNum(ctx, 'alerts.warm.cpuC', 86);
        body.innerHTML =
          '<p class="hg-gr-sub">Last 7 days: ' + week.length + (week.length === 1 ? ' session, ' : ' sessions, ') + hm(week.reduce(function (a, s) { return a + s.min; }, 0)) + ' in total.</p>' +
          '<div class="hg-gr-tablewrap"><table class="hg-gr-table"><thead><tr><th>When</th><th>Length</th><th>GPU average</th><th>GPU peak</th><th>CPU peak</th><th>Energy (about)</th></tr></thead><tbody>' +
          list.map(function (s) {
            var k = sessionKwh(s, energy), warmG = s.gpuMax != null && s.gpuMax >= g, warmC = s.cpuMax != null && s.cpuMax >= c;
            return '<tr><td data-label="When">Gaming session, ' + esc(when(s.start)) + '</td><td data-label="Length">' + esc(hm(s.min)) + '</td>' +
              '<td data-label="GPU average">' + esc(tempOf(ctx, s.gpuAvg)) + '</td>' +
              '<td data-label="GPU peak"' + (warmG ? ' class="hg-gr-hot"' : '') + '>' + esc(tempOf(ctx, s.gpuMax)) + '</td>' +
              '<td data-label="CPU peak"' + (warmC ? ' class="hg-gr-hot"' : '') + '>' + esc(tempOf(ctx, s.cpuMax)) + '</td>' +
              '<td data-label="Energy (about)">' + esc(kwhText(ctx, k).replace(/^About /, '').replace(/\.$/, '')) + '</td></tr>';
          }).join('') + '</tbody></table></div>';
      });
    },
    destroy: function () {}
  };

  /* test hook (no side effects): the sentence the card would show for a given session object */
  V.gamerecap._preview = function (ctx, raw, energy) { var s = cleanSessions([raw])[0]; return s ? { text: summary(ctx, s, energy || null), warm: warmLine(ctx, s) } : null; };
})();
