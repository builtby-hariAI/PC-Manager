/* PC Manager - Fans & cooling view module. Offline, read-only: never writes fan speeds. */
(function () {
  window.HGViews = window.HGViews || {};

  var ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><path d="M12 10c0-4 1-7 4-7s3 4 0 6.5"/><path d="M14 12c4 0 7 1 7 4s-4 3-6.5 0"/><path d="M12 14c0 4-1 7-4 7s-3-4 0-6.5"/><path d="M10 12c-4 0-7-1-7-4s4-3 6.5 0"/></svg>';

  // Profile picker is hidden until switching is verified safe on this PC (see report).
  var SHOW_PROFILES = false;

  var APPS = [
    { id: 'fancontrol', name: 'FanControl', what: 'The main fan engine. It runs in the background and sets the CPU and case fan speeds. Open it to see every fan and its curve.' },
    { id: 'gigabyte', name: 'GIGABYTE Control Center', what: 'Gigabyte\'s own app. Its Smart Fan page shows the motherboard fan settings, and it also controls the RGB lights. Keep it installed.' },
    { id: 'nvidia-app', name: 'NVIDIA app', what: 'Shows a GPU performance overlay in games (Alt+R). The graphics card fans always stay on the card\'s own automatic curve.' },
    { id: 'bios', name: 'BIOS Smart Fan 6', guide: true, what: 'A guide only. Restart the PC, press Del at boot, then open Smart Fan 6 (F6). Please do not change any other BIOS settings.' },
    { id: 'razer', name: 'Razer Synapse', optional: true, what: 'Lighting and settings for Razer mouse, keyboard and headset. It does not control the PC fans.' },
    { id: 'ghub', alt: ['lghub', 'g-hub', 'logitech'], name: 'Logitech G HUB', optional: true, what: 'Lighting and settings for Logitech devices. It does not control the PC fans.' }
  ];

  var timer = null, root = null, appIds = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function num(v) { return (typeof v === 'number' && isFinite(v)) ? v : null; }

  function fmtTemp(ctx, c) {
    if (c == null || c <= 0) return 'n/a';
    try { if (ctx && typeof ctx.temp === 'function') return ctx.temp(c); } catch (e) {}
    return Math.round(c) + ' °C';
  }

  function fanRow(name, rpm, pct, note) {
    var stopped = rpm != null && rpm < 1;
    return '<div class="hg-fans-row' + (stopped ? ' hg-fans-warn' : '') + '">' +
      '<span class="hg-fans-name">' + esc(name) + '</span>' +
      '<span class="hg-fans-val">' + (rpm == null ? 'n/a' : Math.round(rpm) + ' RPM') + '</span>' +
      '<span class="hg-fans-sub">' + (pct == null ? '' : Math.round(pct) + '%') + (note ? ' ' + esc(note) : '') + '</span></div>';
  }

  function renderLive(ctx, d) {
    var box = root && root.querySelector('.hg-fans-live');
    if (!box) return;
    if (!d) { box.innerHTML = '<p class="hg-fans-muted">Live readings are not available right now.</p>'; return; }
    if (d.live) d = d.live;
    var cpu = d.cpu || {}, gpu = d.gpu || {}, mb = d.motherboard || {};
    var h = '<div class="hg-fans-temps">' +
      '<div class="hg-fans-tile"><span>CPU</span><b>' + esc(fmtTemp(ctx, num(cpu.packageTemp))) + '</b></div>' +
      '<div class="hg-fans-tile"><span>Graphics card</span><b>' + esc(fmtTemp(ctx, num(gpu.temp))) + '</b></div></div>';
    var rows = '';
    (mb.fans || []).forEach(function (f) { rows += fanRow(f.name || 'Fan', num(f.rpm), num(f.pct), ''); });
    var gf = (gpu.fans && gpu.fans.length) ? gpu.fans : (num(gpu.fanRpm) != null ? [{ name: 'GPU Fan', rpm: gpu.fanRpm, pct: gpu.fanPct }] : []);
    gf.forEach(function (f) { rows += fanRow(f.name || 'GPU Fan', num(f.rpm), num(f.pct), '(automatic)'); });
    if (!rows) rows = '<p class="hg-fans-muted">No fan readings yet.</p>';
    if (!(mb.fans || []).length) rows += '<p class="hg-fans-muted">CPU and case fan speeds are shown inside FanControl (button below).</p>';
    if (!(num(cpu.packageTemp) > 0)) rows += '<p class="hg-fans-muted">CPU temperature needs admin rights to read here; FanControl and Diagnostics show it.</p>';
    box.innerHTML = h + '<div class="hg-fans-list">' + rows + '</div>';
  }

  function poll(ctx) {
    if (!ctx || !ctx.api || !ctx.api.get) return renderLive(ctx, null);
    Promise.resolve(ctx.api.get('/api/sensors')).then(function (d) { renderLive(ctx, d); }, function () { renderLive(ctx, null); });
  }

  function hasApp(id, alt) {
    if (!appIds) return null; // unknown yet
    var ids = [id].concat(alt || []);
    return ids.some(function (x) { return appIds.indexOf(x) >= 0; }) ? ids.filter(function (x) { return appIds.indexOf(x) >= 0; })[0] : false;
  }

  function launch(ctx, id, name) {
    var p = ctx && ctx.api && ctx.api.post ? ctx.api.post('/api/launch', { id: id }) : Promise.reject();
    Promise.resolve(p).then(function () { if (ctx.toast) ctx.toast('Opening ' + name); },
      function () { if (ctx.toast) ctx.toast('Could not open ' + name); });
  }

  function renderApps(ctx) {
    var box = root && root.querySelector('.hg-fans-apps');
    if (!box) return;
    var h = '';
    APPS.forEach(function (a) {
      var found = a.guide ? false : hasApp(a.id, a.alt);
      if (a.optional && found === false) return; // only show Razer / G HUB if present
      h += '<div class="hg-fans-app"><div class="hg-fans-apphead"><b>' + esc(a.name) + '</b>' +
        '<span class="hg-fans-i" tabindex="0" title="' + esc(a.what) + '">ⓘ</span></div>' +
        '<p class="hg-fans-muted">' + esc(a.what) + '</p>' +
        (a.guide ? '' : (found === false ? '<span class="hg-fans-muted">Not found on this PC</span>' :
          '<button class="hg-fans-btn" data-launch="' + esc(found || a.id) + '" data-name="' + esc(a.name) + '">Open</button>')) +
        '</div>';
    });
    box.innerHTML = h;
  }

  HGViews.fans = {
    title: 'Fans & cooling',
    icon: ICON,
    render: function (container, ctx) {
      root = container;
      container.innerHTML =
        '<div class="hg-fans">' +
        '<section class="hg-fans-card"><h2>Live fans and temperatures</h2><div class="hg-fans-live"><p class="hg-fans-muted">Reading sensors...</p></div></section>' +
        (SHOW_PROFILES ? '' :
          '<section class="hg-fans-card"><h2>Fan mode</h2><p>Your fans are managed automatically by FanControl, and the graphics card fans by the card itself. Nothing needs to be done here.</p>' +
          '<button class="hg-fans-btn hg-fans-primary" data-launch="fancontrol" data-name="FanControl">Advanced: open FanControl</button></section>') +
        '<section class="hg-fans-card hg-fans-safety"><h2>Safety notes</h2><ul>' +
        '<li>GPU fans are always automatic.</li>' +
        '<li>If a fan shows 0 RPM while hot, open Diagnostics.</li>' +
        '<li>A graphics card fan at 0 RPM when the PC is cool and idle is normal: the card stops its fans to stay quiet.</li>' +
        '</ul></section>' +
        '<section class="hg-fans-card"><h2>Other apps that control cooling</h2><div class="hg-fans-apps"></div></section>' +
        '</div>';
      container.addEventListener('click', function (e) {
        var b = e.target.closest ? e.target.closest('[data-launch]') : null;
        if (b) launch(ctx, b.getAttribute('data-launch'), b.getAttribute('data-name'));
      });
      renderApps(ctx);
      if (ctx && ctx.api && ctx.api.get) {
        Promise.resolve(ctx.api.get('/api/apps')).then(function (r) {
          var list = Array.isArray(r) ? r : (r && (r.apps || r.items)) || [];
          appIds = list.map(function (x) { return typeof x === 'string' ? x : (x && x.id); }).filter(Boolean);
          renderApps(ctx);
        }, function () {});
      }
      poll(ctx);
      timer = setInterval(function () { poll(ctx); }, 3000);
    },
    destroy: function () { if (timer) clearInterval(timer); timer = null; root = null; }
  };
})();
