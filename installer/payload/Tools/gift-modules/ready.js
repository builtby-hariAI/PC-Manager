/* PC Manager: Care > Ready check ("Is everything ready?"). One row per part of {{AI_NAME_JS}} with a status dot,
   a plain explanation (i), and a Fix button. Data: GET /api/ready (ready-server-snippet.ps1, cached 10 s on the helper).
   Live: refreshes every 5 s while the page is visible. Never fixes anything by itself.
   Home hook: window.HGReady.mountPill(el, ctx) draws a small "All systems ready" / "2 things need a fix" pill.
   Class prefix: hg-rd- */
(function () {
  'use strict';
  var V = window.HGViews = window.HGViews || {};
  var CACHE_KEY = 'hg-ready-last';
  var instances = [];
  var LABEL = { ready: 'Ready', starting: 'Starting', missing: 'Missing', off: 'Off', error: 'Needs a look' };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function readCache() { try { var j = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); return j && j.rows ? j : null; } catch (e) { return null; } }
  function writeCache(d) { try { localStorage.setItem(CACHE_KEY, JSON.stringify(d)); } catch (e) { } }
  function getReady(ctx) { return ctx.api.get('/api/ready').then(function (d) { if (d && d.rows && d.rows.length) writeCache(d); return d; }); }

  function summaryText(d) {
    var s = d && d.summary; if (!s || !s.total) return { tone: 'wait', text: 'Checking everything...' };
    if (s.needFix) return { tone: 'bad', text: s.needFix === 1 ? '1 thing needs a fix' : s.needFix + ' things need a fix' };
    if (s.starting) return { tone: 'wait', text: s.starting === 1 ? 'Almost ready, 1 part is starting' : 'Almost ready, ' + s.starting + ' parts are starting' };
    return { tone: 'ok', text: "Everything's ready" };
  }
  function ago(sec) { if (sec == null) return ''; if (sec < 5) return 'just now'; if (sec < 60) return sec + ' s ago'; return Math.round(sec / 60) + ' min ago'; }

  function render(el, ctx) {
    el.classList.add('hg-rd');
    var st = { el: el, ctx: ctx, rows: {}, open: {}, timer: null, busy: false, data: readCache(), checkTries: 0 };
    el.innerHTML =
      '<div class="hg-rd-head">' +
        '<div><h2 class="hg-rd-title">Is everything ready?</h2>' +
        '<p class="hg-rd-lede">Every part of {{AI_NAME_JS}}, checked on this PC. Nothing gets fixed without you pressing a button.</p></div>' +
        '<button type="button" class="act hg-rd-again">Check again</button>' +
      '</div>' +
      '<div class="hg-rd-sum" role="status" aria-live="polite"><span class="hg-rd-dot"></span><b class="hg-rd-sumtext"></b><span class="hg-rd-sumsub"></span></div>' +
      '<ul class="hg-rd-list" aria-label="Parts"></ul>' +
      '<p class="hg-rd-foot">Off means it sleeps until it is needed. Missing parts that are still being built tonight will turn green by themselves.</p>';
    el.querySelector('.hg-rd-again').addEventListener('click', function () { refresh(st, true); });
    el.querySelector('.hg-rd-list').addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b) return;
      var li = b.closest('li'); var id = li && li.getAttribute('data-id'); if (!id) return;
      if (b.classList.contains('hg-rd-i')) { st.open[id] = !st.open[id]; paintRow(st, li, st.rows[id]); return; }
      if (b.classList.contains('hg-rd-fix')) doFix(st, st.rows[id], b);
    });
    if (st.data) paint(st);
    else el.querySelector('.hg-rd-sumtext').textContent = ctx.online === false ? 'Open the app from the desktop icon to run the check.' : 'Checking everything...';
    refresh(st);
    st.timer = setInterval(function () { if (visible(st)) refresh(st); }, 5000);
    var onShow = function () { if (visible(st)) refresh(st); };
    var onHash = function () { setTimeout(onShow, 60); };
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('hashchange', onHash);
    st.off = function () { clearInterval(st.timer); clearTimeout(st.checkT); document.removeEventListener('visibilitychange', onShow); window.removeEventListener('hashchange', onHash); };
    instances.push(st);
    el.__rd = st;
  }
  function visible(st) {
    if (!st.el.isConnected) { if (st.off) st.off(); return false; }
    if (document.hidden) return false;
    var v = st.el.closest('.view'); return !v || v.classList.contains('active');
  }
  function refresh(st, manual) {
    if (st.busy || st.ctx.online === false) return;
    st.busy = true;
    if (manual) st.el.querySelector('.hg-rd-again').disabled = true;
    getReady(st.ctx).then(function (d) {
      st.busy = false; st.data = d; st.el.classList.remove('hg-rd-stale'); paint(st);
      /* first check still running on the app: poll quickly, but give up after about 10 tries (the 5 s timer carries on) */
      if (d.checking && !(d.rows && d.rows.length) && st.checkTries < 10) { st.checkTries++; clearTimeout(st.checkT); st.checkT = setTimeout(function () { refresh(st); }, 1200); }
      else st.checkTries = 0;
    }, function () {
      st.busy = false;
      var sum = st.el.querySelector('.hg-rd-sum');
      if (st.data && st.data.rows && st.data.rows.length) {
        st.el.classList.add('hg-rd-stale');
        sum.className = 'hg-rd-sum hg-rd-wait';
        st.el.querySelector('.hg-rd-sumtext').textContent = "Can't reach the app, showing the last check";
        st.el.querySelector('.hg-rd-sumsub').textContent = 'It reconnects by itself, usually in a few seconds.';
      } else {
        sum.className = 'hg-rd-sum hg-rd-wait';
        st.el.querySelector('.hg-rd-sumtext').textContent = "The app is restarting, the check fills in when it's back.";
      }
    }).then(function () { if (manual) setTimeout(function () { var b = st.el.querySelector('.hg-rd-again'); if (b) b.disabled = false; }, 800); });
  }
  function paint(st) {
    var d = st.data, s = summaryText(d), sum = st.el.querySelector('.hg-rd-sum');
    sum.className = 'hg-rd-sum hg-rd-' + s.tone;
    st.el.querySelector('.hg-rd-sumtext').textContent = s.text;
    var sub = [];
    if (d.summary && d.summary.total) sub.push(d.summary.ready + ' of ' + d.summary.total + ' ready');
    if (d.summary && d.summary.off) sub.push(d.summary.off + ' off');
    if (d.ageSec != null) sub.push('checked ' + ago(d.ageSec));
    st.el.querySelector('.hg-rd-sumsub').textContent = sub.join(' · ');
    var ul = st.el.querySelector('.hg-rd-list'), seen = {};
    (d.rows || []).forEach(function (r, i) {
      seen[r.id] = 1;
      var li = ul.querySelector('li[data-id="' + r.id + '"]');
      if (!li) { li = document.createElement('li'); li.setAttribute('data-id', r.id); li.className = 'hg-rd-row'; }
      if (ul.children[i] !== li) ul.insertBefore(li, ul.children[i] || null);
      var key = JSON.stringify(r) + '|' + !!st.open[r.id];
      if (li.__key !== key) { st.rows[r.id] = r; paintRow(st, li, r); }
    });
    Array.prototype.slice.call(ul.children).forEach(function (li) { if (!seen[li.getAttribute('data-id')]) li.remove(); });
  }
  function paintRow(st, li, r) {
    var open = !!st.open[r.id], f = r.fix, fixHtml = '';
    if (f && f.action === 'hari') fixHtml = '<span class="hg-rd-hari" title="' + esc(f.step || '') + '">Needs Hari</span>';
    else if (f) fixHtml = '<button type="button" class="act hg-rd-fix' + (r.state === 'ready' ? '' : ' primary') + '">' + esc(f.label) + '</button>';
    li.className = 'hg-rd-row hg-rd-s-' + r.state;
    li.innerHTML =
      '<span class="hg-rd-dot" aria-hidden="true"></span>' +
      '<div class="hg-rd-main">' +
        '<div class="hg-rd-name">' + esc(r.name) +
          ' <button type="button" class="hg-rd-i" aria-expanded="' + open + '" aria-label="What is ' + esc(r.name) + '?">i</button></div>' +
        '<div class="hg-rd-detail">' + esc(r.detail) + '</div>' +
        (open ? '<div class="hg-rd-info">' + esc(r.info) + (f && f.action === 'hari' && f.step ? '<div class="hg-rd-step"><b>For Hari:</b> ' + esc(f.step) + '</div>' : '') + '</div>' : '') +
      '</div>' +
      '<span class="hg-rd-state">' + esc(LABEL[r.state] || r.state) + '</span>' +
      '<div class="hg-rd-act">' + fixHtml + '</div>';
    li.__key = JSON.stringify(r) + '|' + open;
  }
  function doFix(st, r, btn) {
    var a = String((r.fix && r.fix.action) || ''), ctx = st.ctx, p;
    var i = a.indexOf(':'), kind = i < 0 ? a : a.slice(0, i), id = i < 0 ? '' : a.slice(i + 1);
    if (kind === 'go' && /^#[a-z0-9-]+$/.test(id)) { location.hash = id; return; }
    var go;
    if (kind === 'launch' && /^[a-z0-9-]+$/.test(id)) go = function () { return ctx.launch(id); };
    else if (kind === 'fix' && /^[a-z-]+$/.test(id)) go = function () { return ctx.api.post('/api/ready/fix', { id: id }); };
    else return;
    btn.disabled = true;
    p = Promise.resolve().then(go);
    p.then(function (res) {
      ctx.toast((res && res.message) || 'Done.', res && res.ok === false ? 'bad' : undefined);
    }, function () { ctx.toast("Couldn't reach the app. It's probably restarting, try again in a few seconds.", 'bad'); })
     .then(function () { setTimeout(function () { btn.disabled = false; refresh(st); }, 1500); });
  }

  V.ready = {
    title: 'Ready check',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3 8-8"/><path d="M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/></svg>',
    render: render,
    destroy: function () { instances.forEach(function (s) { if (s.off) s.off(); }); instances = []; }
  };

  /* Home hook: a small pill. Clicking it opens the Ready check. Refreshes every 30 s while Home is visible. */
  window.HGReady = {
    summary: function (ctx) { return getReady(ctx || window.HGctx).then(summaryText); },
    mountPill: function (el, ctx) {
      ctx = ctx || window.HGctx; if (!el || !ctx) return;
      var a = document.createElement('a'); a.href = '#ready'; a.className = 'hg-rd-pill hg-rd-wait';
      a.innerHTML = '<span class="hg-rd-dot" aria-hidden="true"></span><span class="hg-rd-pilltext">Checking...</span>';
      el.appendChild(a);
      function show(d) { var s = summaryText(d); a.className = 'hg-rd-pill hg-rd-' + s.tone; a.querySelector('.hg-rd-pilltext').textContent = s.tone === 'ok' ? 'All systems ready' : s.text; }
      var c = readCache(); if (c) show(c);
      function lost() { a.className = 'hg-rd-pill hg-rd-wait'; a.querySelector('.hg-rd-pilltext').textContent = 'Reconnecting...'; clearTimeout(rt); rt = setTimeout(tick, 8000); }
      var rt = 0;
      function tick() { if (!a.isConnected) { clearInterval(t); clearTimeout(rt); return; } if (document.hidden || ctx.online === false) return; getReady(ctx).then(show, lost); }
      var t = setInterval(tick, 30000); tick();
    }
  };
})();
