// Built by Hari - MIT License
// "Turn on detailed sensors" card on the compact home. All decisions (when to show, what state the flow is in) come from GET /api/sensors/setup;
// this file only draws them. Text is set with textContent. The button posts {action:'install'|'remove'|'dismiss'} and the card then polls.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var card = $('sc');
  if (!card) return;
  var TOKEN = (document.querySelector('meta[name="hg-token"]') || {}).content || '';
  function api(method, path, body) {
    var o = { method: method, headers: { 'X-HG-Token': TOKEN }, cache: 'no-store' };
    if (body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch(path, o).then(function (r) { return r.json().catch(function () { return { ok: false }; }); }, function () { return { ok: false }; });
  }
  var timer = 0, last = '';
  function show(id, on) { var e = $(id); if (e) e.hidden = !on; }
  function text(id, t) { var e = $(id); if (e && e.textContent !== t) e.textContent = t; }

  function paint(d) {
    var mode = d && d.ok ? d.mode : null;
    card.hidden = !mode;
    if (!mode) return;
    var offer = mode === 'offer', prog = mode === 'progress', res = mode === 'result', inst = mode === 'installed';
    text('sc-title', offer ? 'Turn on detailed sensors (needs admin once)' : prog ? 'Turning on detailed sensors' : inst ? 'Detailed sensors are on' : 'Detailed sensors');
    show('sc-info', offer);
    show('sc-on', offer);
    show('sc-undo', inst || (res && d.taskInstalled));
    show('sc-ok', res);
    show('sc-retry', res && d.state !== 'done' && d.state !== 'removed' && !d.taskInstalled);
    text('sc-msg', prog || res ? d.message : inst ? 'They run only while this window is open. CPU temperature, fans and power come from them.' : '');
    show('sc-msg', prog || res || inst);
    card.setAttribute('aria-busy', prog ? 'true' : 'false');
    $('sc-on').disabled = prog;
    $('sc-undo').disabled = prog;
    var key = mode + d.state;
    if (key !== last) { last = key; if (res) { var m = $('sc-msg'); if (m) m.focus(); } }
  }

  function poll() {
    if (document.hidden) return Promise.resolve();
    return api('GET', '/api/sensors/setup').then(function (d) { paint(d); schedule(d); return d; });
  }
  function schedule(d) {
    clearTimeout(timer);
    var fast = d && d.ok && d.busy;
    timer = setTimeout(poll, fast ? 1500 : 10000);
  }
  function act(action) {
    return api('POST', '/api/sensors/setup', { action: action }).then(function (d) {
      if (d && d.mode !== undefined) paint(d);
      return poll().then(function () { if (d && d.ok === false && d.message) { text('sc-msg', d.message); show('sc-msg', true); } });
    });
  }

  $('sc-on').addEventListener('click', function () { act('install'); });
  $('sc-retry').addEventListener('click', function () { act('install'); });
  $('sc-undo').addEventListener('click', function () { act('remove'); });
  $('sc-ok').addEventListener('click', function () { act('dismiss'); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
  poll();
})();
