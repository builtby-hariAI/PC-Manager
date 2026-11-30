/* PC Manager: Home widget "Log today". A 20-second check-in: mood, sleep, 3 most-used habits, "More" to Life > Today.
   Uses window.HGLife from life.js (data layer, cache, live version polling). Taps are optimistic and roll back on error.
   Settings: life.enabled (true), life.checkinOnHome (true). Class prefix: hg-ll- */
(function () {
  'use strict';
  var V = window.HGViews = window.HGViews || {};
  var MOOD = ['Rough', 'Meh', 'Okay', 'Good', 'Great'];
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(v) { return v !== null && v !== undefined && v !== '' && isFinite(+v) ? +v : null; }
  function arr(x) { return Array.isArray(x) ? x : x == null ? [] : [x]; }
  function sget(ctx, k, def) { try { var v = ctx.settings.get(k); if (v == null) v = ctx.settings.get('ui.' + k); return v == null ? def : v; } catch (e) { return def; } }
  function hideHost(el, hide) {
    var w = el.closest && el.closest('.widget'), dash = el.closest && el.closest('.dash');
    var editing = dash && dash.classList.contains('editing');
    if (w) w.style.display = hide && !editing ? 'none' : '';
    return editing;
  }
  /* the 3 habits ticked most in the last 30 days (ties keep the list order) */
  function topHabits(list, days) {
    var c = {}; days.forEach(function (d) { arr(d.props && d.props.habits_done).forEach(function (id) { c[id] = (c[id] || 0) + 1; }); });
    return list.map(function (h, i) { return { h: h, n: c[h.id] || 0, i: i }; }).sort(function (a, b) { return b.n - a.n || a.i - b.i; }).slice(0, 3).map(function (x) { return x.h; });
  }

  var cards = [];
  function render(el, ctx) {
    var L = window.HGLife;
    el.classList.add('hg-ll');
    if (sget(ctx, 'life.enabled', true) === false || sget(ctx, 'life.checkinOnHome', true) === false) {
      var ed = hideHost(el, true); el.innerHTML = ed ? '<p class="hg-ll-muted">The check-in card is turned off in Settings.</p>' : ''; return;
    }
    if (!L) { el.innerHTML = '<p class="hg-ll-muted">The Life section did not load. The rest of the app is fine.</p>'; return; }
    L.setCtx(ctx);
    var st = el.__ll = { el: el, ctx: ctx, t: L.cachedToday(), days: [], pending: 0, built: false };
    var cr = L.cached('/api/life/range?days=30'); if (cr) st.days = L.normRange(cr);
    if (st.t) build(st); else el.innerHTML = '<div class="hg-ll-skel" aria-hidden="true"><span></span><span></span></div>';
    refresh(st);
    L.watch(el, function () { refresh(st); });
    if (!el.__llHash) { el.__llHash = true; window.addEventListener('hashchange', function () { var h = location.hash; if ((h === '' || h === '#' || h === '#home') && el.isConnected && el.__ll) setTimeout(function () { refresh(el.__ll); }, 0); }); }
    if (!el.__llSub) { el.__llSub = L.on(function (type, t) { var s2 = el.__ll; if (type === 'saved' && el.isConnected && s2 && s2.built && t && s2.t && t.date === s2.t.date && !s2.pending) { s2.t = t; sync(s2); } }); }
  }
  function refresh(st) {
    var L = window.HGLife, ctx = st.ctx;
    if (st.pending) return;
    L.today(ctx).then(function (t) {
      if (st.pending) return;
      hideHost(st.el, false);
      var newDay = !st.t || st.t.date !== t.date; st.t = t;
      if (newDay || !st.built) build(st); else sync(st);
    }, function (e) {
      clearTimeout(st.retryT);
      if (e.kind !== 'nolive' && e.kind !== 'missing') st.retryT = setTimeout(function () { if (st.el.isConnected && st.el.__ll === st) refresh(st); }, 7000);
      if (st.built && e.kind !== 'missing') return;   /* keep the cached card on a hiccup */
      if (e.kind === 'missing' && !L.mock) { var ed = hideHost(st.el, true); st.el.innerHTML = ed ? '<p class="hg-ll-muted">Shows up once the life tracker part of the app is on.</p>' : ''; st.built = false; return; }
      st.el.innerHTML = '<p class="hg-ll-muted">' + (e.kind === 'nolive' ? 'Open PC Manager from the desktop icon to check in.' : e.kind === 'offline' ? "The app is restarting, this fills in when it's back." : "Couldn't load today's check-in. It tries again by itself.") + '</p>'; st.built = false;
    });
    L.range(ctx, 30).then(function (d) { var before = topIds(st); st.days = d; if (st.built && topIds(st) !== before && !st.pending) build(st); }, function () { /* habits fall back to list order */ });
  }
  function topIds(st) { return st.t ? topHabits(window.HGLife.habitList(st.ctx, st.t), st.days).map(function (h) { return h.id; }).join(',') : ''; }

  function build(st) {
    var L = window.HGLife, t = st.t, p = t.props || {}, ic = L.icons;
    var habits = topHabits(L.habitList(st.ctx, t), st.days);
    st.built = true;
    st.el.innerHTML =
      '<div class="hg-ll-top"><span class="hg-ll-state" data-ll-state></span><i data-info="life.home" data-text="A 20-second check-in. Every tap saves straight into today\'s note in your vault on this PC. Want to add workouts, weight or a work win? Tap More."></i></div>' +
      '<div class="hg-ll-row"><span class="hg-ll-k">Mood</span><div class="hg-ll-moods" role="group" aria-label="Mood, 1 rough to 5 great">' +
        MOOD.map(function (w, i) { return '<button type="button" data-ll-mood="' + (i + 1) + '" aria-label="' + (i + 1) + ', ' + w + '" title="' + w + '">' + (i + 1) + '</button>'; }).join('') +
      '</div></div>' +
      '<div class="hg-ll-row"><span class="hg-ll-k">Sleep</span><div class="hg-ll-sleep"><button type="button" class="hg-ll-step" data-ll-step="-0.5" aria-label="Half an hour less">' + ic.minus + '</button><output data-ll-sleep aria-live="polite">--</output><button type="button" class="hg-ll-step" data-ll-step="0.5" aria-label="Half an hour more">' + ic.plus + '</button></div></div>' +
      '<div class="hg-ll-row hg-ll-hrow"><span class="hg-ll-k">Habits</span><div class="hg-ll-chips">' + habits.map(function (h) { return '<button type="button" class="hg-ll-chip" data-ll-habit="' + esc(h.id) + '">' + ic.check + '<span>' + esc(h.name) + '</span></button>'; }).join('') + '</div></div>' +
      '<div class="hg-ll-foot"><span class="hg-ll-hint" data-ll-hint>1 rough, 5 great</span><a href="#life" class="wlink" data-ll-more>More &rarr;</a></div>';
    try { st.ctx.enhance(st.el); } catch (e) { /* optional */ }
    wire(st); sync(st);
  }
  function sync(st) {
    var p = st.t.props || {}, el = st.el, done = arr(p.habits_done), L = window.HGLife;
    el.querySelectorAll('[data-ll-mood]').forEach(function (b) { b.setAttribute('aria-pressed', String(num(p.mood) === +b.getAttribute('data-ll-mood'))); });
    el.querySelectorAll('[data-ll-habit]').forEach(function (b) { b.setAttribute('aria-pressed', String(done.indexOf(b.getAttribute('data-ll-habit')) >= 0)); });
    var o = el.querySelector('[data-ll-sleep]'); if (o && !st.sleepDirty) { var s = num(p.sleep_hours); o.textContent = s == null ? '--' : s + ' h'; o.classList.toggle('none', s == null); }
    var stt = el.querySelector('[data-ll-state]'), on = L.hasData(p);
    if (stt) { stt.className = 'hg-ll-state' + (on ? ' on' : ''); stt.innerHTML = on ? L.icons.check + 'Logged today' : 'Not logged yet'; }
    var h = el.querySelector('[data-ll-hint]'); if (h) h.textContent = num(p.mood) ? 'Feeling ' + MOOD[num(p.mood) - 1].toLowerCase() + ' today' : '1 rough, 5 great';
  }
  function save(st, set, habitsDone, toggle) {
    var L = window.HGLife, p = st.t.props = st.t.props || {}, before = JSON.parse(JSON.stringify(p));
    if (set) for (var k in set) { if (set[k] === null) delete p[k]; else p[k] = set[k]; }
    if (habitsDone) p.habits_done = habitsDone.slice();
    sync(st);
    var body = { date: st.t.date }; if (set) body.set = set; if (habitsDone) body.habitsDone = habitsDone;
    st.pending++;
    L.log(st.ctx, body, { toggle: toggle }).then(function (t) { st.pending--; if (!st.pending) { st.t = t; sync(st); } },
      function (e) {
        st.pending--;
        st.t.props = before; st.sleepDirty = false; sync(st);
        try { st.ctx.toast("Couldn't save that, so I put it back.", 'bad'); } catch (x) { /* optional */ }
      });
  }
  /* wired once per card element; always acts on the card's current state (el.__ll), so rebuilds never double-fire */
  function wire(st0) {
    var el = st0.el; if (el.__llWired) return; el.__llWired = true;
    el.addEventListener('click', function (e) {
      var st = el.__ll; if (!st || !st.t) return;
      var m = e.target.closest('[data-ll-mood]');
      if (m) { var n = +m.getAttribute('data-ll-mood'); save(st, { mood: num(st.t.props.mood) === n ? null : n }); return; }
      var h = e.target.closest('[data-ll-habit]');
      if (h) { var id = h.getAttribute('data-ll-habit'), list = arr(st.t.props.habits_done).slice(), i = list.indexOf(id); if (i >= 0) list.splice(i, 1); else list.push(id); save(st, null, list, { id: id, on: i < 0 }); return; }
      var mo = e.target.closest('[data-ll-more]');
      if (mo && window.HGLife && window.HGLife.openTab) { e.preventDefault(); window.HGLife.openTab('today'); return; }
      var s = e.target.closest('[data-ll-step]');
      if (s) {
        var cur = st.sleepVal != null && st.sleepDirty ? st.sleepVal : num(st.t.props.sleep_hours);
        var v = Math.max(0, Math.min(24, (cur == null ? 7 : cur) + +s.getAttribute('data-ll-step')));
        st.sleepVal = v; st.sleepDirty = true;
        var o = st.el.querySelector('[data-ll-sleep]'); o.textContent = v + ' h'; o.classList.remove('none');
        clearTimeout(st.sleepT); st.sleepT = setTimeout(function () { st.sleepDirty = false; if (num(st.t.props.sleep_hours) !== v) save(st, { sleep_hours: v }); }, 700);
      }
    });
  }

  var subscribed = false;
  V.lifelog = {
    title: 'Log today',
    widget: true,
    render: function (el, ctx) {
      cards = cards.filter(function (c) { return c.el.isConnected; }); cards.push({ el: el, ctx: ctx });
      if (!subscribed && ctx && ctx.settings && ctx.settings.onChange) {
        subscribed = true;
        ctx.settings.onChange(function (k) { if (!/^(ui\.)?life\.(enabled|checkinOnHome|habits)$/.test(String(k))) return; cards.forEach(function (c) { if (c.el.isConnected) render(c.el, c.ctx); }); });
      }
      render(el, ctx);
    },
    destroy: function () { cards = []; }
  };
})();
