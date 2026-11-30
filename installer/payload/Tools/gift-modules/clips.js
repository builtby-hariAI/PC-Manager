/* PC Manager - CLIPS view. Offline. Talks only to ctx.api (127.0.0.1 helper).
   Contract:
     GET  /api/clips  -> { items:[{id, name, folder, type:'video'|'image', sizeMB, modified}], totals:{videosGB, imagesGB, count} }
     POST /api/action { id:'open-clip',   clip:<id> }   opens the file in its default app
     POST /api/action { id:'reveal-clip', clip:<id> }   opens Explorer with the file selected
     POST /api/launch { id:'folder-g-videos' }          (or the matching folder id that /api/apps lists)
   The client only ever sends the opaque id. The helper maps ids to paths. */
(function () {
  'use strict';
  window.HGViews = window.HGViews || {};
  var SRC = (document.currentScript && document.currentScript.src) || '';

  function ensureCss() {
    if (document.getElementById('hg-clips-css') || SRC.split('?')[0].slice(-9) !== '/clips.js') return;  /* bundled build: CSS is already in the page */
    var l = document.createElement('link');
    l.id = 'hg-clips-css'; l.rel = 'stylesheet'; l.href = SRC.replace(/clips\.js(\?.*)?$/, 'clips.css');
    document.head.appendChild(l);
  }

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var PATHS = {
    film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="M21 16l-5-5-9 9"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z"/>',
    reveal: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M10 13h6M13 10l3 3-3 3"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>',
    drive: '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M5 13l2.5-7h9L19 13"/><path d="M16.5 16.5h.01"/>'
  };
  var ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' + PATHS.film + '</svg>';

  var SOURCES = {
    nvidia: { label: 'NVIDIA', tone: 'ok' },
    medal: { label: 'Medal', tone: 'warn' },
    outplayed: { label: 'Outplayed', tone: 'rust' },
    obs: { label: 'OBS', tone: 'info' },
    segra: { label: 'Segra', tone: 'bad' },
    screenshots: { label: 'Screenshot', tone: 'accent' }
  };
  var FALLBACK_FOLDER_ID = 'folder-g-videos';

  /* ---------- helpers ---------- */
  function h(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls.split(' ').map(function (c) { return 'hg-clips-' + c; }).join(' ');
    if (text != null) e.textContent = text;
    return e;
  }
  function icon(name, cls) {
    var s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    s.setAttribute('class', 'hg-clips-ico' + (cls ? ' hg-clips-' + cls : ''));
    s.innerHTML = PATHS[name] || '';
    return s;
  }
  function btn(label, ico, cls) {
    var b = h('button', 'btn' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    if (ico) b.appendChild(icon(ico));
    b.appendChild(h('span', null, label));
    return b;
  }
  function asArr(x) {
    if (x == null) return [];
    if (Array.isArray(x)) return x;
    if (typeof x === 'object' && Array.isArray(x.value)) return x.value;
    if (typeof x === 'object') return [x];
    return [];
  }
  /* Server sends clips[] with kind/sizeBytes/source; older shape was items[] with type/sizeMB/folder. Accept both. */
  function normClip(c) {
    if (!c || typeof c !== 'object') return null;
    var o = {}; for (var k in c) o[k] = c[k];
    var t = String(c.type || c.kind || '').toLowerCase();
    if (/vid|movie|mp4|mkv/.test(t)) t = 'video'; else if (/im|pic|png|jpg|shot/.test(t)) t = 'image';
    else t = /\.(png|jpe?g|bmp|gif|webp)$/i.test(c.name || '') ? 'image' : 'video';
    o.type = t;
    var mb = num(c.sizeMB);
    if (mb == null && num(c.sizeBytes) != null) mb = +c.sizeBytes / 1048576;
    if (mb == null && num(c.sizeKB) != null) mb = +c.sizeKB / 1024;
    o.sizeMB = mb;
    if (!o.folder && c.source) o.folder = c.source;
    if (!o.id && (c.path || c.name)) o.id = c.path || c.name;
    return o;
  }
  function clipTotals(t, items) {
    var out = { videosGB: 0, imagesGB: 0, count: items.length };
    items.forEach(function (x) { var g = (x.sizeMB || 0) / 1024; if (x.type === 'video') out.videosGB += g; else out.imagesGB += g; });
    if (t && typeof t === 'object') {
      if (num(t.videosGB) != null) out.videosGB = +t.videosGB;
      if (num(t.imagesGB) != null) out.imagesGB = +t.imagesGB;
      if (num(t.count) != null) out.count = +t.count;
    }
    return out;
  }
  function num(v) { return v != null && v !== '' && isFinite(v) ? +v : null; }
  function fmtSize(mb) {
    mb = num(mb); if (mb == null) return 'size unknown';
    if (mb >= 1024) return (mb / 1024).toFixed(mb >= 10240 ? 0 : 1) + ' GB';
    if (mb >= 10) return Math.round(mb) + ' MB';
    if (mb >= 1) return mb.toFixed(1) + ' MB';
    return Math.max(1, Math.round(mb * 1024)) + ' KB';
  }
  function fmtGB(gb) {
    gb = num(gb); if (gb == null || gb <= 0) return '0 GB';
    if (gb * 1024 < 1) return Math.max(1, Math.round(gb * 1048576)) + ' KB';
    if (gb > 0 && gb < 0.1) return Math.max(1, Math.round(gb * 1024)) + ' MB';
    return (gb >= 100 ? Math.round(gb) : gb.toFixed(1)) + ' GB';
  }
  function parseT(t) {
    if (typeof t === 'number') return t < 1e12 ? t * 1000 : t;
    var n = Date.parse(t); return isNaN(n) ? null : n;
  }
  function age(t) {
    var ms = parseT(t); if (ms == null) return '';
    var s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60) return 'just now';
    var m = Math.floor(s / 60); if (m < 60) return m + ' min ago';
    var hr = Math.floor(m / 60); if (hr < 24) return hr + ' h ago';
    var d = Math.floor(hr / 24); if (d === 1) return 'yesterday';
    if (d < 7) return d + ' days ago';
    return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d > 300 ? 'numeric' : undefined });
  }
  function fullDate(t) {
    var ms = parseT(t); if (ms == null) return '';
    return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }
  /* capture subfolders are often named after games, so only known recorder names are shown, never the folder itself */
  function source(folder) {
    var k = String(folder || '').split(/[\\/]/)[0].toLowerCase().replace(/[^a-z]/g, '');
    if (SOURCES[k]) return SOURCES[k];
    if (/screen/.test(k)) return SOURCES.screenshots;
    return { label: 'Clip', tone: 'muted' };
  }
  /* file names often carry the game name too: show "Clip" or "Screenshot" plus the date and time instead */
  function clipTitle(it) {
    var w = fullDate(it.modified);
    return (it.type === 'video' ? 'Clip' : 'Screenshot') + (w ? ', ' + w : '');
  }

  /* ---------- view ---------- */
  var S = null;

  function toast(msg, kind) { try { S && S.ctx.toast && S.ctx.toast(msg, kind); } catch (_) { } }
  function info(id, text) {
    try { var e = S.ctx.info && S.ctx.info(id, text); if (e instanceof Node) return e; } catch (_) { }
    return document.createTextNode('');
  }

  function post(path, body, b, okMsg) {
    if (!S || !S.ctx.api || typeof S.ctx.api.post !== 'function') { toast('Buttons work when PC Manager is open from the desktop icon.', 'bad'); return; }
    if (b) { if (b.getAttribute('aria-busy') === 'true') return; b.setAttribute('aria-busy', 'true'); b.disabled = true; }
    Promise.resolve().then(function () { return S.ctx.api.post(path, body); }).then(function (r) {
      if (r && r.ok === false) toast(r.message || 'That did not work. The file may have been moved or deleted.', 'bad');
      else toast((r && r.message) || okMsg, 'ok');
    }, function () {
      toast('The app did not answer. Close this window and open the app again.', 'bad');
    }).then(function () { if (b) { b.removeAttribute('aria-busy'); b.disabled = false; } });
  }

  function findFolderId() {
    if (!S.ctx.api || typeof S.ctx.api.get !== 'function') return;
    Promise.resolve().then(function () { return S.ctx.api.get('/api/apps'); }).then(function (r) {
      if (!S) return;
      var list = Array.isArray(r) ? r : (r && (r.apps || r.items)) || [];
      list = list.map(function (a) { return typeof a === 'string' ? { id: a } : a; }).filter(function (a) { return a && a.id && a.available !== false; });
      var exact = list.filter(function (a) { return a.id === FALLBACK_FOLDER_ID; })[0];
      var loose = list.filter(function (a) { return /^folder-/.test(a.id) && /clip|video/i.test(a.id + ' ' + (a.name || '')); });
      var g = loose.filter(function (a) { return /(^|-)g-|[GD]:/i.test(a.id + ' ' + (a.name || '')); })[0];
      var pick = exact || g || loose[0];
      if (pick) S.folderId = pick.id;
    }, function () { });
  }

  function renderTotals(t) {
    var box = S.el.totals; box.innerHTML = '';
    t = t || {};
    var tiles = [
      ['film', 'Videos', fmtGB(t.videosGB), 'video'],
      ['image', 'Screenshots', fmtGB(t.imagesGB), 'image'],
      ['drive', 'Files found', num(t.count) != null ? (+t.count).toLocaleString() : '0', 'count']
    ];
    tiles.forEach(function (x) {
      var d = h('div', 'stat stat-' + x[3]);
      var top = h('div', 'stat-label'); top.appendChild(icon(x[0])); top.appendChild(h('span', null, x[1]));
      d.appendChild(top);
      d.appendChild(h('div', 'stat-value', x[2]));
      box.appendChild(d);
    });
    var tip = h('div', 'tip');
    tip.appendChild(icon('drive'));
    var tt = h('div', 'tip-text');
    tt.appendChild(h('strong', null, 'Clips save to your Data drive so your main drive stays fast. '));
    tt.appendChild(h('span', null, 'Recordings are big, so they live on the Data drive and C: keeps its space for Windows and your top games.'));
    tip.appendChild(tt);
    tip.appendChild(info('clips.drive', 'Screen recorders write lots of data. Keeping them on the Data drive means C: never fills up mid game.'));
    box.appendChild(tip);
  }

  function emptyState() {
    var d = h('div', 'empty');
    var art = h('div', 'empty-art');
    art.appendChild(icon('film', 'empty-film'));
    art.appendChild(icon('image', 'empty-img'));
    d.appendChild(art);
    d.appendChild(h('div', 'empty-title', 'No clips or screenshots yet'));
    d.appendChild(h('p', 'empty-sub', 'When you save a highlight or take a screenshot, it shows up here on its own. Here is how to make your first one:'));
    var ul = h('ul', 'empty-steps');
    [
      ['Screenshot', 'Press Win + PrtScn. It saves to Pictures, Screenshots.'],
      ['NVIDIA app', 'Turn on Instant Replay, then press Alt + F10 in a game to save the last few minutes.'],
      ['Medal, Outplayed, OBS or Segra', 'Point their save folder at your Videos folder on the Data drive and their clips land here too.']
    ].forEach(function (s) {
      var li = h('li', 'empty-step');
      li.appendChild(h('span', 'empty-step-k', s[0]));
      li.appendChild(h('span', 'empty-step-v', s[1]));
      ul.appendChild(li);
    });
    d.appendChild(ul);
    var row = h('div', 'empty-actions');
    var b = btn('Open clips folder', 'folder', 'primary');
    b.addEventListener('click', function () { openFolder(b); });
    row.appendChild(b);
    d.appendChild(row);
    return d;
  }

  function errorState(msg) {
    var d = h('div', 'empty empty-error');
    d.appendChild(icon('film', 'empty-film'));
    d.appendChild(h('div', 'empty-title', 'Could not read your clips right now'));
    d.appendChild(h('p', 'empty-sub', msg || 'The app did not answer. If this keeps happening, close this window and open the app again from the desktop icon.'));
    var b = btn('Try again', 'refresh');
    b.addEventListener('click', function () { load(true); });
    var row = h('div', 'empty-actions'); row.appendChild(b); d.appendChild(row);
    return d;
  }

  function card(it) {
    var isVid = it.type === 'video';
    var src = source(it.folder), disp = clipTitle(it);
    var c = h('article', 'card card-' + (isVid ? 'video' : 'image'));
    c.setAttribute('aria-label', disp);

    var thumb = h('div', 'thumb');
    thumb.appendChild(icon(isVid ? 'film' : 'image', 'thumb-ico'));
    var badge = h('span', 'badge tone-' + src.tone, src.label);
    thumb.appendChild(badge);
    thumb.appendChild(h('span', 'kind', isVid ? 'Video' : 'Image'));
    c.appendChild(thumb);

    var body = h('div', 'card-body');
    var nm = h('div', 'name', disp); nm.title = disp;
    body.appendChild(nm);
    var meta = h('div', 'meta');
    meta.appendChild(h('span', null, fmtSize(it.sizeMB)));
    meta.appendChild(h('span', 'dot', '\u00b7'));
    var a = h('span', null, age(it.modified)); a.title = fullDate(it.modified);
    meta.appendChild(a);
    body.appendChild(meta);

    var acts = h('div', 'card-actions');
    var open = btn('Open', 'play', 'primary');
    open.addEventListener('click', function () { post('/api/action', { id: 'open-clip', clip: it.id }, open, 'Opening ' + disp + '.'); });
    var rev = btn('Show in folder', 'reveal', 'icon-only'); rev.setAttribute('aria-label', 'Show ' + disp + ' in folder'); rev.title = 'Show in folder';
    rev.addEventListener('click', function () { post('/api/action', { id: 'reveal-clip', clip: it.id }, rev, 'Showing it in File Explorer.'); });
    acts.appendChild(open); acts.appendChild(rev);
    body.appendChild(acts);
    c.appendChild(body);
    return c;
  }

  function renderGrid() {
    var box = S.el.grid; box.innerHTML = '';
    var all = S.items || [];
    var vids = all.filter(function (x) { return x.type === 'video'; }).length;
    S.el.segBtns.forEach(function (b) {
      var k = b.getAttribute('data-k');
      b.setAttribute('aria-pressed', String(k === S.filter));
      var n = k === 'all' ? all.length : k === 'video' ? vids : all.length - vids;
      b.querySelector('.hg-clips-seg-n').textContent = String(n);
    });
    S.el.seg.hidden = !all.length;
    if (!all.length) { box.className = 'hg-clips-holder'; box.appendChild(emptyState()); return; }
    var list = S.filter === 'all' ? all : all.filter(function (x) { return x.type === S.filter; });
    if (!list.length) {
      box.className = 'hg-clips-holder';
      var e = h('div', 'none', S.filter === 'video' ? 'No videos in the newest 24 files. Try All.' : 'No screenshots in the newest 24 files. Try All.');
      box.appendChild(e); return;
    }
    box.className = 'hg-clips-grid';
    list.forEach(function (it) { box.appendChild(card(it)); });
  }

  function load(force) {
    var my = ++S.seq;
    S.el.refresh.disabled = true;
    if (!S.items) { S.el.grid.className = 'hg-clips-holder'; S.el.grid.innerHTML = ''; S.el.grid.appendChild(h('div', 'loading', 'Looking for your clips...')); }
    Promise.resolve().then(function () { return S.ctx.api.get('/api/clips' + (force ? '?t=' + Date.now() : '')); }).then(function (r) {
      if (!S || my !== S.seq) return;
      if (!r || r.ok === false) throw new Error((r && r.message) || 'bad');
      var raw = r.items != null ? r.items : (r.clips != null ? r.clips : (Array.isArray(r) ? r : null));
      if (raw == null) throw new Error('bad');
      S.items = asArr(raw).map(normClip).filter(function (x) { return x && x.id; });
      S.items.sort(function (a, b) { return (parseT(b.modified) || 0) - (parseT(a.modified) || 0); });
      renderTotals(clipTotals(r.totals, S.items));
      renderGrid();
      S.el.stamp.textContent = 'Updated ' + new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    }).catch(function () {
      if (!S || my !== S.seq) return;
      if (!S.items) { S.el.totals.innerHTML = ''; S.el.seg.hidden = true; S.el.grid.className = 'hg-clips-holder'; S.el.grid.innerHTML = ''; S.el.grid.appendChild(errorState()); }
      else toast('Could not refresh the clip list.', 'bad');
    }).then(function () { if (S && my === S.seq) S.el.refresh.disabled = false; });
  }

  function openFolder(b) {
    post('/api/launch', { id: S.folderId || FALLBACK_FOLDER_ID }, b, 'Opening your Videos folder on the Data drive.');
  }

  function render(container, ctx) {
    if (S) destroy();
    ensureCss();
    S = { ctx: ctx || {}, container: container, filter: 'all', items: null, seq: 0, folderId: null, el: {} };
    if (!S.ctx.api) S.ctx.api = { get: function () { return Promise.reject(new Error('offline')); } };
    container.innerHTML = '';
    var root = h('div', 'root');

    var head = h('div', 'head');
    var ht = h('div', 'head-text');
    ht.appendChild(h('h2', 'h1', 'Clips and screenshots'));
    ht.appendChild(h('p', 'sub', 'Your newest recordings and screenshots, from your Videos and Pictures folders.'));
    head.appendChild(ht);
    var tools = h('div', 'tools');
    var stamp = h('span', 'stamp', '');
    var refresh = btn('Refresh', 'refresh', 'ghost'); refresh.setAttribute('aria-label', 'Refresh the clip list');
    refresh.addEventListener('click', function () { load(true); });
    var folder = btn('Open clips folder', 'folder', 'primary');
    folder.addEventListener('click', function () { openFolder(folder); });
    tools.appendChild(stamp); tools.appendChild(refresh); tools.appendChild(folder);
    head.appendChild(tools);
    root.appendChild(head);

    var totals = h('div', 'totals');
    root.appendChild(totals);

    var seg = h('div', 'seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Show');
    var segBtns = [['all', 'All'], ['video', 'Videos'], ['image', 'Screenshots']].map(function (x) {
      var b = h('button', 'seg-btn'); b.type = 'button'; b.setAttribute('data-k', x[0]);
      b.appendChild(h('span', null, x[1])); b.appendChild(h('span', 'seg-n', ''));
      b.addEventListener('click', function () { S.filter = x[0]; renderGrid(); });
      seg.appendChild(b); return b;
    });
    seg.hidden = true;
    root.appendChild(seg);

    var grid = h('div', 'holder');
    root.appendChild(grid);
    container.appendChild(root);

    S.el = { root: root, totals: totals, grid: grid, seg: seg, segBtns: segBtns, refresh: refresh, stamp: stamp };
    findFolderId();
    load(false);
    S.timer = setInterval(function () { if (!document.hidden) load(false); }, 60000);
  }

  function destroy() {
    if (!S) return;
    if (S.timer) clearInterval(S.timer);
    try { if (S.el.root && S.el.root.parentNode) S.el.root.parentNode.removeChild(S.el.root); } catch (_) { }
    S = null;
  }

  window.HGViews.clips = { title: 'Clips', icon: ICON, render: render, destroy: destroy };
})();
