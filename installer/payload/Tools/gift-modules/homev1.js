/* PC Manager: Home (greeting layout) and the Game Mode page, Hari Signature v1.
   window.HGHomeV1 = { mountHome(el, ctx), mountGameMode(el, ctx), greet(), ...pure helpers }.
   Pure helpers (greeting, cleanName, tiles, linePoints, gmSummary, fixes...) have no DOM, so Node can test them (require()).
   Only real readings are shown: every number comes from the app's own status, sensors, Game Mode and clean-up routes.
   Where something is missing the card says so in one friendly line; nothing here is sample data.
   Looks: classes from /theme/components.css (scoped under .v1) and homev1.css; colours, sizes and motion are all tokens. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HGHomeV1 = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var OWNER = '{{OWNER_NAME_JS}}';
  var GENERIC = /^(you|user|users|admin|administrator|owner|guest|default|defaultuser|pc|home|player|gamer|student|public|temp)$/i;

  /* ---------------- pure helpers ---------------- */
  var isNum = function (v) { return typeof v === 'number' && isFinite(v); };
  var num = function (v) { return v == null || v === '' || isNaN(+v) ? null : +v; };

  // A name worth greeting: 1 to 24 characters, has a letter, not a placeholder or a generic account name. '' means "unknown".
  function cleanName(n) {
    n = String(n == null ? '' : n).replace(/[\u0000-\u001f<>&"]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
    if (!n || /^\{\{/.test(n) || GENERIC.test(n) || (n.match(/[A-Za-zÀ-ɏ]/g) || []).length < 2) return '';
    return n;
  }
  // The first name the app knows: the one typed in Settings, else the Windows account name, else the build's owner (never the placeholder).
  function pickName(custom, osName, owner) {
    var os = cleanName(osName);
    if (os && os === os.toLowerCase()) os = os.charAt(0).toUpperCase() + os.slice(1);   // account names are often all lower case
    return cleanName(custom) || os || cleanName(owner);
  }
  function partOfDay(date) {
    var h = (date instanceof Date && !isNaN(date.getTime()) ? date : new Date()).getHours();
    return h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 18 ? 'afternoon' : 'evening';
  }
  // "Good evening, Name" or just "Good evening" when no name is known. Never a placeholder, never a hard-coded person.
  function greeting(date, name) {
    var lead = 'Good ' + partOfDay(date), n = cleanName(name);
    return { lead: lead, name: n, text: n ? lead + ', ' + n : lead };
  }

  var round = function (v) { return Math.round(v); };
  var tempText = function (c, f) { return c == null ? '' : f ? round(c * 9 / 5 + 32) + ' °F' : round(c) + ' °C'; };
  var gb1 = function (v) { return (Math.round(v * 10) / 10).toFixed(1); };
  function shortName(s, max) {
    return String(s || '').replace(/\((R|TM)\)/g, '').replace(/\b(CPU|Processor|NVIDIA|GeForce|AMD|Radeon Graphics)\b/g, '').replace(/\s+/g, ' ').trim().slice(0, max || 30);
  }
  var validT = function (v) { v = num(v); return v != null && v > 0 && v < 130 ? v : null; };

  // Main drive: the games drive (G:) when there is one, else C:, else the first with a size.
  function mainDrive(drives) {
    var ds = (drives || []).filter(function (d) { return d && num(d.totalGB) > 0 && num(d.freeGB) != null; });
    var by = function (re) { return ds.filter(function (d) { return re.test(String(d.letter || '')); })[0]; };
    var main = by(/^g/i) || by(/^c/i) || ds[0] || null, c = by(/^c/i);
    return { main: main, other: main && c && main !== c ? c : null };
  }
  var letterOf = function (d) { return String(d.letter || '').replace(/[^A-Za-z]/g, '').toUpperCase(); };

  // The four tiles. stat = /api/status, sens = /api/sensors (either may be null). hist = { cpu:[], gpu:[] } of load readings.
  // Each tile: { id, icon, label, num, unit, sub, spark|bar, tone }. Missing data gives a friendly line instead of a number.
  function tiles(stat, sens, hist, opts) {
    stat = stat || {}; sens = sens || {}; hist = hist || {}; opts = opts || {};
    var f = !!opts.fahrenheit, out = [];
    var c = sens.cpu || {}, sc = stat.cpu || {};
    var cLoad = num(c.load != null ? c.load : sc.loadPct), cT = validT(c.packageTemp) != null ? validT(c.packageTemp) : validT(sc.tempC), cN = shortName(c.name || sc.name);
    var cSub = [cN, tempText(cT, f)].filter(Boolean).join(' · ');
    out.push({ id: 'cpu', icon: 'chip', label: 'Processor', num: cLoad == null ? '\u2014' : round(cLoad) + '%', unit: '', sub: cSub || 'Waiting for the sensors', spark: hist.cpu || [], max: 100, tone: cT != null && cT >= 90 ? 'bad' : cT != null && cT >= 80 ? 'warn' : '' });
    var g = sens.gpu || {}, sg = stat.gpu || {};
    var gLoad = num(g.load != null ? g.load : (sg.utilPct != null && sg.utilPct >= 0 ? sg.utilPct : null)), gT = validT(g.temp) != null ? validT(g.temp) : validT(sg.tempC), gN = shortName(g.name || sg.name, 24);
    var vu = num(g.vramUsedMB != null ? g.vramUsedMB : sg.vramUsedMB), vt = num(g.vramTotalMB != null ? g.vramTotalMB : sg.vramTotalMB);
    var hasG = gLoad != null || gT != null || !!gN;
    var gSub = hasG ? [gN, tempText(gT, f), vu != null && vt ? gb1(vu / 1024) + ' of ' + round(vt / 1024) + ' GB memory' : ''].filter(Boolean).join(' · ') : 'No graphics card found';
    out.push({ id: 'gpu', icon: 'monitor', label: 'Graphics', num: gLoad == null ? '\u2014' : round(gLoad) + '%', unit: '', sub: gSub, spark: hist.gpu || [], max: 100, tone: gT != null && gT >= 87 ? 'bad' : gT != null && gT >= 80 ? 'warn' : '' });
    var r = sens.ram || {}, sr = stat.ram || {};
    var ru = num(r.usedGB != null ? r.usedGB : sr.usedGB), rt = num(r.totalGB != null ? r.totalGB : sr.totalGB);
    var rp = ru != null && rt ? Math.round(100 * ru / rt) : null;
    out.push({ id: 'ram', icon: 'ram', label: 'Memory', num: ru == null ? '\u2014' : gb1(ru), unit: rt ? 'of ' + round(rt) + ' GB' : '', sub: rp == null ? 'Not available yet' : rp + '% in use', bar: rp, tone: rp != null && rp > 90 ? 'warn' : '' });
    var dd = mainDrive(stat.drives && stat.drives.length ? stat.drives : sens.drives), m = dd.main;
    if (m) {
      var used = Math.round(100 * (m.totalGB - m.freeGB) / m.totalGB), name = (m.label ? m.label + ' ' : '') + '(' + letterOf(m) + ':)';
      out.push({ id: 'disk', icon: 'disk', label: 'Storage', num: String(round(m.freeGB)), unit: 'GB free', sub: name + (dd.other ? ' · C: has ' + round(dd.other.freeGB) + ' GB' : ''), bar: used, tone: m.freeGB / m.totalGB < 0.1 ? 'warn' : 'ok' });
    } else out.push({ id: 'disk', icon: 'disk', label: 'Storage', num: '\u2014', unit: '', sub: 'No drives found yet', bar: null, tone: '' });
    return out;
  }

  // Points for a line (and its soft fill) inside a w x h box. Returns { pts:[[x,y]...], line, area } or null for fewer than 2 readings.
  function linePoints(series, o) {
    o = o || {};
    var D = (series || []).filter(isNum);
    if (D.length < 2) return null;
    var W = o.w || 100, H = o.h || 28, L = o.l == null ? 2 : o.l, R = o.r == null ? 2 : o.r, T = o.t == null ? 3 : o.t, B = o.b == null ? 2 : o.b;
    var mx = o.max || Math.max.apply(null, D) * 1.15 || 1, last = D.length - 1;
    var x = function (i) { return L + i * (W - L - R) / last; }, y = function (v) { return T + (1 - Math.max(0, Math.min(1, v / mx))) * (H - T - B); };
    var pts = D.map(function (v, i) { return [+x(i).toFixed(1), +y(v).toFixed(1)]; });
    var line = 'M' + pts.map(function (p) { return p[0] + ',' + p[1]; }).join(' L');
    return { pts: pts, line: line, area: line + ' L' + pts[last][0] + ',' + (H - B) + ' L' + pts[0][0] + ',' + (H - B) + ' Z', max: mx };
  }

  // Sensor rows for the table: fans (rpm) and drive temperatures that the sensors really report.
  function sensorRows(sens, fanName, fahrenheit) {
    sens = sens || {}; var rows = [], nm = typeof fanName === 'function' ? fanName : function (x) { return x; };
    var fans = [].concat((sens.motherboard && sens.motherboard.fans) || [], (sens.gpu && sens.gpu.fans) || []);
    fans.forEach(function (f) {
      var rpm = num(f && f.rpm); if (rpm == null) return;
      rows.push({ name: String(nm(f.name || 'Fan')).slice(0, 40), where: 'Fan', now: rpm.toLocaleString('en-US') + ' rpm', status: rpm > 0 ? 'Running' : 'Stopped', tone: rpm > 0 ? 'ok' : 'warn' });
    });
    (sens.drives || []).forEach(function (d) {
      var t = validT(d && d.temp); if (t == null) return;
      var nmD = d.name || d.label || (d.letter ? String(d.letter).replace(/:$/, '') + ':' : 'Drive');
      rows.push({ name: String(nmD).slice(0, 40), where: 'Drive', now: tempText(t, fahrenheit), status: t >= 70 ? 'Warm' : 'Normal', tone: t >= 70 ? 'warn' : 'ok' });
    });
    return rows.slice(0, 8);
  }

  // Quick fixes: only what the app really does. cleanup = /api/cleanup, ready = /api/ready. Returns [{ id, icon, title, hint, button, run }].
  function fixes(cleanup, ready) {
    var out = [], mb = cleanup && num(cleanup.totalMB);
    if (mb != null && mb >= 50) out.push({ id: 'cleanup', icon: 'broom', title: 'Free up ' + (mb >= 1024 ? gb1(mb / 1024) + ' GB' : round(mb) + ' MB'), hint: 'Old downloads and temp files', button: 'Clean up', run: 'go:#cleanup' });
    ((ready && ready.rows) || []).forEach(function (r) {
      var m = /^fix:(start-sensors|start-ollama)$/.exec(String(r && r.fix && r.fix.action || ''));
      if (!m || r.state !== 'off') return;
      out.push(m[1] === 'start-sensors'
        ? { id: m[1], icon: 'temp', title: 'Sensors are off', hint: r.detail || 'Turn them on to see temperatures and fans.', button: r.fix.label || 'Start sensors', run: 'fix:' + m[1] }
        : { id: m[1], icon: 'chip', title: 'The local AI engine is asleep', hint: r.detail || 'It starts when you chat.', button: r.fix.label || 'Start Ollama', run: 'fix:' + m[1] });
    });
    return out;
  }

  // the Game Mode state stores browser ids ('chrome', 'edge' ...): show their friendly names
  var BROWSER_NAMES = { chrome: 'Chrome', msedge: 'Edge', edge: 'Edge', firefox: 'Firefox', brave: 'Brave', opera: 'Opera', vivaldi: 'Vivaldi' };
  function browserName(b) { var raw = b && typeof b === 'object' ? (b.label || b.name || b.id) : b, k = String(raw == null ? '' : raw).toLowerCase().replace(/\.exe$/, ''); return BROWSER_NAMES[k] || String(raw == null ? '' : raw).replace(/^./, function (c) { return c.toUpperCase(); }); }

  // Game Mode status -> what to show. g = /api/gamemode (or the home status block).
  function gmSummary(g, now) {
    g = g || {}; now = now || Date.now();
    var active = !!g.active, since = g.since ? Date.parse(g.since) : NaN;
    var mins = active && isFinite(since) ? Math.max(0, Math.round((now - since) / 60000)) : null;
    var models = (g.ai && Array.isArray(g.ai.models)) ? g.ai.models : [], voice = g.ai && g.ai.voice;
    var closed = (g.browsers && Array.isArray(g.browsers.closed)) ? g.browsers.closed : [];
    var steps = Array.isArray(g.windows) ? g.windows : (g.windows && typeof g.windows === 'object' ? Object.keys(g.windows).map(function (k) { return g.windows[k]; }) : []);   // /api/gamemode gives the steps as an object keyed by step name
    var paused = [];
    models.forEach(function (m) { paused.push({ name: String(m && m.name || m), after: 'Stays closed' }); });
    if (voice && voice !== 'absent' && voice !== 'none') paused.push({ name: 'Voice tools', after: 'Stays closed' });
    closed.forEach(function (b) { paused.push({ name: browserName(b), after: 'Tabs can come back' }); });
    var doneSteps = steps.filter(function (s) { return s && (s.status === 'done' || s.status === 'paused'); });
    return {
      active: active, mins: mins, onFor: mins == null ? '' : mins < 1 ? 'On for under a minute' : mins < 60 ? 'On for ' + mins + ' min' : 'On for ' + Math.floor(mins / 60) + ' h ' + (mins % 60) + ' min',
      stats: active ? [['AI tools stopped', models.length + (voice && voice !== 'absent' && voice !== 'none' ? 1 : 0)], ['Browsers closed', closed.length], ['Windows extras paused', doneSteps.length]] : [],
      paused: paused, choice: g.browserChoice === 'close' || g.browserChoice === 'keep' ? g.browserChoice : 'ask'
    };
  }

  var pure = { cleanName: cleanName, pickName: pickName, partOfDay: partOfDay, greeting: greeting, tiles: tiles, linePoints: linePoints, sensorRows: sensorRows, fixes: fixes, gmSummary: gmSummary, mainDrive: mainDrive, tempText: tempText, shortName: shortName };

  /* ---------------- DOM (browser only) ---------------- */
  if (typeof document === 'undefined') return pure;

  var NS = 'http://www.w3.org/2000/svg';
  function h(tag, attrs) {
    var el = document.createElement(tag), a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k]; if (v == null || v === false) return;
      if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v; else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v);
    });
    (function add(list) {
      for (var i = 0; i < list.length; i++) { var c = list[i]; if (c == null || c === false) continue; if (Array.isArray(c)) add(c); else el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); }
    })([].slice.call(arguments, 2));
    return el;
  }
  function svg(tag, attrs) { var el = document.createElementNS(NS, tag); Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); }); return el; }
  function ic(name, big) { var s = svg('svg', { 'class': 'ic' + (big ? ' lg' : ''), 'aria-hidden': 'true', viewBox: '0 0 24 24' }); s.appendChild(svg('use', { href: '#i-' + name })); return s; }
  function pill(text, tone, lg) { return h('span', { 'class': 'pill' + (tone ? ' ' + tone : '') + (lg ? ' lg' : '') }, h('span', { 'class': 'dot' }), text); }
  var uid = 0;
  function plot(box, series, o) {   // draws one or more series into an <svg>; series 0 gets the soft fill. An empty series is skipped, its colour stays reserved.
    o = o || {}; box.textContent = '';
    var any = false;
    series.forEach(function (s, si) {
      var g = linePoints(s, o); if (!g) return; any = true;
      if (si === 0) {
        var id = 'hv1f' + (++uid);
        var defs = svg('defs'), lg = svg('linearGradient', { id: id, x1: 0, y1: 0, x2: 0, y2: 1 });
        lg.appendChild(svg('stop', { offset: 0, style: 'stop-color:var(--a);stop-opacity:.34' })); lg.appendChild(svg('stop', { offset: 1, style: 'stop-color:var(--a);stop-opacity:0' }));
        defs.appendChild(lg); box.appendChild(defs); box.appendChild(svg('path', { fill: 'url(#' + id + ')', d: g.area }));
      }
      box.appendChild(svg('path', { 'class': 'ln' + (si ? ' b' : ''), d: g.line }));
      if (!o.spark && g.pts.length) { var lp = g.pts[g.pts.length - 1]; box.appendChild(svg('circle', { 'class': 'dot' + (si ? ' b' : ''), cx: lp[0], cy: lp[1], r: 4.5 })); }
    });
    return any;
  }

  var S = { ctx: null, name: '', os: '', hist: { cpu: [], gpu: [], cpuT: [], gpuT: [] }, stat: null, sens: null, gm: { active: false }, gmBusy: false, fixes: null, home: null, gmBox: null, timers: [] };
  var live = function () { return !!(S.ctx && S.ctx.online); };
  var temps = function () { return document.documentElement.getAttribute('data-temp-order') === 'F'; };
  function api() { return S.ctx && S.ctx.api; }
  function visible(id) { var e = document.getElementById(id); return !!(e && e.offsetParent !== null && !document.hidden); }
  function push(a, v, max) { if (isNum(v)) { a.push(v); while (a.length > (max || 40)) a.shift(); } }

  /* ----- greeting ----- */
  function customName() {
    try { if (window.HGCustomize && HGCustomize.get) return HGCustomize.get('ui.greetName'); } catch (e) { /* fall through */ }
    try { return S.ctx && S.ctx.settings && S.ctx.settings.get('ui.greetName'); } catch (e2) { return ''; }
  }
  function greet() {
    var el = document.getElementById('home-h'); if (!el) return;
    var g = greeting(new Date(), pickName(customName(), S.os, OWNER));
    var a = document.getElementById('greet'), b = document.getElementById('greet-name'), c = document.getElementById('greet-comma');
    if (a) a.textContent = g.lead;
    if (c) c.hidden = !g.name;
    if (b) { b.textContent = g.name; b.hidden = !g.name; }
  }

  /* ----- Home ----- */
  function kpiCard(t) {
    var card = h('div', { 'class': 'card kpi rise', 'data-kpi': t.id },
      h('span', { 'class': 'lab' }, ic(t.icon), t.label),
      h('span', { 'class': 'num' }, t.num, t.unit ? h('small', { text: ' ' + t.unit }) : null),
      h('span', { 'class': 'dl mu', text: t.sub }));
    if (t.spark) { var sp = svg('svg', { 'class': 'spark', viewBox: '0 0 100 28', preserveAspectRatio: 'none', 'aria-hidden': 'true' }); card.appendChild(sp); plot(sp, [t.spark], { max: t.max, spark: true }); }
    else if (t.bar != null) card.appendChild(h('div', { 'class': 'bar' + (t.tone === 'ok' ? ' ok' : '') }, h('i', { style: 'width:' + Math.max(0, Math.min(100, t.bar)) + '%' })));
    if (t.tone === 'warn' || t.tone === 'bad') card.setAttribute('data-tone', t.tone);
    return card;
  }
  function paintKpis() {
    var box = document.getElementById('home-kpis'); if (!box) return;
    var list = tiles(S.stat, S.sens, S.hist, { fahrenheit: temps() });
    var sig = JSON.stringify(list);
    if (box.__sig === sig) return; box.__sig = sig;
    var first = !box.firstChild; box.textContent = '';
    list.forEach(function (t) { var c = kpiCard(t); if (!first) c.className = c.className.replace(' rise', ''); box.appendChild(c); });
  }
  function paintTemps() {
    var box = document.getElementById('home-temps-chart'), leg = document.getElementById('home-temps-legend'), empty = document.getElementById('home-temps-empty'); if (!box) return;
    var c = S.hist.cpuT, g = S.hist.gpuT, top = Math.max.apply(null, c.concat(g, [0]));
    var ok = plot(box, [c, g], { w: 560, h: 170, l: 2, r: 8, t: 10, b: 20, max: Math.max(60, Math.ceil(top * 1.25 / 10) * 10) });
    if (ok) box.removeAttribute('hidden'); else box.setAttribute('hidden', '');   // an <svg> has no .hidden property, so use the attribute
    if (leg) leg.hidden = !ok; if (empty) empty.hidden = ok;
    if (!ok) return;
    var lc = c[c.length - 1], lg = g[g.length - 1], parts = [];
    if (c.length > 1) parts.push('Processor ' + round(lc) + ' degrees'); if (g.length > 1) parts.push('graphics card ' + round(lg) + ' degrees');
    box.setAttribute('aria-label', 'Temperatures since you opened PC Manager. ' + parts.join(', '));
    if (leg) { leg.textContent = '';
      if (c.length > 1) leg.appendChild(h('span', null, h('i'), 'Processor ' + tempText(lc, temps())));
      if (g.length > 1) leg.appendChild(h('span', null, h('i', { 'class': 'b' }), 'Graphics card ' + tempText(lg, temps()))); }
  }
  function paintSensors() {
    var box = document.getElementById('home-sensors-body'); if (!box) return;
    var rows = sensorRows(S.sens, S.ctx && S.ctx.fanName, temps()), sig = JSON.stringify(rows);
    if (box.__sig === sig) return; box.__sig = sig; box.textContent = '';
    if (!rows.length) {
      var e = h('div', { 'class': 'empty' }, ic('temp', true), h('b', { text: 'No fan or drive readings yet' }),
        h('p', { 'class': 'hint', text: live() ? 'The sensors are off or still starting. Turn them on to see fans and drive temperatures.' : 'Open PC Manager from its icon to see live readings.' }));
      if (live()) e.appendChild(h('button', { 'class': 'btn2 sm', type: 'button', onclick: function () { runFix('start-sensors'); } }, 'Start sensors'));
      box.appendChild(e); return;
    }
    var t = h('table', null, h('thead', null, h('tr', null, h('th', { text: 'Sensor' }), h('th', { text: 'Where' }), h('th', { 'class': 'r', text: 'Now' }), h('th', { 'class': 'r', text: 'Status' }))), h('tbody'));
    rows.forEach(function (r) { t.lastChild.appendChild(h('tr', null, h('td', null, h('b', { text: r.name })), h('td', { text: r.where }), h('td', { 'class': 'r', text: r.now }), h('td', { 'class': 'r' }, pill(r.status, r.tone)))); });
    box.appendChild(t);
  }
  function runFix(id) {
    if (!api() || !live()) return;
    api().post('/api/ready/fix', { id: id }).then(function (r) { if (S.ctx.toast) S.ctx.toast((r && r.message) || 'Done.', r && r.ok === false ? 'bad' : ''); loadFixes(); }, function () { if (S.ctx.toast) S.ctx.toast('The app did not answer.', 'bad'); });
  }
  function paintFixes() {
    var box = document.getElementById('home-fixes-body'); if (!box) return;
    var list = S.fixes;
    box.textContent = '';
    if (list == null) { box.appendChild(h('p', { 'class': 'hint', text: live() ? 'Checking...' : 'Open PC Manager from its icon to see quick fixes.' })); return; }
    if (!list.length) { box.appendChild(h('div', { 'class': 'empty' }, ic('checks', true), h('b', { text: 'Nothing needs fixing' }), h('p', { 'class': 'hint', text: 'Quick fixes show up here when your PC has something to tidy.' }))); return; }
    list.forEach(function (f) {
      box.appendChild(h('div', { 'class': 'fix' }, h('span', { 'class': 'tile-ic' }, ic(f.icon)), h('div', { 'class': 'grow' }, h('b', { text: f.title }), f.hint ? h('p', { 'class': 'hint', text: f.hint }) : null),
        h('button', { 'class': 'btn2 sm', type: 'button', onclick: function () { if (/^go:/.test(f.run)) location.hash = f.run.slice(3); else runFix(f.run.replace(/^fix:/, '')); } }, f.button)));
    });
  }
  function loadFixes() {
    if (!api() || !live()) { S.fixes = null; paintFixes(); return; }
    var a = api().get('/api/cleanup').catch(function () { return null; }), b = api().get('/api/ready').catch(function () { return null; });
    Promise.all([a, b]).then(function (r) { S.fixes = fixes(r[0], r[1]); paintFixes(); });
  }
  function loadName() {
    if (!api() || !live()) return;
    api().get('/api/home').then(function (r) { if (r && r.name) { S.os = r.name; greet(); } if (r && r.gameMode) { S.gm = r.gameMode; paintGm(); } }).catch(function () {});
  }
  function onStatus(stat, sens) {
    S.stat = stat; S.sens = sens || S.sens;
    var c = sens && sens.cpu || {}, g = sens && sens.gpu || {}, sc = stat && stat.cpu || {}, sg = stat && stat.gpu || {};
    push(S.hist.cpu, num(c.load != null ? c.load : sc.loadPct)); push(S.hist.gpu, num(g.load != null ? g.load : (sg.utilPct >= 0 ? sg.utilPct : null)));
    var ct = validT(c.packageTemp) != null ? validT(c.packageTemp) : validT(sc.tempC), gt = validT(g.temp) != null ? validT(g.temp) : validT(sg.tempC);
    push(S.hist.cpuT, ct, 90); push(S.hist.gpuT, gt, 90);
    if (S.stat || S.sens) { paintKpis(); paintTemps(); paintSensors(); }
  }

  function gmCardHome() {
    var box = document.getElementById('home-gm'); if (!box) return;
    var s = gmSummary(S.gm), on = s.active;
    box.textContent = ''; box.className = 'card lg gm-card' + (on ? ' on' : '');
    box.appendChild(h('span', { 'class': 'tile-ic big' }, ic('bolt', true)));
    box.appendChild(h('div', { 'class': 'grow' },
      h('h2', { 'class': 'h3', text: on ? 'Game Mode is on' : 'About to play?' }),
      h('p', { 'class': 'hint', text: on ? (s.onFor + '. Your game has the whole PC.') : 'Game Mode closes background apps and stops the AI tools, so your game gets the whole PC. One tap to undo.' })));
    box.appendChild(h('button', { 'class': on ? 'btn2 lg' : 'btn lg', type: 'button', disabled: S.gmBusy || !live(), onclick: toggleGm }, on ? 'Turn off' : [ic('bolt'), 'Turn on Game Mode']));
    var more = h('a', { 'class': 'btn-quiet', href: '#gaming' }, 'More about Game Mode'); box.appendChild(more);
  }
  function paintGm() { gmCardHome(); gmPage(); }
  function loadGm() {
    if (!api() || !live()) return;
    api().get('/api/gamemode').then(function (g) { if (g && g.ok !== false) { S.gm = g; paintGm(); } }).catch(function () {});
  }
  function toggleGm() {
    if (S.gmBusy || !api() || !live()) return;
    S.gmBusy = true; paintGm();
    var want = !S.gm.active;
    api().post('/api/gamemode', { active: want }).then(function (r) {
      S.gmBusy = false;
      if (S.ctx.toast && r && r.message) S.ctx.toast(r.message, r.ok === false ? 'bad' : '');
      return api().get('/api/gamemode').then(function (g) { if (g && g.ok !== false) S.gm = g; paintGm(); });
    }, function () { S.gmBusy = false; if (S.ctx.toast) S.ctx.toast('The app did not answer.', 'bad'); paintGm(); });
  }

  function mountHome(el, ctx) {
    S.ctx = ctx; if (!el) return;
    if (ctx && ctx.onStatus) ctx.onStatus(onStatus);
    greet(); paintKpis(); paintTemps(); paintSensors(); paintFixes(); gmCardHome();
    loadName(); loadFixes(); loadGm();
    S.timers.push(setInterval(function () { if (visible('home-v1')) { loadGm(); greet(); } }, 6000));
    S.timers.push(setInterval(function () { if (visible('home-v1')) loadFixes(); }, 60000));
    window.addEventListener('hg:customize', greet);
    window.addEventListener('hashchange', function () { if (visible('home-v1')) { loadGm(); loadFixes(); } else if (visible('gm-v1')) loadGm(); });
  }

  /* ----- Game Mode page ----- */
  var LAUNCHERS = [['steam', 'Steam'], ['epic', 'Epic Games'], ['battlenet', 'Battle.net'], ['riot', 'Riot Client'], ['discord', 'Discord']];
  function setBrowsers(v) {
    if (!api()) return;
    api().post('/api/settings', { ui: { 'ui.gm.browsers': v } }).then(function (r) { if (r && r.ok !== false) { S.gm.browserChoice = v; gmPage(); } }).catch(function () {});
  }
  function gmPage() {
    var box = S.gmBox; if (!box) return;
    var s = gmSummary(S.gm), on = s.active;
    box.textContent = '';
    if (on) {
      var hero = h('section', { 'class': 'card hero gm-hero', role: 'status' },
        h('span', { 'class': 'gm-ring pulse' }, ic('bolt', true)),
        h('div', { 'class': 'grow' }, pill(s.onFor || 'On', 'ok'), h('h2', { 'class': 'hello', text: 'Game Mode is on' }), h('p', { 'class': 'hint', text: 'Your game has the whole PC. Have fun.' })),
        h('div', { 'class': 'gm-stats' }, s.stats.map(function (x) { return h('div', null, h('span', { 'class': 'lab', text: x[0] }), h('span', { 'class': 'num', text: String(x[1]) })); })),
        h('button', { 'class': 'btn2 lg', type: 'button', disabled: S.gmBusy || !live(), onclick: toggleGm }, S.gmBusy ? 'Working...' : 'Turn off'));
      box.appendChild(hero);
    } else {
      box.appendChild(h('section', { 'class': 'card hero gm-card' },
        h('span', { 'class': 'tile-ic big' }, ic('bolt', true)),
        h('div', { 'class': 'grow' }, h('h2', { 'class': 'h2', text: 'About to play?' }), h('p', { 'class': 'hint', text: 'Game Mode closes background apps and stops the AI tools, so your game gets the whole PC. Everything comes back when you turn it off.' }),
          live() ? null : h('p', { 'class': 'hint', text: 'Open PC Manager from its icon to use Game Mode.' })),
        h('button', { 'class': 'btn lg', type: 'button', disabled: S.gmBusy || !live(), onclick: toggleGm }, S.gmBusy ? 'Working...' : [ic('bolt'), 'Turn on Game Mode'])));
    }
    var two = h('div', { 'class': 'two' });
    var row = function (title, hint, ctl) { return h('div', { 'class': 'row' }, h('div', { 'class': 'txt' }, h('b', { text: title }), h('span', { 'class': 'hint', text: hint })), ctl); };
    var seg = h('div', { 'class': 'seg', role: 'group', 'aria-label': 'Browsers' }, [['ask', 'Ask me'], ['close', 'Close'], ['keep', 'Leave open']].map(function (o) {
      return h('button', { type: 'button', 'aria-pressed': String(s.choice === o[0]), onclick: function () { setBrowsers(o[0]); } }, o[1]); }));
    two.appendChild(h('section', { 'class': 'card lg' }, h('h2', { 'class': 'h3', text: 'What Game Mode does' }),
      h('div', null,
        row('Stops the AI tools', 'Frees the graphics card’s memory for the game.', pill('Always', 'plain')),
        row('Closes your browsers', 'Closed politely, so they can bring your tabs back.', seg),
        row('Pauses Windows Update', 'For up to 12 hours, undone when Game Mode ends. Needs the one-time admin setup.', pill('If set up', 'plain')),
        row('Leaves launchers and chat apps alone', 'Steam, Discord and the like keep running.', pill('Always', 'plain')))));
    var right = h('div', { 'class': 'stack' });
    var tbl = h('section', { 'class': 'card cells sheet' });
    if (on && s.paused.length) {
      var t = h('table', null, h('thead', null, h('tr', null, h('th', { text: 'Paused for now' }), h('th', { 'class': 'r', text: 'After Game Mode' }))), h('tbody'));
      s.paused.slice(0, 8).forEach(function (p) { t.lastChild.appendChild(h('tr', null, h('td', null, h('b', { text: p.name })), h('td', { 'class': 'r' }, pill(p.after, p.after === 'Stays closed' ? 'plain' : '')))); });
      tbl.appendChild(t);
    } else tbl.appendChild(h('div', { 'class': 'empty pad' }, ic('pause', true), h('b', { text: on ? 'Nothing was running that needed pausing' : 'Nothing paused yet' }), h('p', { 'class': 'hint', text: on ? 'Your PC was already quiet.' : 'Turn on Game Mode and the apps it pauses show up here.' })));
    right.appendChild(tbl);
    var ch = h('div', { 'class': 'launch' });
    LAUNCHERS.forEach(function (l) { ch.appendChild(h('button', { 'class': 'chip hide-missing', type: 'button', 'data-launch': l[0], 'data-name': l[1] }, ic('pad'), l[1])); });
    right.appendChild(h('section', { 'class': 'card lg' }, h('div', { 'class': 'card-h' }, h('h2', { 'class': 'h3', text: 'Jump into a game' }), h('span', { 'class': 'hint', text: 'Your launchers' })), ch));
    two.appendChild(right); box.appendChild(two);
    if (S.ctx && S.ctx.enhance) S.ctx.enhance(box);
  }
  function mountGameMode(el, ctx) {
    S.ctx = S.ctx || ctx; S.gmBox = el; if (!el) return;
    gmPage(); loadGm();
    S.timers.push(setInterval(function () { if (visible('gm-v1')) { loadGm(); } }, 6000));
  }

  pure.mountHome = mountHome; pure.mountGameMode = mountGameMode; pure.greet = greet;
  return pure;
});
