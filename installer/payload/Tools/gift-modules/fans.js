/* PC Manager - Fans & cooling view module. Offline, read-only: never writes fan speeds. */
(function () {
  window.HGViews = window.HGViews || {};

  var ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><path d="M12 10c0-4 1-7 4-7s3 4 0 6.5"/><path d="M14 12c4 0 7 1 7 4s-4 3-6.5 0"/><path d="M12 14c0 4-1 7-4 7s-3-4 0-6.5"/><path d="M10 12c-4 0-7-1-7-4s4-3 6.5 0"/></svg>';

  // Profile picker is hidden until switching is verified safe on this PC (see report).
  var SHOW_PROFILES = false;

  var SV = function (p) { return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>'; };
  var APP_ICONS = {
    fan: SV('<circle cx="12" cy="12" r="2"/><path d="M12 10c0-4 1-7 4-7s3 4 0 6.5"/><path d="M14 12c4 0 7 1 7 4s-4 3-6.5 0"/><path d="M12 14c0 4-1 7-4 7s-3-4 0-6.5"/><path d="M10 12c-4 0-7-1-7-4s4-3 6.5 0"/>'),
    board: SV('<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="8" y="8" width="8" height="8" rx="1"/><path d="M10 2v2M14 2v2M10 20v2M14 20v2M2 10h2M2 14h2M20 10h2M20 14h2"/>'),
    gpu: SV('<rect x="2.5" y="6" width="19" height="11" rx="2"/><circle cx="9" cy="11.5" r="3"/><path d="M15 9.5h3.5M15 13.5h3.5M5 17v2"/>'),
    bios: SV('<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4M7 9l2 2-2 2M11.5 13H15"/>'),
    mouse: SV('<rect x="6.5" y="3" width="11" height="18" rx="5.5"/><path d="M12 7v3"/>'),
    keys: SV('<rect x="2.5" y="7" width="19" height="10" rx="2"/><path d="M6 10.5h.01M9 10.5h.01M12 10.5h.01M15 10.5h.01M18 10.5h.01M7 14h10"/>')
  };
  var APPS = [
    { id: 'fancontrol', ico: 'fan', name: 'FanControl', what: 'The main fan engine. It runs in the background and sets the CPU and case fan speeds. Open it to see every fan and its curve.' },
    { id: 'gigabyte', ico: 'board', name: 'GIGABYTE Control Center', what: 'Gigabyte\'s own app. Its Smart Fan page shows the motherboard fan settings, and it also controls the RGB lights. Keep it installed.' },
    { id: 'nvidia-app', ico: 'gpu', name: 'NVIDIA app', what: 'Shows a GPU performance overlay in games (Alt+R). The graphics card fans always stay on the card\'s own automatic curve.' },
    { id: 'bios', ico: 'bios', name: 'BIOS Smart Fan 6', guide: true, what: 'A guide only. Restart the PC, press Del at boot, then open Smart Fan 6 (F6). Please do not change any other BIOS settings.' },
    { id: 'razer', ico: 'mouse', name: 'Razer Synapse', optional: true, what: 'Lighting and settings for Razer mouse, keyboard and headset. It does not control the PC fans.' },
    { id: 'ghub', ico: 'keys', alt: ['lghub', 'g-hub', 'logitech'], name: 'Logitech G HUB', optional: true, what: 'Lighting and settings for Logitech devices. It does not control the PC fans.' }
  ];

  var timer = null, root = null, appIds = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function num(v) { return (typeof v === 'number' && isFinite(v)) ? v : null; }

  function asArr(x) {
    if (x == null) return [];
    if (Array.isArray(x)) return x;
    if (typeof x === 'object' && Array.isArray(x.value)) return x.value;
    if (typeof x === 'object') return [x];
    return [];
  }
  // Board header "Fan #1" is the CPU fan on this PC (Hari confirmed); others "Fan #2" -> "Fan 2".
  // Board header "Fan #4" is the back case fan. Same defaults as the shared HGFanName helper.
  function isCpuFan(n) { return /^\s*fan\s*#?\s*1\s*$/i.test(String(n || '')); }
  function isBackFan(n) { return /^\s*fan\s*#?\s*4\s*$/i.test(String(n || '')); }
  function fanLabel(n, dflt) {
    var mine = isCpuFan(n) ? 'CPU fan' : isBackFan(n) ? 'Back case fan' : String(n || dflt).replace(/\s*#\s*/, ' ').replace(/\s+/g, ' ').trim();
    return sharedName(n, mine);
  }
  // Shared helper from the page (user-renamable via ui.fanNames); fall back to our own label.
  function sharedName(raw, fallback) {
    try { if (typeof window.HGFanName === 'function') { var x = window.HGFanName(raw); if (x) return String(x); } } catch (e) {}
    return fallback;
  }
  // Graphics card fans: never "GPU GPU Fan 1"; one fan reads "Graphics card fan".
  function gpuFanLabel(n, i, count) {
    var m = /(\d+)\s*$/.exec(String(n || ''));
    var k = m ? m[1] : String(i + 1);
    return sharedName(n || 'GPU Fan ' + k, count > 1 ? 'Graphics card fan ' + k : 'Graphics card fan');
  }

  function fmtTemp(ctx, c) {
    if (c == null || c <= 0) return 'n/a';
    try { if (ctx && typeof ctx.temp === 'function') return ctx.temp(c); } catch (e) {}
    return Math.round(c) + ' °C / ' + Math.round(c * 9 / 5 + 32) + ' °F';
  }

  // Display only: Celsius and Fahrenheit side by side.
  function tempTile(label, c, hot) {
    var ok = c != null && c > 0;
    var lvl = !ok ? '' : (c >= hot ? ' hg-fans-hot' : (c >= hot - 12 ? ' hg-fans-warmish' : ''));
    return '<div class="hg-fans-temp' + lvl + '">' +
      '<span class="hg-fans-k">' + esc(label) + '</span>' +
      (ok ? '<div class="hg-fans-tv"><b>' + Math.round(c) + '</b><span class="hg-fans-u">°C</span>' +
        '<span class="hg-fans-f">' + Math.round(c * 9 / 5 + 32) + ' °F</span></div>'
        : '<div class="hg-fans-tv"><b class="hg-fans-na">n/a</b></div>') +
      '</div>';
  }

  function fanTile(name, rpm, pct, note, maxRpm, hotNow) {
    var stopped = rpm != null && rpm < 1;
    var p = pct != null ? pct : (rpm != null ? rpm / maxRpm * 100 : null);
    if (p != null) p = Math.max(0, Math.min(100, p));
    var state = '', sub = '';
    if (rpm == null) { state = ' hg-fans-idle'; sub = 'No reading'; }
    else if (stopped && hotNow) { state = ' hg-fans-alert'; sub = 'Stopped while hot. Open Diagnostics.'; }
    else if (stopped) { state = ' hg-fans-idle'; sub = note ? 'Resting, quiet mode' : 'Not connected'; }
    else { sub = (p != null ? Math.round(p) + '% of max' : '') + (note ? (p != null ? ', ' : '') + note : ''); }
    return '<div class="hg-fans-fan' + state + '">' +
      '<div class="hg-fans-fanhead"><span class="hg-fans-fname">' + esc(name) + '</span>' +
      (note ? '<span class="hg-fans-pill">Auto</span>' : '') + '</div>' +
      '<div class="hg-fans-rpm"><b>' + (rpm == null || stopped ? '0' : Math.round(rpm).toLocaleString('en-US')) + '</b><span>RPM</span></div>' +
      '<div class="hg-fans-bar"><i style="width:' + (stopped || p == null ? 0 : p.toFixed(1)) + '%"></i></div>' +
      '<div class="hg-fans-fsub">' + esc(sub) + '</div></div>';
  }

  function renderLive(ctx, d) {
    var box = root && root.querySelector('.hg-fans-live');
    if (!box) return;
    if (!d) { box.innerHTML = '<p class="hg-fans-muted">Live readings are not available right now.</p>'; return; }
    if (d.live) d = d.live;
    var cpu = d.cpu || {}, gpu = d.gpu || {}, mb = d.motherboard || {};
    if (Array.isArray(gpu)) gpu = gpu[0] || {};
    var cpuT = num(cpu.packageTemp), gpuT = num(gpu.temp);
    var h = '<div class="hg-fans-temps">' + tempTile('CPU', cpuT, 85) + tempTile('Graphics card', gpuT, 80) + '</div>';
    var tiles = '';
    var cpuHot = cpuT != null && cpuT >= 80, gpuHot = gpuT != null && gpuT >= 75;
    var mbFans = asArr(mb.fans).filter(function (f) { return f && typeof f === 'object'; });
    /* Motherboard headers reading 0 RPM while the CPU is cool are just empty headers: one summary line, not a tile each. */
    var empty = [];
    var list = []; // { order, html }: CPU fan, back case fan, graphics card fan, then the rest
    mbFans.forEach(function (f, i) {
      var rpm = num(f.rpm);
      if (rpm != null && rpm < 1 && !cpuHot) { empty.push(fanLabel(f.name, 'Fan')); return; }
      var o = isCpuFan(f.name) ? 0 : (isBackFan(f.name) ? 1 : 3);
      list.push({ o: o, i: i, html: fanTile(fanLabel(f.name, 'Fan'), rpm, num(f.pct), '', num(f.max) || 2000, cpuHot) });
    });
    var gfl = asArr(gpu.fans);
    var gf = gfl.length ? gfl : (num(gpu.fanRpm) != null ? [{ name: 'GPU Fan', rpm: gpu.fanRpm, pct: gpu.fanPct }] : []);
    gf.forEach(function (f, i) { list.push({ o: 2, i: i, html: fanTile(gpuFanLabel(f && f.name, i, gf.length), num(f && f.rpm), num(f && f.pct), 'automatic', num(f && f.max) || 3300, gpuHot) }); });
    list.sort(function (a, b) { return (a.o - b.o) || (a.i - b.i); });
    list.forEach(function (t) { tiles += t.html; });
    var emptyRow = '';
    if (empty.length) {
      emptyRow = '<div class="hg-fans-emptyrow"><span class="hg-fans-emptyico" aria-hidden="true">' + APP_ICONS.fan + '</span>' +
        '<span><b>' + empty.length + ' fan header' + (empty.length === 1 ? '' : 's') + ' not connected</b>' +
        '<span class="hg-fans-emptysub">' + esc(empty.join(', ')) + '. Nothing is plugged in there, which is normal.</span></span></div>';
    }
    var notes = '';
    if (!mbFans.length) notes += '<p class="hg-fans-note">CPU and case fan speeds are shown inside FanControl (button below).</p>';
    if (!(cpuT > 0)) notes += '<p class="hg-fans-note">CPU temperature needs admin rights to read here; FanControl and Diagnostics show it.</p>';
    box.innerHTML = h + (tiles ? '<div class="hg-fans-grid">' + tiles + '</div>' : '<p class="hg-fans-muted">No fan readings yet.</p>') + emptyRow + notes;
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
    Promise.resolve(p).then(function (r) { if (!ctx.toast) return; if (r && r.ok === false) ctx.toast(r.message || ('Could not open ' + name)); else ctx.toast('Opening ' + name); },
      function () { if (ctx.toast) ctx.toast('Could not open ' + name); });
  }

  function renderApps(ctx) {
    var box = root && root.querySelector('.hg-fans-apps');
    if (!box) return;
    var h = '';
    APPS.forEach(function (a) {
      var found = a.guide ? false : hasApp(a.id, a.alt);
      if (a.optional && found === false) return; // only show Razer / G HUB if present
      h += '<div class="hg-fans-app">' +
        '<span class="hg-fans-mono" aria-hidden="true">' + (APP_ICONS[a.ico] || APP_ICONS.fan) + '</span>' +
        '<div class="hg-fans-appmain"><div class="hg-fans-apphead"><b>' + esc(a.name) + '</b>' +
        '<span class="hg-fans-i" tabindex="0" role="note" aria-label="' + esc(a.what) + '" title="' + esc(a.what) + '">ⓘ</span>' +
        (a.guide ? '<span class="hg-fans-pill">Guide</span>' : '') + '</div>' +
        '<p class="hg-fans-appdesc">' + esc(a.what) + '</p></div>' +
        (a.guide ? '' : (found === false ? '<span class="hg-fans-missing">Not found</span>' :
          '<button class="hg-fans-btn" data-fan-launch="' + esc(found || a.id) + '" data-name="' + esc(a.name) + '">Open</button>')) +
        '</div>';
    });
    box.innerHTML = h;
  }

  HGViews.fans = {
    title: 'Fans & cooling',
    icon: ICON,
    render: function (container, ctx) {
      if (timer) { clearInterval(timer); timer = null; }
      if (root && root.__hgFansClick) root.removeEventListener('click', root.__hgFansClick);
      root = container;
      container.innerHTML =
        '<div class="hg-fans">' +
        '<header class="hg-fans-head"><h1>Fans and cooling</h1><p>Live readings refresh every few seconds. This page only reads; it never changes fan speeds.</p></header>' +
        '<section class="hg-fans-sec"><h2 class="hg-fans-group">Live</h2>' +
        '<div class="hg-fans-card"><div class="hg-fans-live"><p class="hg-fans-muted">Reading sensors...</p></div></div></section>' +
        (SHOW_PROFILES ? '' :
          '<section class="hg-fans-sec"><h2 class="hg-fans-group">Fan mode</h2>' +
          '<div class="hg-fans-card hg-fans-mode"><div><b>Automatic</b><p class="hg-fans-muted">Your fans are managed automatically by FanControl, and the graphics card fans by the card itself. Nothing needs to be done here.</p></div>' +
          '<button class="hg-fans-btn" data-fan-launch="fancontrol" data-name="FanControl">Open FanControl</button></div></section>') +
        '<section class="hg-fans-sec"><h2 class="hg-fans-group">Other apps that control cooling</h2>' +
        '<div class="hg-fans-card hg-fans-flush"><div class="hg-fans-apps"></div></div></section>' +
        '<section class="hg-fans-sec"><h2 class="hg-fans-group">Safety notes</h2>' +
        '<div class="hg-fans-card hg-fans-safety"><ul>' +
        '<li>GPU fans are always automatic.</li>' +
        '<li>If a fan shows 0 RPM while hot, open Diagnostics.</li>' +
        '<li>A graphics card fan at 0 RPM when the PC is cool and idle is normal: the card stops its fans to stay quiet.</li>' +
        '</ul></div></section>' +
        '</div>';
      if (container.__hgFansClick) container.removeEventListener('click', container.__hgFansClick);
      container.__hgFansClick = function (e) {
        var b = e.target.closest ? e.target.closest('[data-fan-launch]') : null;
        if (b) {
          e.preventDefault(); e.stopPropagation();
          if (b.disabled) return;
          b.disabled = true; setTimeout(function () { b.disabled = false; }, 1500);
          launch(ctx, b.getAttribute('data-fan-launch'), b.getAttribute('data-name'));
        }
      };
      container.addEventListener('click', container.__hgFansClick);
      renderApps(ctx);
      if (ctx && ctx.api && ctx.api.get) {
        Promise.resolve(ctx.api.get('/api/apps')).then(function (r) {
          var list = asArr(Array.isArray(r) ? r : (r && (r.apps || r.items)) || []);
          appIds = list.map(function (x) { return typeof x === 'string' ? x : (x && x.id); }).filter(Boolean);
          renderApps(ctx);
        }, function () {});
      }
      poll(ctx);
      timer = setInterval(function () { poll(ctx); }, 3000);
    },
    destroy: function () { if (timer) clearInterval(timer); timer = null; if (root && root.__hgFansClick) root.removeEventListener('click', root.__hgFansClick); root = null; }
  };
})();
