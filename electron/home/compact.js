// Built by Hari - MIT License
// Compact home: live tiles, quick actions, help, settings. Talks only to the app's own /api (X-HG-Token from the page meta).
// Everything shown is set with textContent (no HTML from data). Polling pauses while the window is hidden.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var TOKEN = (document.querySelector('meta[name="hg-token"]') || {}).content || '';
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var cues = window.PCMCues || { play: function () {}, muted: false };
  var S = { settings: {}, hist: { cpu: [], gpu: [] }, gm: { active: false }, busy: false, help: null, bound: false };

  function api(method, path, body) {
    var o = { method: method, headers: { 'X-HG-Token': TOKEN }, cache: 'no-store' };
    if (body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch(path, o).then(function (r) { return r.json().catch(function () { return { ok: false }; }); });
  }
  function setText(id, t) { var e = $(id); if (e && e.textContent !== t) e.textContent = t; }
  function cls(id, c) { var e = $(id); if (e) e.className = c; }
  var n = function (v) { return typeof v === 'number' && isFinite(v); };
  function tone(v, warn, hot) { return !n(v) ? 'mu' : v >= hot ? 'dn' : v >= warn ? 'wn' : 'up'; }

  // ---- sparkline (last 60 readings)
  function spark(id, arr) {
    var p = document.querySelector('#' + id + ' .ln'); if (!p || arr.length < 2) return;
    var d = arr.map(function (v, i) { return (i ? 'L' : 'M') + (i * 100 / 59).toFixed(1) + ',' + (22 - Math.max(0, Math.min(100, v)) * 0.2).toFixed(1); }).join(' ');
    p.setAttribute('d', d);
  }
  function push(a, v) { if (n(v)) { a.push(v); if (a.length > 60) a.shift(); } }

  // ---- greeting: "Good evening, Name" when the app knows a name (typed in Settings, else the Windows account), else just "Good evening"
  function greeting(name) {
    var h = new Date().getHours(), lead = 'Good ' + (h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 18 ? 'afternoon' : 'evening');
    var typed = String((S.settings.ui || {})['ui.greetName'] || '').trim();
    var n = /^(you|)$/i.test(typed) || typed.length > 24 ? String(name || '') : typed;
    return n ? lead + ', ' + n : lead;
  }

  // ---- live tiles
  function paint(h) {
    var cpu = h.cpu || {}, gpu = h.gpu || {}, ram = h.ram || {};
    var tt = function (v) { return n(v) ? v + ' \u00b0C' : ''; };
    var cleanName = function (s, max) { return String(s || '').replace(/\(R\)|\(TM\)|CPU|Processor|NVIDIA GeForce /g, '').replace(/\s+/g, ' ').trim().slice(0, max); };
    setText('title', greeting(h.name));
    setText('cpu-n', n(cpu.loadPct) ? cpu.loadPct + '%' : '\u2014');
    setText('cpu-s', [tt(cpu.tempC), cleanName(cpu.name, 28)].filter(Boolean).join(' \u00b7 ') || 'Waiting for the sensors');
    setText('gpu-n', n(gpu.loadPct) ? gpu.loadPct + '%' : '\u2014');
    setText('gpu-s', gpu.name || n(gpu.tempC) ? [tt(gpu.tempC), cleanName(gpu.name, 22), n(gpu.vramUsedMB) && n(gpu.vramTotalMB) ? (gpu.vramUsedMB / 1024).toFixed(1) + '/' + (gpu.vramTotalMB / 1024).toFixed(0) + ' GB' : ''].filter(Boolean).join(' \u00b7 ') : 'No graphics card found');
    setText('ram-n', n(ram.usedGB) ? ram.usedGB.toFixed(1) + ' GB' : '\u2014');
    setText('ram-s', n(ram.totalGB) ? 'of ' + ram.totalGB.toFixed(0) + ' GB \u00b7 ' + (ram.pct || 0) + '%' : ' ');
    var b = $('ram-b'); if (b) b.style.width = (ram.pct || 0) + '%';
    var a = S.settings.alerts || {}, ct = a.cpuTempC || 86, gt = a.gpuTempC || 84;
    var tone = function (t, lim) { return !n(t) ? '' : t >= lim ? 'bad' : t >= lim - 8 ? 'warn' : ''; };
    var setTone = function (id, v) { var e = $(id); if (!e) return; if (v) e.setAttribute('data-tone', v); else e.removeAttribute('data-tone'); };
    setTone('t-cpu', tone(cpu.tempC, ct)); setTone('t-gpu', tone(gpu.tempC, gt));
    var f = $('fans');
    if (f) {
      var list = h.fans || [];
      f.textContent = '';
      if (!list.length) f.textContent = h.source === 'basic' ? 'Fan readings need the sensors. Start them from the Ready check.' : 'No fan readings yet';
      list.forEach(function (x) { var s = document.createElement('span'); s.textContent = x.name + ' ' + x.rpm + ' rpm'; f.appendChild(s); });
    }
    setText('fan-n', (h.fans || []).length ? h.fans[0].rpm + ' rpm' : '\u2014');
    push(S.hist.cpu, cpu.loadPct); push(S.hist.gpu, gpu.loadPct); spark('cpu-g', S.hist.cpu); spark('gpu-g', S.hist.gpu);
    setText('sub', h.source === 'basic' ? 'Basic readings (sensors are off)' : 'Live from this PC');
    gm(h.gameMode);
  }

  // ---- Game Mode
  function fmtTime(iso) { try { return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); } catch (e) { return ''; } }
  function gm(g) {
    g = g || { active: false }; var was = S.gm.active; S.gm = g;
    var card = $('qa-gm'); if (card) card.classList.toggle('on', !!g.active);
    setText('gm-s', g.active ? 'On' + (g.since ? ' since ' + fmtTime(g.since) : '') : 'Off');
    setText('gm-hint', g.active ? 'Your game has the whole PC.' : 'Gives your game the whole PC.');
    var b = $('gm-btn'); if (b && !S.busy) { b.textContent = g.active ? 'Turn off' : 'Turn on'; b.className = g.active ? 'btn2 lg' : 'btn lg'; }
    if (was !== g.active && S.bound) cues.play(g.active ? 'on' : 'off');
  }
  function toggleGm() {
    if (S.busy) return;
    S.busy = true; var b = $('gm-btn'); b.disabled = true; b.textContent = S.gm.active ? 'Restoring...' : 'Working...';
    setText('gm-note', S.gm.active ? '' : 'If you have browsers open you will be asked once.');
    api('POST', '/api/gamemode', { active: !S.gm.active }).then(function (r) {
      S.busy = false; b.disabled = false;
      setText('gm-note', r && r.message ? r.message : (r && r.ok === false ? 'That did not work.' : ''));
      return api('GET', '/api/gamemode').then(function (g) { gm(g); });
    }, function () { S.busy = false; b.disabled = false; setText('gm-note', 'The app did not answer.'); });
  }

  // ---- ready pill, cleanup, health
  function ready() {
    var pill = function (tone, text) { cls('ready-pill', 'pill lg ' + tone); setText('ready-text', text); };
    api('GET', '/api/ready').then(function (d) {
      var s = d && d.summary;
      if (!s) { pill('warn', 'Reconnecting...'); return; }
      var bad = s.needFix, wait = s.starting;
      pill(bad ? 'bad' : wait ? 'warn' : 'ok', bad ? (bad === 1 ? '1 thing needs a fix' : bad + ' things need a fix') : wait ? 'Almost ready' : 'All systems ready');
    }, function () { pill('warn', 'Reconnecting...'); });
  }
  function cleanup() {
    api('GET', '/api/cleanup').then(function (d) {
      var mb = d && d.totalMB;
      setText('clean-s', n(mb) ? (mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB') + ' can be cleaned' : 'Nothing to clean yet');
    }, function () { setText('clean-s', 'Open Cleanup'); });
  }

  // ---- settings and help
  function loadSettings() {
    return api('GET', '/api/settings').then(function (r) {
      S.settings = (r && r.settings) || {}; var ui = S.settings.ui || {}, a = S.settings.alerts || {};
      var m = ui['ui.muted'] === true; cues.muted = m; var mb = $('mute'); mb.setAttribute('aria-pressed', m ? 'true' : 'false'); mb.title = m ? 'Sounds are muted. Click to turn them on' : 'Sound cues on. Click to mute everything';
      $('p-temps').checked = a.enabled !== false && ui['ui.notify.temps'] !== false;
      $('p-problems').checked = a.enabled !== false && ui['ui.notify.problems'] !== false;
      $('p-update').checked = ui['ui.notify.update'] !== false;
      $('p-cpu').value = a.cpuTempC || 86; $('p-gpu').value = a.gpuTempC || 84; $('p-disk').value = a.diskFreePct || 10;
      $('p-browsers').value = ui['ui.gm.browsers'] === 'close' || ui['ui.gm.browsers'] === 'keep' ? ui['ui.gm.browsers'] : 'ask';
      $('p-discord').value = ui['ui.discordUrl'] || '';
    }).catch(function () {});
  }
  var saveT = 0;
  function save(patch, quiet) {
    clearTimeout(saveT);
    saveT = setTimeout(function () {
      api('POST', '/api/settings', patch).then(function (r) {
        setText('p-msg', r && r.ok ? (quiet ? ' ' : 'Saved.') : (r && r.errors ? r.errors.join(' ') : 'Could not save.'));
        if (r && r.ok) { S.settings = r.settings; if (patch.ui && 'ui.discordUrl' in patch.ui) loadHelp(); }
      });
    }, 350);
  }
  function bindPrefs() {
    var tg = function (id, key, alert) { $(id).addEventListener('change', function () { var p = { ui: {} }; p.ui[key] = this.checked; save(p); }); };
    tg('p-temps', 'ui.notify.temps'); tg('p-problems', 'ui.notify.problems'); tg('p-update', 'ui.notify.update');
    var num = function (id, key) { $(id).addEventListener('change', function () { var v = parseInt(this.value, 10); if (isFinite(v)) { var p = { alerts: {} }; p.alerts[key] = v; save(p); } }); };
    num('p-cpu', 'cpuTempC'); num('p-gpu', 'gpuTempC'); num('p-disk', 'diskFreePct');
    $('p-browsers').addEventListener('change', function () { save({ ui: { 'ui.gm.browsers': this.value } }); });
    $('p-tour').addEventListener('click', function () { if (window.pcm && window.pcm.showTour) window.pcm.showTour(); });
    $('p-discord').addEventListener('change', function () { save({ ui: { 'ui.discordUrl': this.value.trim() } }); });
    $('mute').addEventListener('click', function () {
      var m = !(S.settings.ui && S.settings.ui['ui.muted'] === true);
      S.settings.ui = S.settings.ui || {}; S.settings.ui['ui.muted'] = m; cues.muted = m;
      this.setAttribute('aria-pressed', m ? 'true' : 'false');
      api('POST', '/api/settings', { ui: { 'ui.muted': m } }); if (!m) cues.play('done');
    });
  }
  function loadHelp() {
    api('GET', '/api/help').then(function (h) {
      S.help = h; if (!h || !h.ok) return;
      var ask = h.askHariAI || {};
      $('h-ask').hidden = !ask.available; $('h-get').hidden = !!ask.available;
      if (!ask.available && ask.card) { setText('h-get-t', ask.card.text || ''); S.getUrl = ask.card.url; }
      var d = $('h-discord'); d.hidden = !(h.discord && h.discord.url);
    });
  }
  function openUrl(u) { if (typeof u === 'string' && /^https:\/\//.test(u)) window.open(u, '_blank', 'noopener'); }
  function bindHelp() {
    $('h-report').addEventListener('click', function () { api('GET', '/api/help').then(function (h) { if (h && h.report) openUrl(h.report.url); }); });
    $('h-get-b').addEventListener('click', function () { openUrl(S.getUrl); });
    $('h-discord').addEventListener('click', function () { if (S.help && S.help.discord) openUrl(S.help.discord.url); });
    var send = function () {
      var q = $('h-q').value.trim(); if (!q) return; var a = $('h-ans'); a.hidden = false; a.textContent = 'Asking...';
      api('POST', '/api/help/ask', { question: q }).then(function (r) { a.textContent = r && r.ok ? (r.answer || 'No answer.') : (r && r.message) || 'No answer.'; if (r && r.ok) cues.play('done'); });
    };
    $('h-send').addEventListener('click', send);
    $('h-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') send(); });
  }

  // ---- Set up by Hari: hidden until 5 quick taps on the title
  var taps = [];
  function shbShow(d) {
    $('shb').hidden = !(d && d.unlocked);
    if (!d || !d.unlocked) return;
    setText('shb-note', d.note || (d.hasContent ? '' : 'No note yet. Hari\'s setup adds one here.'));
    var ba = $('shb-ba'); ba.textContent = '';
    ((d.beforeAfter && d.beforeAfter.sections) || []).forEach(function (s) {
      var h = document.createElement('div'); h.className = 'lab'; h.textContent = s.title; ba.appendChild(h);
      var t = document.createElement('table'); t.className = 'ba';
      function row(cells, th) { var tr = document.createElement('tr'); cells.forEach(function (c) { var td = document.createElement(th ? 'th' : 'td'); td.textContent = c; tr.appendChild(td); }); t.appendChild(tr); }
      if (s.rows && s.rows.length) { row(s.columns || [], true); s.rows.forEach(function (r) { row(r, false); }); }
      else { row(['Before', 'After'], true); for (var i = 0; i < Math.max(s.before.length, s.after.length); i++) row([s.before[i] || '', s.after[i] || ''], false); }
      ba.appendChild(t);
    });
    var tb = $('shb-rows'); tb.textContent = '';
    (d.changes || []).forEach(function (c) { var tr = document.createElement('tr'); [c.date, c.area, c.what + (c.where ? ' (' + c.where + ')' : ''), c.undo].forEach(function (x) { var td = document.createElement('td'); td.textContent = x; tr.appendChild(td); }); tb.appendChild(tr); });
  }
  function loadShb() { api('GET', '/api/setupbyhari').then(shbShow); }
  function bindShb() {
    var t = $('title');
    t.addEventListener('click', function () {
      var now = Date.now(); taps = taps.filter(function (x) { return now - x < 2500; }); taps.push(now);
      if (taps.length >= 5) { taps = []; api('POST', '/api/setupbyhari/unlock', {}).then(function () { cues.play('done'); loadShb(); }); }
    });
    $('shb-lock').addEventListener('click', function () { api('POST', '/api/setupbyhari/unlock', { unlocked: false }).then(loadShb); });
  }

  // ---- settings behind the gear, help behind "Get help"
  function bindChrome() {
    var flip = function (btnId, boxId, on) { var b = $(btnId), x = $(boxId); if (!b || !x) return; var open = on === undefined ? x.hidden : on; x.hidden = !open; b.setAttribute('aria-expanded', open ? 'true' : 'false'); if (open && boxId === 'prefs') x.scrollIntoView({ block: 'nearest' }); };
    $('gear').addEventListener('click', function () { flip('gear', 'prefs'); });
    $('h-toggle').addEventListener('click', function () { flip('h-toggle', 'h-more'); });
    $('h-orb').addEventListener('click', function () { flip('h-toggle', 'h-more', true); var q = $('h-q'); if (q && !$('h-ask').hidden) q.focus(); });
  }

  // ---- window navigation: "Full dashboard" and the quick links resize the window through the preload bridge
  function bindNav() {
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href^="/"]'); if (!a) return;
      var href = a.getAttribute('href');
      if (window.pcm && window.pcm.openFull) { e.preventDefault(); window.pcm.openFull(href); }
    });
    // the button names the action it will do ("Switch to dark"), not the current state
    function themeLabel() { var d = document.documentElement.getAttribute('data-theme') === 'dark', t = d ? 'Switch to light' : 'Switch to dark', b = $('theme'); b.title = t; b.setAttribute('aria-label', t); var sr = b.querySelector('.sr'); if (sr) sr.textContent = t; }
    themeLabel();
    $('theme').addEventListener('click', function () {
      var r = document.documentElement, dark = r.getAttribute('data-theme') === 'dark', nx = dark ? 'light' : 'dark';
      r.setAttribute('data-theme', nx); try { localStorage.setItem('hg-theme-v2', nx); localStorage.setItem('hg-theme-picked', '1'); } catch (e) { /* private mode */ }
      themeLabel();
    });
  }

  // ---- polling (2 s while visible)
  var timer = 0;
  function tick() { if (document.hidden) return; api('GET', '/api/home').then(function (h) { if (h && h.ok) paint(h); }); }
  function start() { if (!timer) { tick(); timer = setInterval(tick, 2000); } }
  function stop() { clearInterval(timer); timer = 0; }
  document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); else start(); });

  $('gm-btn').addEventListener('click', toggleGm);
  bindChrome();
  bindPrefs(); bindHelp(); bindShb(); bindNav();
  loadSettings().then(function () { S.bound = true; });
  loadHelp(); loadShb(); ready(); cleanup(); setInterval(function () { if (!document.hidden) ready(); }, 30000);
  start();
  if (reduce) document.documentElement.setAttribute('data-reduce-motion', '1');
})();
