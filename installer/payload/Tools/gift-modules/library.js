/* PC Manager - LAUNCHERS view (the Games page). Offline. Shows game launchers only, never individual titles.
   Data: GET /api/apps (group 'games', available), opened with ctx.launch(id) (POST /api/launch {id}).
   Drive space: /api/status or /api/sensors drives; game file totals per drive come from /api/games sizes (no names shown). */
(function () {
  'use strict';
  window.HGViews = window.HGViews || {};
  const SRC = (document.currentScript && document.currentScript.src) || '';

  function ensureCss() {
    if (document.getElementById('hg-lib-css') || SRC.split('?')[0].slice(-11) !== '/library.js') return;  /* bundled build: CSS is already in the page */
    const l = document.createElement('link');
    l.id = 'hg-lib-css'; l.rel = 'stylesheet'; l.href = SRC.replace(/library\.js(\?.*)?$/, 'library.css');
    document.head.appendChild(l);
  }

  const SV = p => '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  const ICON = SV('<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 21h8M12 18v3"/><path d="M10 8.5v5l4-2.5z"/>');
  const GLYPH = {
    store: SV('<path d="M4 8h16l-1.2 11a2 2 0 0 1-2 1.8H7.2a2 2 0 0 1-2-1.8z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>'),
    shield: SV('<path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>'),
    play: SV('<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l5.5-3.5z"/>'),
    cube: SV('<path d="M12 2.5l8.5 4.8v9.4L12 21.5l-8.5-4.8V7.3z"/><path d="M12 12l8.5-4.7M12 12v9.5M12 12L3.5 7.3"/>'),
    pad: SV('<path d="M6.5 7h11a4 4 0 0 1 3.9 4.9l-1.1 4.8a2.6 2.6 0 0 1-4.4 1.2L13.6 16h-3.2l-2.3 1.9a2.6 2.6 0 0 1-4.4-1.2l-1.1-4.8A4 4 0 0 1 6.5 7z"/><path d="M7.5 10.5v3M6 12h3"/>')
  };
  /* Known launchers: id (and aliases) -> short plain description. Order here is the display order. */
  const KNOWN = [
    { id: 'steam', name: 'Steam', glyph: 'store', what: 'The biggest PC game store and library.' },
    { id: 'epic', alt: ['epic-games', 'epicgames'], name: 'Epic Games', glyph: 'store', what: 'Epic\'s store, with free games every week.' },
    { id: 'battlenet', alt: ['battle.net', 'blizzard'], name: 'Battle.net', glyph: 'play', what: 'Blizzard\'s launcher.' },
    { id: 'riot', alt: ['riot-client'], name: 'Riot Client', glyph: 'shield', what: 'Riot\'s launcher. Its anti-cheat starts with Windows.' },
    { id: 'ea', alt: ['ea-app', 'origin'], name: 'EA app', glyph: 'play', what: 'EA\'s launcher.' },
    { id: 'ubisoft', alt: ['ubisoft-connect', 'uplay'], name: 'Ubisoft Connect', glyph: 'play', what: 'Ubisoft\'s launcher.' },
    { id: 'rockstar', alt: ['rockstar-launcher'], name: 'Rockstar', glyph: 'play', what: 'Rockstar Games Launcher.' },
    { id: 'minecraft-launcher', name: 'Minecraft Launcher', glyph: 'cube', what: 'Mojang\'s launcher, also used for updates.' },
    { id: 'xbox', alt: ['xbox-app', 'gamepass'], name: 'Xbox app', glyph: 'pad', what: 'Microsoft\'s store and PC Game Pass.' }
  ];
  const FAST = '{{FAST_DRIVE_JS}}';

  function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls.split(' ').map(c => 'hg-lib-' + c).join(' ');
    if (text != null) e.textContent = text;
    return e;
  }
  function asArr(x) {
    if (x == null) return [];
    if (Array.isArray(x)) return x;
    if (typeof x === 'object' && Array.isArray(x.value)) return x.value;
    if (typeof x === 'object') return [x];
    return [];
  }
  function n(v) { return v != null && v !== '' && isFinite(v) ? +v : null; }
  function gb(b) {
    if (b == null || !isFinite(b)) return 'size unknown';
    const g = b / 1073741824;
    if (g >= 1000) return (g / 1024).toFixed(2) + ' TB';
    if (g >= 10) return Math.round(g) + ' GB';
    if (g >= 1) return g.toFixed(1) + ' GB';
    return Math.max(1, Math.round(b / 1048576)) + ' MB';
  }
  function letterOf(v) { const m = /([A-Za-z])\s*:?\s*\\?$/.exec(String(v == null ? '' : v).trim()); return m ? m[1].toUpperCase() + ':' : null; }
  function slug(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function known(id, name) {
    const k = slug(id), nm = slug(name);
    return KNOWN.find(x => [x.id].concat(x.alt || []).some(a => slug(a) === k) || slug(x.name) === nm) || null;
  }
  /* Drive records come as {letter|letters[], totalBytes|totalGB, freeBytes|freeGB, usedBytes|usedGB}. */
  function normDrives(list) {
    const out = [], G = 1073741824;
    asArr(list).forEach(d => {
      if (!d || typeof d !== 'object') return;
      const letters = d.letter != null ? [d.letter] : asArr(d.letters);
      const total = n(d.totalBytes) != null ? +d.totalBytes : (n(d.totalGB) != null ? d.totalGB * G : null);
      const free = n(d.freeBytes) != null ? +d.freeBytes : (n(d.freeGB) != null ? d.freeGB * G : null);
      const used = n(d.usedBytes) != null ? +d.usedBytes : (n(d.usedGB) != null ? d.usedGB * G : null);
      letters.forEach(L => {
        const letter = letterOf(L); if (!letter || out.some(x => x.letter === letter)) return;
        out.push({ letter, label: d.label || null, totalBytes: total, freeBytes: free != null ? free : (total != null && used != null ? total - used : null), usedBytes: used });
      });
    });
    return out;
  }

  let S = null;

  function get(ctx, p) {
    if (!ctx || !ctx.api || typeof ctx.api.get !== 'function') return Promise.resolve(null);
    return Promise.resolve().then(() => ctx.api.get(p)).catch(() => null);
  }

  function load(ctx) {
    return Promise.all([get(ctx, '/api/apps'), get(ctx, '/api/games'), get(ctx, '/api/status')]).then(([apps, games, status]) => {
      const appList = asArr(Array.isArray(apps) ? apps : apps && (apps.apps || apps.items))
        .filter(a => a && typeof a === 'object' && a.id && /^games?$/i.test(String(a.group || a.category || '')));
      /* Per launcher: which drives hold its install folders. Per drive: total size of game files. No titles kept. */
      const byLauncher = {}, perDrive = {};
      asArr(games && (Array.isArray(games) ? games : games.games)).forEach(g => {
        if (!g || typeof g !== 'object') return;
        const d = letterOf(g.drive); if (!d) return;
        perDrive[d] = (perDrive[d] || 0) + (n(g.sizeBytes) || 0);
        const k = slug(g.launcher); if (!k) return;
        (byLauncher[k] = byLauncher[k] || new Set()).add(d);
      });
      let drives = normDrives(status && status.drives).filter(d => d.totalBytes);
      const done = drives.length ? Promise.resolve(drives) : get(ctx, '/api/sensors').then(r => normDrives(r && r.drives).filter(d => d.totalBytes));
      return done.then(dr => ({ apps: appList, byLauncher, perDrive, drives: dr, failed: apps == null }));
    });
  }

  function render(container, ctx) {
    destroy();
    ensureCss();
    const root = h('div', 'root');
    container.appendChild(root);
    S = { root, ctx: ctx || {}, alive: true };

    const head = h('div', 'head');
    const t = h('h1', 'h1'); t.innerHTML = ICON; t.appendChild(document.createTextNode(' Launchers'));
    const sub = h('p', 'sub', 'Loading your launchers...');
    head.append(t, sub);
    root.appendChild(head);
    const body = h('div', 'body');
    root.appendChild(body);

    load(ctx).then(data => {
      if (!S || !S.alive || S.root !== root) return;
      draw(body, sub, data);
    });
  }

  function draw(body, sub, data) {
    body.textContent = '';
    const rows = data.apps.map(a => {
      const k = known(a.id, a.name);
      return { id: a.id, name: (k && k.name) || a.name || a.id, what: (k && k.what) || 'Game launcher.', glyph: (k && k.glyph) || 'play', available: a.available !== false, order: k ? KNOWN.indexOf(k) : 99, key: slug(k ? k.id : a.id) };
    }).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
    const have = rows.filter(r => r.available), missing = rows.filter(r => !r.available);
    sub.textContent = have.length ? 'Open a launcher to play. ' + have.length + (have.length === 1 ? ' launcher' : ' launchers') + ' installed.' : 'No launchers found yet.';

    const sec = h('section', 'card launchers');
    if (!have.length) {
      sec.appendChild(h('p', 'note-plain', data.failed ? 'The launcher list could not be read right now. Close this window and open PC Manager again.' : 'Install Steam, Epic Games or another launcher and it shows up here.'));
    } else {
      const list = h('ul', 'lnch-list');
      have.forEach(r => list.appendChild(launcherRow(r, drivesFor(data.byLauncher, r))));
      sec.appendChild(list);
    }
    if (missing.length) sec.appendChild(h('p', 'missing', 'Not installed: ' + missing.map(r => r.name).join(', ') + '.'));
    body.appendChild(sec);

    const side = h('div', 'side');
    side.appendChild(driveSummary(data));
    side.appendChild(tip());
    body.appendChild(side);
  }

  /* /api/games tags each install with a short launcher id; match it to a launcher row by id or by name prefix. */
  function drivesFor(byLauncher, r) {
    const out = new Set(), ids = [slug(r.id), r.key, slug(r.name)];
    Object.keys(byLauncher).forEach(k => { if (ids.some(x => x === k || (k.length > 2 && x.indexOf(k) === 0))) byLauncher[k].forEach(d => out.add(d)); });
    return out.size ? out : null;
  }

  function launcherRow(r, drives) {
    const li = h('li', 'lnch');
    const ic = h('span', 'lnch-ico'); ic.innerHTML = GLYPH[r.glyph] || GLYPH.play;
    li.appendChild(ic);
    const main = h('div', 'lnch-main');
    const top = h('div', 'lnch-top');
    top.appendChild(h('span', 'lnch-name', r.name));
    const ds = drives ? Array.from(drives).sort() : [];
    if (ds.length) top.appendChild(h('span', 'chip ' + (ds.indexOf(FAST) >= 0 ? 'chip-fast' : 'chip-slow'), 'Games on ' + ds.join(' and ')));
    main.appendChild(top);
    main.appendChild(h('p', 'lnch-what', r.what));
    li.appendChild(main);
    const b = h('button', 'open', 'Open'); b.type = 'button';
    b.setAttribute('aria-label', 'Open ' + r.name);
    b.addEventListener('click', () => open(r, b));
    li.appendChild(b);
    return li;
  }

  function open(r, b) {
    if (!S || b.disabled) return;
    const ctx = S.ctx, toast = typeof ctx.toast === 'function' ? ctx.toast : (() => {});
    const go = typeof ctx.launch === 'function' ? ctx.launch(r.id) : (ctx.api && ctx.api.post ? ctx.api.post('/api/launch', { id: r.id }) : Promise.reject(new Error('offline')));
    b.disabled = true; b.textContent = 'Opening...';
    Promise.resolve(go).then(res => {
      if (res && res.ok === false) toast(res.message || ('Could not open ' + r.name + '.'), 'bad');
      else toast((res && res.message) || ('Opening ' + r.name + '.'), 'ok');
    }, () => toast('Could not open ' + r.name + '. The app\'s background part did not answer.', 'bad'))
      .then(() => setTimeout(() => { if (b.isConnected) { b.disabled = false; b.textContent = 'Open'; } }, 2500));
  }

  function driveSummary(data) {
    const wrap = h('section', 'card drives');
    wrap.appendChild(h('h2', 'h2', 'Drive space'));
    const drives = data.drives.slice().sort((a, b) => String(a.letter).localeCompare(String(b.letter)));
    const rows = h('div', 'drive-rows');
    let bars = 0;
    drives.forEach(d => {
      const mine = data.perDrive[d.letter] || 0;
      const row = h('div', 'drive');
      const top = h('div', 'drive-top');
      const name = h('span', 'drive-name', d.letter === FAST ? 'C: fast' : d.letter);
      if (d.label) name.appendChild(h('span', 'drive-label', ' ' + d.label));
      top.appendChild(name);
      top.appendChild(h('span', 'drive-free', gb(d.freeBytes) + ' free of ' + gb(d.totalBytes)));
      row.appendChild(top);
      const bar = h('div', 'bar'); bar.setAttribute('role', 'img');
      const used = Math.max(0, d.usedBytes != null ? d.usedBytes : d.totalBytes - (d.freeBytes || 0));
      const gpct = Math.min(100, (mine / d.totalBytes) * 100);
      const opct = Math.max(0, Math.min(100 - gpct, ((used - mine) / d.totalBytes) * 100));
      const a = h('span', 'bar-games'); a.style.width = gpct + '%';
      const o = h('span', 'bar-other'); o.style.width = opct + '%';
      bar.append(a, o); bars++;
      bar.setAttribute('aria-label', d.letter + ' game files ' + gb(mine) + ', other files ' + gb(Math.max(0, used - mine)) + ', free ' + gb(d.freeBytes));
      row.appendChild(bar);
      if (d.freeBytes / d.totalBytes < 0.1) row.appendChild(h('div', 'warn', 'Less than 10% free. Launchers update slower when a drive is this full.'));
      if (mine >= 100 * 1048576) row.appendChild(h('div', 'drive-games', 'Game files ' + gb(mine)));
      rows.appendChild(row);
    });
    if (!drives.length) rows.appendChild(h('p', 'note-plain', 'Drive sizes are not available right now.'));
    wrap.appendChild(rows);
    if (bars) {
      const legend = h('div', 'legend');
      legend.innerHTML = '<span class="hg-lib-key hg-lib-key-games"></span>Game files <span class="hg-lib-key hg-lib-key-other"></span>Other files <span class="hg-lib-key hg-lib-key-free"></span>Free';
      wrap.appendChild(legend);
    }
    return wrap;
  }

  function tip() {
    const wrap = h('section', 'card tip');
    wrap.appendChild(h('h2', 'h2', 'Tip'));
    wrap.appendChild(h('p', 'tip-text', 'Put the games you play most on C: for faster loading; everything else on {{GAMES_DRIVE}}.'));
    return wrap;
  }

  function destroy() {
    if (!S) return;
    S.alive = false;
    if (S.root && S.root.parentNode) S.root.parentNode.removeChild(S.root);
    S = null;
  }

  window.HGViews.library = { title: 'Launchers', icon: ICON, render, destroy };
})();
