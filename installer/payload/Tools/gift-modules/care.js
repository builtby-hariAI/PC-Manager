/* PC Manager: PC care views (Updates, Clean-up, PC Journal) and the "This week" dashboard card.
   Fully offline. Reads only the local helper API. Never deletes anything and never goes online:
   official update pages are plain links that open only when the owner clicks them. */
(function () {
  'use strict';
  const V = window.HGViews = window.HGViews || {};
  const DAY = 864e5, MIN = 6e4;

  /* ---------- small helpers ---------- */
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const has = v => v !== undefined && v !== null && v !== '' && !(typeof v === 'number' && !isFinite(v));
  const txt = (v, d) => (has(v) ? String(v) : (d || 'Unknown'));
  const num = v => (has(v) && isFinite(+v) ? +v : null);
  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function toDate(v) {
    if (!has(v)) return null;
    const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
    return isNaN(d) ? null : d;
  }
  const dayStart = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const dayDiff = (a, b) => Math.round((dayStart(a) - dayStart(b)) / DAY);
  const fmtDay = d => d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const fmtDate = d => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const fmtShort = d => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const fmtTime = d => d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  function ago(d, now) {
    const n = dayDiff(now, d);
    if (n <= 0) return 'today';
    if (n === 1) return 'yesterday';
    if (n < 45) return n + ' days ago';
    const m = Math.round(n / 30.4);
    if (m < 12) return m + ' months ago';
    const y = Math.round(n / 365);
    return y <= 1 ? 'about a year ago' : y + ' years ago';
  }
  function fmtBytes(b) {
    b = num(b);
    if (b == null || b < 0) return 'Unknown';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return (b >= 100 || i === 0 ? Math.round(b) : b.toFixed(1)) + ' ' + u[i];
  }
  function fmtDur(min) {
    min = Math.round(num(min) || 0);
    if (min < 60) return min + ' min';
    const h = Math.floor(min / 60), m = min % 60;
    return h + ' h' + (m ? ' ' + m + ' min' : '');
  }
  const fmtHours = min => { const h = min / 60; return (h < 10 ? h.toFixed(1) : Math.round(h)) + ' h'; };
  /* Arrays from the helper may arrive as a real array, a single object, or {value:[...],Count:n}. */
  function asArr(x) {
    if (x == null) return [];
    if (Array.isArray(x)) return x;
    if (typeof x === 'object' && Array.isArray(x.value)) return x.value;
    if (typeof x === 'object') return [x];
    return [];
  }
  function listOf(r, key) {
    if (r == null) return [];
    if (Array.isArray(r)) return r;
    if (typeof r !== 'object') return [];
    if (r[key] != null) return asArr(r[key]);
    if (r.items != null) return asArr(r.items);
    if (Array.isArray(r.value)) return r.value;
    return [];
  }
  /* Size of an item in bytes from bytes / sizeBytes / sizeMB / sizeGB. */
  function bytesOf(o) {
    if (!o) return null;
    if (num(o.bytes) != null) return +o.bytes;
    if (num(o.sizeBytes) != null) return +o.sizeBytes;
    if (num(o.sizeMB) != null) return +o.sizeMB * 1048576;
    if (num(o.sizeGB) != null) return +o.sizeGB * 1073741824;
    return null;
  }
  /* Updates: the helper sends windows / nvidia / apps[] / windowsUpdate; older pages expected items[]. */
  const LAUNCHERS = /steam|epic|battle\.?net|riot|ubisoft|rockstar|ea app|gog|xbox/i;
  function updateItems(r) {
    if (!r || typeof r !== 'object') return [];
    if (r.items != null) return asArr(r.items);
    const out = [];
    const slug = n => String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const ALIAS = { visualstudiocode: 'vscode', eaapp: 'ea', epicgames: 'epic', riotclient: 'riot', ubisoftconnect: 'ubisoft' };
    const idOf = n => { const k = slug(n); return ALIAS[k] || k; };
    const nv = r.nvidia;
    if (nv && typeof nv === 'object') out.push({ id: 'nvidia', category: 'driver', name: 'NVIDIA graphics driver', installed: nv.driver || nv.version || null, url: nv.url, note: [nv.gpu, nv.app ? 'Update from: ' + nv.app : ''].filter(Boolean).join('. '), lastUpdated: nv.lastUpdated || nv.date });
    const w = r.windows;
    if (w && typeof w === 'object') out.push({ id: 'windows', category: 'windows', name: 'Windows' + (w.edition ? ' (' + (w.edition === 'Core' ? 'Home' : w.edition) + ')' : ''), installed: [w.version, w.build ? 'build ' + w.build : ''].filter(Boolean).join(', ') || null, url: w.url, note: 'Windows Update installs new builds by itself.', lastUpdated: w.lastUpdated });
    asArr(r.apps).forEach(a => {
      if (!a || !has(a.name)) return;
      const inst = a.installed === false ? null : (has(a.version) ? a.version : (a.installed === true ? 'Version not shown' : (typeof a.installed === 'string' ? a.installed : null)));
      out.push({ id: a.id || idOf(a.name), category: a.category || (LAUNCHERS.test(a.name) ? 'launcher' : 'app'), name: a.name, installed: inst, url: a.url, lastUpdated: a.lastUpdated || a.date, note: a.note });
    });
    return out;
  }
  /* Microsoft Store updates arrive as "9NRZT3Q9R3DL-Microsoft.WindowsAppRuntime.2": drop the 12-character Store ID. */
  const cleanTitle = t => String(t == null ? '' : t).replace(/\b[0-9A-Z]{12}-(?=[A-Za-z])/g, '').trim();
  /* Same title more than once in a row: keep the newest and count the rest. */
  function collapseDupes(list, keyOf) {
    const out = [];
    list.forEach(x => {
      const last = out[out.length - 1];
      if (last && keyOf(last) === keyOf(x)) { last.times = (last.times || 1) + 1; return; }
      out.push(Object.assign({}, x));
    });
    return out;
  }
  const timesTxt = n => n > 1 ? ` <span class="hg-care-muted">(${n} times)</span>` : '';
  /* Row icons (instead of initials) */
  const ROWIC = {
    driver: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/></svg>',
    windows: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 5.5l8-1.2V11H3zM13 4l8-1.2V11h-8zM3 13h8v6.7l-8-1.2zM13 13h8v8.2l-8-1.2z"/></svg>',
    launcher: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9h12a4 4 0 0 1 4 4v1a3 3 0 0 1-5.2 2L15 14H9l-1.8 2A3 3 0 0 1 2 14v-1a4 4 0 0 1 4-4z"/><path d="M7 11v3M5.5 12.5h3M16 12h.01M18 13.5h.01"/></svg>',
    app: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>'
  };
  /* The setup PC clock was wrong for a while, so a few records are stamped later than now. Never show an impossible future time. */
  function notFuture(d, now) {
    if (!d) return { d: null, off: false };
    const n = now ? (now.getTime ? now.getTime() : +now) : Date.now();
    return d.getTime() > n + 60000 ? { d: new Date(n), off: true } : { d: d, off: false };
  }
  function tempText(ctx, c) {
    try { if (ctx && typeof ctx.temp === 'function') { const t = ctx.temp(c); if (has(t)) return String(t); } } catch (e) { /* fall through */ }
    return Math.round(c) + ' °C / ' + Math.round(c * 9 / 5 + 32) + ' °F';
  }

  /* ---------- API access: never throws, resolves null on any problem ---------- */
  function get(ctx, path) {
    try {
      if (!ctx || !ctx.api || typeof ctx.api.get !== 'function') return Promise.resolve(null);
      const p = Promise.resolve(ctx.api.get(path));
      const t = new Promise(r => setTimeout(() => r(null), 10000));
      return Promise.race([p, t]).then(r => (r == null || r.ok === false ? null : r), () => null);
    } catch (e) { return Promise.resolve(null); }
  }
  function toast(ctx, m) { try { if (ctx && typeof ctx.toast === 'function') ctx.toast(m); } catch (e) { /* ignore */ } }
  function action(ctx, id, extra, okMsg) {
    let p;
    try { p = ctx && ctx.api && typeof ctx.api.post === 'function' ? Promise.resolve(ctx.api.post('/api/action', Object.assign({ id }, extra || {}))) : Promise.reject(); }
    catch (e) { p = Promise.reject(e); }
    return p.then(r => toast(ctx, r && r.ok === false ? (r.message || "Couldn't open that one.") : okMsg),
      () => toast(ctx, "Couldn't open that. Is the app running?"));
  }

  /* ---------- info buttons and their popover ---------- */
  let pop = null, popFor = null, popWired = false;
  function closePop() {
    if (pop) pop.remove();
    if (popFor) popFor.setAttribute('aria-expanded', 'false');
    pop = popFor = null;
  }
  function wirePop() {
    if (popWired) return;
    popWired = true;
    document.addEventListener('click', e => { if (pop && !pop.contains(e.target) && e.target !== popFor) closePop(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closePop(); });
    window.addEventListener('scroll', closePop, true);
    window.addEventListener('resize', closePop);
  }
  function openPop(btn, text) {
    if (popFor === btn) return closePop();
    closePop(); wirePop();
    pop = el('div', 'hg-care-pop');
    pop.setAttribute('role', 'tooltip');
    pop.textContent = text;
    document.body.appendChild(pop);
    const r = btn.getBoundingClientRect(), w = Math.min(300, window.innerWidth - 24);
    pop.style.width = w + 'px';
    pop.style.left = Math.min(Math.max(12, r.left + r.width / 2 - w / 2), window.innerWidth - w - 12) + 'px';
    let y = r.bottom + 6;
    if (y + pop.offsetHeight > window.innerHeight - 8) y = Math.max(8, r.top - 6 - pop.offsetHeight);
    pop.style.top = y + 'px';
    popFor = btn;
    btn.setAttribute('aria-expanded', 'true');
  }
  /* Uses ctx.info(id) if the host supplies a node or text for that id, else our own plain-words text. */
  function info(ctx, id, text, label) {
    let r = null;
    try { r = ctx && typeof ctx.info === 'function' ? ctx.info(id) : null; } catch (e) { r = null; }
    if (r && r.nodeType === 1) return r;
    const t = typeof r === 'string' && r.trim() ? r : (r && typeof r.text === 'string' && r.text) || text;
    const b = el('button', 'hg-care-i', 'ⓘ');
    b.type = 'button';
    b.title = t;
    b.setAttribute('aria-label', 'What is ' + (label || 'this') + '?');
    b.setAttribute('aria-expanded', 'false');
    b.addEventListener('click', e => { e.stopPropagation(); openPop(b, t); });
    return b;
  }

  /* ---------- shared pieces ---------- */
  const ICON = {
    updates: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v4h-4"/><path d="M12 8v4l3 2"/></svg>',
    cleanup: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v5M14 11v5"/></svg>',
    journal: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h11a2 2 0 0 1 2 2v16H7a2 2 0 0 1-2-2V4a1 1 0 0 1 1-1z"/><path d="M9 8h6M9 12h6M9 16h3"/></svg>',
    week: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    lock: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
    shield: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/></svg>',
    restart: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.34-5.66"/><path d="M4 4v4h4"/></svg>',
    ext: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>'
  };
  const HEAD_IC = { 'Updates': 'updates', 'Clean-up': 'cleanup', 'PC Journal': 'journal', 'This week': 'week' };
  function head(title, sub) {
    const ic = ICON[HEAD_IC[title]] || '';
    return el('header', 'hg-care-head', `<h2>${ic ? `<span class="hg-care-h2i">${ic}</span>` : ''}${esc(title)}</h2>` + (sub ? `<p class="hg-care-sub">${esc(sub)}</p>` : ''));
  }
  function banner(kind, icon, html) {
    const b = el('div', 'hg-care-banner hg-care-banner-' + kind);
    b.appendChild(el('span', 'hg-care-banner-ic', icon));
    b.appendChild(el('div', 'hg-care-banner-tx', html));
    return b;
  }
  function empty(title, body) {
    const d = el('div', 'hg-care-empty', `<strong>${esc(title)}</strong><span>${esc(body)}</span>`);
    if (body === HELPER_DOWN) { // the helper may just be restarting: offer a retry instead of a dead end
      const b = el('button', 'hg-care-btn', '<span>Try again</span>'); b.type = 'button';
      b.addEventListener('click', () => b.dispatchEvent(new CustomEvent('hg-care-retry', { bubbles: true })));
      d.appendChild(b);
    }
    return d;
  }
  const HELPER_DOWN = "The app\'s background part on this PC didn't answer. Close and reopen the app, then try again.";
  function loading(c) { c.appendChild(el('div', 'hg-care-loading', '<span></span><span></span><span></span>')); }
  function btnIcon(label) {
    const k = /windows update/i.test(label) ? 'updates' : /disk cleanup|temporary|storage/i.test(label) ? 'cleanup' : /^show more/i.test(label) ? '' : /^open/i.test(label) ? 'ext' : '';
    return k && ICON[k] ? ICON[k].replace(/width="\d+" height="\d+"/, 'width="16" height="16"') : '';
  }
  function button(label, cls, onClick) {
    const b = el('button', 'hg-care-btn' + (cls ? ' ' + cls : ''), btnIcon(label) + `<span>${esc(label)}</span>`);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  function safeUrl(u) { return typeof u === 'string' && /^https:\/\//i.test(u) ? u : null; }

  /* A view wrapper: one live render at a time, late responses are ignored after destroy(). */
  function makeView(def, body) {
    let st = null;
    def.render = function (container, ctx) {
      def.destroy();
      st = { alive: true, cleanups: [], container };
      const root = el('div', 'hg-care hg-care-' + def.kind);
      container.textContent = '';
      container.appendChild(root);
      root.addEventListener('hg-care-retry', () => setTimeout(() => def.render(container, ctx), 0));
      try { body(root, ctx || {}, st); }
      catch (e) { root.textContent = ''; root.appendChild(empty('Something went wrong showing this page', 'Try switching to another page and back.')); }
    };
    def.destroy = function () {
      closePop();
      if (!st) return;
      st.alive = false;
      st.cleanups.forEach(f => { try { f(); } catch (e) { /* ignore */ } });
      if (st.container) st.container.textContent = '';
      st = null;
    };
    return def;
  }

  /* =====================================================================
     1. Updates
     ===================================================================== */
  const CAT = {
    driver: { title: 'Drivers', about: 'Drivers let Windows talk to your hardware. The graphics driver matters most for games.' },
    windows: { title: 'Windows', about: 'Windows keeps itself up to date in the background. You only need to step in when it asks for a restart.' },
    app: { title: 'Apps', about: 'Apps Hari set up for you. Most of them tell you when a new version is ready.' },
    launcher: { title: 'Game launchers', about: 'Game launchers update themselves whenever you open them, so there is usually nothing to do here.' }
  };
  const CAT_ORDER = ['driver', 'windows', 'app', 'launcher'];
  const ITEM_INFO = {
    nvidia: 'The NVIDIA driver runs your graphics card. New versions often make new games run smoother. The NVIDIA app can install updates for you, or use the official page.',
    windows: 'This is your Windows version number (the "build"). Windows Update installs new builds and security fixes by itself.',
    vscode: 'Visual Studio Code is a code editor. It updates itself and shows a small badge on the gear icon when an update is ready.',
    ollama: 'Ollama runs AI models locally on this PC. It shows a notice in the system tray when a new version is ready.',
    steam: 'Steam updates itself every time it starts. Games inside Steam update automatically too.',
    epic: 'The Epic Games Launcher updates itself when you open it.',
    ea: 'The EA app updates itself when you open it.',
    ubisoft: 'Ubisoft Connect updates itself when you open it.',
    battlenet: 'Battle.net updates itself when you open it.',
    gog: 'GOG Galaxy updates itself when you open it.',
    riot: 'The Riot Client updates itself and your Riot games when you open it.',
    xbox: 'The Xbox app is updated through the Microsoft Store.'
  };
  const UPDATE_ID = 'care.updates.';

  function renderUpdates(root, ctx, st) {
    root.appendChild(head('Updates', "What's installed on this PC, and where to find the official update."));
    root.appendChild(banner('info', ICON.lock, "<strong>Checks only what's installed on this PC.</strong> Nothing goes online by itself. The official links open only when you click them."));
    const body = el('div', 'hg-care-body');
    root.appendChild(body);
    loading(body);

    get(ctx, '/api/updates').then(r => {
      if (!st.alive) return;
      body.textContent = '';
      const items = updateItems(r).filter(it => it && has(it.name));
      if (!r) { body.appendChild(empty("Couldn't read update info", HELPER_DOWN)); return; }
      const now = new Date();
      const wu = (r.windowsUpdate && typeof r.windowsUpdate === 'object') ? r.windowsUpdate : {};
      const pending = r.pendingRestart === true || (r.pendingRestart && r.pendingRestart.pending === true) || wu.restartPending === true;
      if (pending) {
        const reason = has(r.pendingRestartReason) ? esc(r.pendingRestartReason) : 'Windows finished installing an update and needs a restart to complete it.';
        const b = banner('warn', ICON.restart, `<strong>A restart is waiting.</strong> ${reason} Save your work first; restarting whenever it suits you is fine.`);
        b.appendChild(button('Open Windows Update', 'hg-care-btn-primary', () => action(ctx, 'open-update', null, 'Opening Windows Update')));
        body.appendChild(b);
      }
      if (!items.length) body.appendChild(empty('No installed versions found', 'The app\'s background part answered but listed nothing. Try again later.'));

      const groups = {};
      items.forEach(it => {
        const c = CAT[it.category] ? it.category : 'app';
        (groups[c] = groups[c] || []).push(it);
      });
      CAT_ORDER.forEach(c => {
        if (!groups[c]) return;
        const card = el('section', 'hg-care-card');
        const h = el('h3', 'hg-care-h3', esc(CAT[c].title));
        h.appendChild(info(ctx, UPDATE_ID + 'cat.' + c, CAT[c].about, CAT[c].title));
        card.appendChild(h);
        const ul = el('ul', 'hg-care-list');
        groups[c].forEach(it => ul.appendChild(updateRow(ctx, it, now)));
        card.appendChild(ul);
        body.appendChild(card);
      });

      const hist = (r.windowsHistory != null ? listOf(r.windowsHistory, 'items') : listOf(wu, 'recent')).filter(x => x && has(x.title));
      const hcard = el('section', 'hg-care-card');
      const hh = el('h3', 'hg-care-h3', 'Recent Windows updates on this PC');
      hh.appendChild(info(ctx, UPDATE_ID + 'history', "Windows keeps its own list of updates it has installed. This is read from that list on this PC, so it's always accurate and never needs the internet.", 'Windows update history'));
      hcard.appendChild(hh);
      if (!hist.length) hcard.appendChild(empty('No update history found', 'Windows has not recorded any updates yet, or the list could not be read.'));
      else {
        const ul = el('ul', 'hg-care-hist');
        collapseDupes(hist.map(x => Object.assign({}, x, { title: cleanTitle(x.title) })), x => x.title + '|' + String(x.result || '')).slice(0, 8).forEach(x => {
          const nf = notFuture(toDate(x.date || x.time), now), d = nf.d;
          const res = String(x.result || 'Succeeded');
          const bad = /fail|error/i.test(res);
          const li = el('li', '', `<span class="hg-care-hist-t">${esc(x.title)}${timesTxt(x.times)}${has(x.kb) ? ` <span class="hg-care-muted">${esc(String(x.kb).replace(/^(?!KB)/i, 'KB'))}</span>` : ''}</span>` +
            `<span class="hg-care-hist-m"><span class="hg-care-tag ${bad ? 'hg-care-tag-bad' : 'hg-care-tag-ok'}">${esc(bad ? 'Failed' : 'Installed')}</span>` +
            `<span class="hg-care-muted">${d ? (nf.off ? 'Earlier (clock was off)' : esc(fmtDate(d))) : 'Date unknown'}</span></span>`);
          ul.appendChild(li);
        });
        hcard.appendChild(ul);
      }
      body.appendChild(hcard);

      const ca = toDate(r.checkedAt || r.generated || r.scannedAt);
      body.appendChild(el('p', 'hg-care-foot', `Read from this PC${ca ? ' at ' + esc(fmtTime(ca)) + ' on ' + esc(fmtDay(ca)) : ''}. PC Manager never downloads or installs anything.`));
    });
  }
  function updateRow(ctx, it, now) {
    const li = el('li', 'hg-care-row');
    const main = el('div', 'hg-care-row-main');
    main.appendChild(el('span', 'hg-care-appic', ROWIC[it.category] || ROWIC.app));
    const nameWrap = el('div', '');
    const name = el('div', 'hg-care-row-name', esc(it.name));
    name.appendChild(info(ctx, UPDATE_ID + (it.id || it.name), it.about || ITEM_INFO[it.id] || (CAT[it.category] || CAT.app).about, it.name));
    nameWrap.appendChild(name);
    if (has(it.note)) nameWrap.appendChild(el('div', 'hg-care-row-note', esc(it.note)));
    main.appendChild(nameWrap);
    li.appendChild(main);

    const d = toDate(it.lastUpdated);
    const installed = has(it.installed) ? esc(it.installed) : '<span class="hg-care-muted">Not found on this PC</span>';
    li.appendChild(el('div', 'hg-care-row-meta',
      `<div><span class="hg-care-k">Installed</span><span class="hg-care-v hg-care-mono hg-care-nowrap" title="${esc(String(it.installed || ''))}">${installed}</span></div>` +
      (d ? `<div><span class="hg-care-k">Last updated</span><span class="hg-care-v">${esc(fmtDate(d))} <span class="hg-care-muted">(${esc(ago(d, now))})</span></span></div>` : '<div></div>')));

    const end = el('div', 'hg-care-row-end');
    const days = d ? (now - d.getTime()) / 864e5 : null;
    const pill = !has(it.installed) ? ['hg-care-tag-muted', 'Not found'] : days == null ? null : days <= 31 ? ['hg-care-tag-ok', 'Recent'] : ['hg-care-tag-warn', 'Over a month'];
    if (pill) end.appendChild(el('span', 'hg-care-tag ' + pill[0], esc(pill[1])));
    const url = safeUrl(it.url);
    if (url) {
      const a = el('a', 'hg-care-link', 'Official page ' + ICON.ext);
      a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.title = url;
      end.appendChild(a);
    } else if (it.id === 'windows' || /^ms-settings:windowsupdate/i.test(String(it.url || ''))) {
      end.appendChild(button('Open Windows Update', '', () => action(ctx, 'open-update', null, 'Opening Windows Update')));
    } else end.appendChild(el('span', 'hg-care-link hg-care-link-none', 'No official page'));
    li.appendChild(end);
    return li;
  }

  /* =====================================================================
     2. Clean-up (safe only, never deletes)
     ===================================================================== */
  const CLEAN = {
    temp: {
      safe: 'ok', label: 'Safe to clear',
      about: 'Leftover files apps make while they work. Windows can clear them safely.',
      how: 'Open Temporary files, tick "Temporary files", then click Remove files. Anything still in use is skipped automatically.',
      btn: ['Open Temporary files', 'open-storage']
    },
    recycle: {
      safe: 'ok', label: 'Safe once checked',
      about: 'Files you already deleted. They stay here until the bin is emptied, in case you change your mind.',
      how: 'Have a quick look first. Then right-click the Recycle Bin on the desktop and pick Empty Recycle Bin, or tick it in Temporary files.',
      btn: ['Open Temporary files', 'open-storage']
    },
    shader: {
      safe: 'warn', label: 'Best left alone',
      about: 'Saved graphics work from your games, so they load faster and stutter less.',
      how: 'No need to clear it. NVIDIA manages its size, and clearing it makes the next game launch stutter while it rebuilds. Only clear it if a support page asks you to.',
      btn: ['Open the folder', 'open-folder']
    },
    downloads: {
      safe: 'mine', label: 'Your files',
      about: 'Everything you have downloaded. These are yours, so only you can decide.',
      how: 'Open the folder, sort by size or date, and delete installers and files you no longer need. Deleted files go to the Recycle Bin first.',
      btn: ['Open Downloads', 'open-folder']
    },
    ai: {
      safe: 'mine', label: 'Your files',
      about: 'Pictures and files your local AI tools have made on this PC.',
      how: 'Open the folder and keep what you like. Delete the rest by hand; it goes to the Recycle Bin first.',
      btn: ['Open the folder', 'open-folder']
    }
  };
  const CLEAN_ORDER = ['temp', 'recycle', 'shader', 'downloads', 'ai'];
  const SAFE_CLS = { ok: 'hg-care-tag-ok', warn: 'hg-care-tag-warn', mine: 'hg-care-tag-info' };

  function renderCleanup(root, ctx, st) {
    root.appendChild(head('Clean-up', 'Where space is going, and the safe Windows tools to free it up.'));
    root.appendChild(banner('ok', ICON.shield, "<strong>This app never deletes anything.</strong> The buttons only open Windows' own tools, the folder, or the Mole cleaner, which asks before it removes anything. You stay in charge of every file."));
    const tools = el('div', 'hg-care-actions');
    tools.appendChild(button('Open Storage settings', 'hg-care-btn-primary', () => action(ctx, 'open-storage', null, 'Opening Storage settings')));
    tools.appendChild(button('Open Disk Cleanup', '', () => action(ctx, 'open-diskcleanup', null, 'Opening Disk Cleanup')));
    tools.appendChild(info(ctx, 'care.cleanup.tools', 'Storage settings shows what takes up space and has a "Temporary files" page with tick boxes. Disk Cleanup is the classic Windows tool that does the same job. Both are built into Windows and only remove files that are safe to remove.', 'the Windows clean-up tools'));
    root.appendChild(tools);

    const drives = el('section', 'hg-care-card');
    const dh = el('h3', 'hg-care-h3', 'Free space');
    dh.appendChild(info(ctx, 'care.cleanup.drives', 'C: is where Windows and apps live. {{GAMES_DRIVE}} is the games drive. Keeping at least 10% free on each keeps the PC quick.', 'free space'));
    drives.appendChild(dh);
    const dbody = el('div', 'hg-care-drives');
    drives.appendChild(dbody);
    loading(dbody);
    root.appendChild(drives);

    const card = el('section', 'hg-care-card');
    const ch = el('h3', 'hg-care-h3', 'What can be cleared');
    ch.appendChild(info(ctx, 'care.cleanup.items', 'Sizes are read from this PC each time you open this page. Bars compare the items with each other.', 'these sizes'));
    card.appendChild(ch);
    const list = el('div', 'hg-care-clean');
    card.appendChild(list);
    loading(list);
    root.appendChild(card);

    get(ctx, '/api/status').then(r => {
      if (!st.alive) return;
      dbody.textContent = '';
      const GB = 1073741824;
      const ds = listOf(r, 'drives').map(d => d && Object.assign({}, d, {
        totalBytes: num(d.totalBytes) != null ? +d.totalBytes : num(d.totalGB) != null ? +d.totalGB * GB : null,
        freeBytes: num(d.freeBytes) != null ? +d.freeBytes : num(d.freeGB) != null ? +d.freeGB * GB : null
      })).filter(d => d && num(d.totalBytes) > 0 && num(d.freeBytes) != null);
      if (!ds.length) { dbody.appendChild(empty('Free space not available', r ? 'The app\'s background part did not report any drives.' : HELPER_DOWN)); return; }
      ds.sort((a, b) => String(a.letter).localeCompare(String(b.letter))).forEach(d => {
        const tot = +d.totalBytes, free = Math.min(tot, +d.freeBytes), pct = free / tot * 100;
        const lvl = pct < 5 ? 'bad' : pct < 10 ? 'warn' : 'ok';
        const letter = String(d.letter || '?').replace(/[:\\]+$/, '');
        const row = el('div', 'hg-care-drive',
          `<div class="hg-care-drive-top"><span><strong>${esc(letter)}:</strong> <span class="hg-care-muted">${esc(txt(d.label, letter === 'C' ? 'Windows' : 'Drive'))}</span></span>` +
          `<span class="hg-care-v">${esc(fmtBytes(free))} free of ${esc(fmtBytes(tot))}</span></div>` +
          `<div class="hg-care-meter" role="img" aria-label="${esc(letter)}: ${Math.round(100 - pct)}% used"><span class="hg-care-fill-${lvl}" style="width:${(100 - pct).toFixed(1)}%"></span></div>` +
          (lvl !== 'ok' ? `<div class="hg-care-row-note hg-care-${lvl}">Getting full. Storage settings can show what is taking the space.</div>` : ''));
        dbody.appendChild(row);
      });
    });

    get(ctx, '/api/cleanup').then(r => {
      if (!st.alive) return;
      list.textContent = '';
      const items = listOf(r, 'items').filter(it => it && has(it.id));
      if (!items.length) { list.appendChild(empty('Sizes not available', r ? 'The app\'s background part did not report any folders to look at.' : HELPER_DOWN)); return; }
      items.sort((a, b) => (CLEAN_ORDER.indexOf(a.id) + 99) % 99 - (CLEAN_ORDER.indexOf(b.id) + 99) % 99);
      const max = Math.max(1, ...items.map(i => bytesOf(i) || 0));
      let total = 0;
      items.forEach(it => {
        const ck = CLEAN[it.id] ? it.id : /shader|dxcache|glcache|^nv-/i.test(it.id) ? 'shader' : /^ai/i.test(it.id) ? 'ai' : /recycle/i.test(it.id) ? 'recycle' : /temp/i.test(it.id) ? 'temp' : /download/i.test(it.id) ? 'downloads' : null;
        const d = CLEAN[ck] || { safe: 'mine', label: 'Check first', about: it.about || 'Files stored on this PC.', how: it.how || 'Open the folder and decide for yourself what to keep.', btn: ['Open the folder', 'open-folder'] };
        const b = it.exists === false ? null : bytesOf(it);
        if (b != null) total += b;
        const row = el('div', 'hg-care-clean-row');
        const top = el('div', 'hg-care-clean-top');
        const nm = el('div', 'hg-care-row-name', esc(txt(it.name, it.id)));
        nm.appendChild(info(ctx, 'care.cleanup.' + it.id, d.about, txt(it.name, it.id)));
        top.appendChild(nm);
        top.appendChild(el('span', 'hg-care-tag ' + SAFE_CLS[d.safe], esc(d.label)));
        top.appendChild(el('span', 'hg-care-v hg-care-size', b == null ? '<span class="hg-care-muted">Size unknown</span>' : esc(fmtBytes(b)) + (has(it.files) ? ` <span class="hg-care-muted">(${esc(Number(it.files).toLocaleString())} files)</span>` : '')));
        row.appendChild(top);
        row.appendChild(el('div', 'hg-care-meter hg-care-meter-thin', `<span class="hg-care-fill-${d.safe === 'ok' ? 'accent' : 'muted'}" style="width:${b ? Math.max(1, b / max * 100).toFixed(1) : 0}%"></span>`));
        row.appendChild(el('p', 'hg-care-how', esc(d.how)));
        if (has(it.path)) row.appendChild(el('div', 'hg-care-path hg-care-mono', esc(it.path)));
        const acts = el('div', 'hg-care-actions');
        const fx = it.fixAction && typeof it.fixAction === 'object' ? it.fixAction : null;
        if (fx && fx.type === 'launch' && has(fx.id)) {
          acts.appendChild(button(d.btn[1] === 'open-folder' ? d.btn[0] : 'Open the folder', '', () => {
            let p; try { p = ctx && typeof ctx.launch === 'function' ? Promise.resolve(ctx.launch(fx.id)) : Promise.reject(); } catch (e) { p = Promise.reject(e); }
            p.then(x => toast(ctx, x && x.ok === false ? (x.message || "Couldn't open it.") : 'Opening the folder'), () => toast(ctx, "Couldn't open it. Is the app running?"));
          }));
        } else if (fx && has(fx.id)) {
          const lbl = fx.id === 'open-diskcleanup' ? 'Open Disk Cleanup' : fx.id === 'open-storage' ? 'Open Temporary files' : d.btn[0];
          acts.appendChild(button(lbl, '', () => action(ctx, fx.id, null, 'Opening ' + lbl.replace(/^Open /, ''))));
        } else if (d.btn[1] !== 'open-folder') {
          const act = d.btn[1];
          acts.appendChild(button(d.btn[0], '', () => action(ctx, act, null, 'Opening Temporary files')));
        }
        if (acts.childNodes.length) row.appendChild(acts);
        list.appendChild(row);
      });
      card.appendChild(el('p', 'hg-care-foot', `About ${esc(fmtBytes(total))} in total across these places. Measured on this PC; nothing was changed.`));
    });

    /* Mole cleaner card: only shown when the helper reports Mole as installed. */
    get(ctx, '/api/apps').then(r => {
      if (!st.alive) return;
      const avail = {};
      listOf(r, 'apps').forEach(a => { if (a && a.available) avail[a.id] = true; });
      const rows = MOLE.filter(m => avail[m.id]);
      if (rows.length) root.appendChild(moleCard(ctx, rows));
    });
  }

  /* ---------- Mole cleaner (free, open-source, runs in its own window) ---------- */
  const MOLE = [
    { id: 'mole-clean', label: 'Clean', icon: 'broom', sub: 'Caches and junk files',
      about: 'Clean looks for caches, temporary files and other junk that apps leave behind. First it shows you the list and how much space you would get back. Nothing is removed until you type y in the Mole window to say yes.' },
    { id: 'mole-analyze', label: 'Analyze disk', icon: 'disk', sub: 'See what is using space',
      about: 'Analyze disk shows which folders and files take up the most space, like a map of the drive. It is for looking only. It removes nothing unless you pick a file yourself and confirm, and then the file goes to the Recycle Bin. Press Q to close it.' },
    { id: 'mole-uninstall', label: 'Uninstall apps', icon: 'apps', sub: 'Remove apps and their leftovers',
      about: 'Uninstall apps lists the programs on this PC. Pick one and Mole removes it together with the leftover files it would normally leave behind. Mole shows what it will remove and asks before it does anything.' }
  ];
  const MOLE_ICON = {
    mole: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 21l5-5"/><path d="M14.5 4.5l5 5"/><path d="M8 16l2.5-6.5L17 7l-2.5 6.5z"/><path d="M5 5l1 2 2 1-2 1-1 2-1-2-2-1 2-1z"/></svg>',
    broom: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4l6 6"/><path d="M17 7l-6 6"/><path d="M11 13l-6 2-1 5 5-1 2-6z"/></svg>',
    disk: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3v9h9"/></svg>',
    apps: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><path d="M14 17h6"/></svg>'
  };
  function moleCard(ctx, rows) {
    const card = el('section', 'hg-care-card hg-care-mole');
    const h = el('h3', 'hg-care-h3', `<span class="hg-care-mole-ic">${MOLE_ICON.mole}</span>Mole cleaner`);
    h.appendChild(info(ctx, 'care.cleanup.mole', 'Mole is a free, open-source clean-up tool installed on this PC. Each button opens it in its own window, where it shows what it found. Mole always asks before it removes anything, so you can just look and close the window.', 'Mole'));
    card.appendChild(h);
    card.appendChild(el('p', 'hg-care-how', 'Opens in its own window. Mole shows you what it found and asks before it removes anything.'));
    const grid = el('div', 'hg-care-mole-grid');
    rows.forEach(m => {
      const cell = el('div', 'hg-care-mole-row');
      const b = el('button', 'hg-care-btn' + (m.id === 'mole-clean' ? ' hg-care-btn-primary' : ''), `${MOLE_ICON[m.icon]}<span>${esc(m.label)}</span>`);
      b.type = 'button';
      b.addEventListener('click', () => {
        let p;
        try { p = ctx && typeof ctx.launch === 'function' ? Promise.resolve(ctx.launch(m.id)) : Promise.reject(); }
        catch (e) { p = Promise.reject(e); }
        p.then(r => toast(ctx, r && r.ok === false ? (r.message || "Couldn't open Mole.") : 'Opening Mole in its own window'),
          () => toast(ctx, "Couldn't open Mole. Is the app running?"));
      });
      cell.appendChild(b);
      cell.appendChild(info(ctx, 'care.cleanup.' + m.id, m.about, 'Mole ' + m.label));
      cell.appendChild(el('span', 'hg-care-muted hg-care-mole-sub', esc(m.sub)));
      grid.appendChild(cell);
    });
    card.appendChild(grid);
    return card;
  }

  /* =====================================================================
     3. PC Journal
     ===================================================================== */
  const JTYPES = {
    'app-install': { label: 'App installed', about: 'A new app was installed on this PC.' },
    'app-uninstall': { label: 'App removed', about: 'An app was uninstalled from this PC.' },
    'driver-update': { label: 'Driver update', about: 'A driver (usually the NVIDIA graphics driver) was updated. If games act up right after one, this is a good clue.' },
    'windows-update': { label: 'Windows update', about: 'Windows installed an update. Taken from Windows\' own update list on this PC.' },
    crash: { label: 'Crash', about: 'An app or game closed unexpectedly. Open it to see the details PC Manager saved in Stats.' },
    record: { label: 'Record', about: 'A new high temperature was recorded. Hot is normal while gaming; the Stats page shows what is safe.' },
    benchmark: { label: 'Benchmark', about: 'A benchmark was run to measure how fast the PC is. Compare scores over time to spot slowdowns.' },
    gamemode: { label: 'Game Mode', about: 'PC Manager Game Mode was run to get the PC ready for gaming.' }
  };
  const JORDER = Object.keys(JTYPES);
  const JALIAS = { install: 'app-install', installed: 'app-install', uninstall: 'app-uninstall', removed: 'app-uninstall', driver: 'driver-update', 'windows': 'windows-update', update: 'windows-update', 'game-mode': 'gamemode', temp: 'record', 'temp-record': 'record', records: 'record', bench: 'benchmark', 'crash-report': 'crash', bsod: 'crash' };
  /* The helper sends `kind`; older builds sent `type`. An "update" that mentions a driver is a driver update. */
  const normType = (t, e) => {
    const k = String(t || '').toLowerCase().replace(/[_\s]+/g, '-');
    let out = JTYPES[k] ? k : (JALIAS[k] || 'other');
    if (out === 'windows-update' && e && /driver|nvidia|geforce/i.test(String(e.title || '') + ' ' + String(e.source || ''))) out = 'driver-update';
    return out;
  };
  const SEV = { info: 'info', ok: 'ok', success: 'ok', warn: 'warn', warning: 'warn', bad: 'bad', error: 'bad', critical: 'bad' };
  const PAGE = 150;

  function renderJournal(root, ctx, st) {
    root.appendChild(head('PC Journal', 'A diary of what happened on this PC: installs, updates, crashes and records.'));
    const tools = el('div', 'hg-care-jtools');
    const search = el('input', 'hg-care-search');
    search.type = 'search';
    search.placeholder = 'Search the journal';
    search.setAttribute('aria-label', 'Search the journal');
    tools.appendChild(search);
    const chips = el('div', 'hg-care-chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Filter by type');
    tools.appendChild(chips);
    root.appendChild(tools);
    const body = el('div', 'hg-care-body');
    root.appendChild(body);
    loading(body);

    let events = [], filter = 'all', q = '', shown = PAGE, timer = 0;
    try { const saved = ctx.settings && ctx.settings.get && ctx.settings.get('care.journal.filter'); if (saved && (saved === 'all' || JTYPES[saved])) filter = saved; } catch (e) { /* ignore */ }

    function drawChips() {
      chips.textContent = '';
      const counts = {};
      events.forEach(e => { counts[e.type] = (counts[e.type] || 0) + 1; });
      const mk = (id, label, n) => {
        const w = el('span', 'hg-care-chipw');
        const b = el('button', 'hg-care-chip' + (filter === id ? ' is-on' : ''), `${esc(label)} <span class="hg-care-chip-n">${n}</span>`);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(filter === id));
        b.addEventListener('click', () => {
          filter = filter === id && id !== 'all' ? 'all' : id;
          shown = PAGE;
          try { ctx.settings && ctx.settings.set && ctx.settings.set('care.journal.filter', filter); } catch (e) { /* ignore */ }
          drawChips(); draw();
        });
        w.appendChild(b);
        if (id !== 'all') w.appendChild(info(ctx, 'care.journal.' + id, JTYPES[id].about, label));
        chips.appendChild(w);
      };
      mk('all', 'All', events.length);
      JORDER.forEach(t => { if (counts[t]) mk(t, JTYPES[t].label, counts[t]); });
    }

    function draw() {
      body.textContent = '';
      const needle = q.trim().toLowerCase();
      const list = events.filter(e => (filter === 'all' || e.type === filter) &&
        (!needle || (e.title + ' ' + e.detail + ' ' + (JTYPES[e.type] ? JTYPES[e.type].label : '')).toLowerCase().includes(needle)));
      if (!list.length) {
        body.appendChild(empty('Nothing matches', needle ? 'Try a different word, or clear the search.' : 'No events of this type yet.'));
        return;
      }
      const now = new Date();
      const tl = el('div', 'hg-care-tl');
      let curKey = null, ol = null;
      list.slice(0, shown).forEach(e => {
        const key = dayStart(e.d).getTime();
        if (key !== curKey) {
          curKey = key;
          const n = dayDiff(now, e.d);
          const lab = n === 0 ? 'Today' : n === 1 ? 'Yesterday' : (e.d.getFullYear() === now.getFullYear() ? fmtDay(e.d) : fmtDate(e.d));
          const g = el('section', 'hg-care-tl-day');
          g.appendChild(el('h3', 'hg-care-tl-date', esc(lab)));
          ol = el('ol', 'hg-care-tl-list');
          g.appendChild(ol);
          tl.appendChild(g);
        }
        const li = el('li', 'hg-care-tl-item hg-care-sev-' + e.sev);
        li.appendChild(el('span', 'hg-care-tl-dot'));
        const c = el('div', 'hg-care-tl-c');
        c.appendChild(el('div', 'hg-care-tl-top',
          `<span class="hg-care-tl-time"${e.off ? ' title="This was logged while the PC clock was set wrong during setup, so the exact time is not known."' : ''}>${e.off ? 'Earlier (clock was off)' : esc(fmtTime(e.d))}</span><span class="hg-care-tl-type">${esc(JTYPES[e.type] ? JTYPES[e.type].label : 'Event')}</span>`));
        c.appendChild(el('div', 'hg-care-tl-title', esc(e.title) + timesTxt(e.times)));
        if (e.detail) c.appendChild(el('div', 'hg-care-tl-detail', esc(e.detail)));
        if (e.type === 'crash' && has(e.crashId)) {
          const a = el('a', 'hg-care-tl-link', 'See crash details');
          a.href = '#stats';
          a.addEventListener('click', ev => { ev.preventDefault(); location.hash = '#stats'; });
          c.appendChild(a);
        }
        li.appendChild(c);
        ol.appendChild(li);
      });
      body.appendChild(tl);
      if (list.length > shown) {
        const more = button(`Show more (${list.length - shown} older)`, 'hg-care-more', () => { shown += PAGE; draw(); });
        body.appendChild(more);
      }
    }

    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { q = search.value; shown = PAGE; draw(); }, 120);
    });
    st.cleanups.push(() => clearTimeout(timer));

    get(ctx, '/api/journal').then(r => {
      if (!st.alive) return;
      const nowJ = new Date();
      events = listOf(r, 'events').map((e, i) => {
        if (!e) return null;
        const nf = notFuture(toDate(e.time || e.date || e.when), nowJ), d = nf.d;
        if (!d) return null;
        const type = normType(e.type || e.kind, e);
        return {
          d, type, off: nf.off,
          title: type === 'benchmark' && /^benchmark:?\s*run$/i.test(String(e.title || '').trim()) ? 'Benchmark run finished (results in Stats > Benchmark)' : txt(e.title, JTYPES[type] ? JTYPES[type].label : 'Event'),
          detail: has(e.detail) ? String(e.detail) : '',
          sev: SEV[String(e.severity || '').toLowerCase()] || (type === 'crash' ? 'bad' : 'info'),
          crashId: has(e.crashId) ? e.crashId : (type === 'crash' && has(e.id) ? e.id : null),
          i
        };
      }).filter(Boolean).sort((a, b) => b.d - a.d || a.i - b.i);
      events.forEach(e => { e.title = cleanTitle(e.title); });
      events = collapseDupes(events, e => e.type + '|' + e.title + '|' + dayStart(e.d).getTime() + '|' + (e.off ? 1 : 0));
      if (!r) { search.disabled = true; body.textContent = ''; body.appendChild(empty("Couldn't read the journal", HELPER_DOWN)); return; }
      if (!events.length) { search.disabled = true; body.textContent = ''; body.appendChild(empty('The journal is empty so far', 'Installs, updates, crashes and records will show up here as they happen.')); return; }
      if (filter !== 'all' && !events.some(e => e.type === filter)) filter = 'all';
      drawChips(); draw();
    });
  }

  /* =====================================================================
     4. Weekly recap (dashboard card)
     ===================================================================== */
  function weekWindow(now, thisWeek) {
    const today = dayStart(now);
    const monday = new Date(today);
    monday.setDate(today.getDate() - (today.getDay() + 6) % 7);
    if (now.getDay() === 1 && !thisWeek) {
      const start = new Date(monday); start.setDate(monday.getDate() - 7);
      return { start, end: monday, label: 'Last week recap', last: true };
    }
    return { start: monday, end: now, label: 'This week', last: false };
  }
  /* Accepts {series:{cpuTemp:[[t,c]],gpuTemp:[[t,c]]}}, {cpuTemp:[...], gpuTemp:[...]} or {points:[{t,cpuTemp,gpuTemp}]}. */
  function historySeries(h, key) {
    if (!h) return [];
    // Columnar shape from the helper: {t:[...], series:{cpu_temp:[...]}} (snake_case keys).
    const snake = key.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
    if (h.t != null && h.series && h.series[snake] != null) {
      const ts = asArr(h.t), vs = asArr(h.series[snake]);
      return ts.map((t, i) => [toDate(t), num(vs[i])]).filter(p => p[0] && p[1] != null);
    }
    let s = (h.series && h.series[key]) || h[key];
    s = s == null ? null : asArr(s);
    if ((!s || !s.length) && h.points != null) s = asArr(h.points).map(p => [p && (p.t || p.time), p && p[key]]);
    if (!s) return [];
    return s.map(p => (Array.isArray(p) ? [toDate(p[0]), num(p[1])] : [toDate(p.t || p.time), num(p.v != null ? p.v : p.value)]))
      .filter(p => p[0] && p[1] != null);
  }

  /* mode 'compact' = the Home card (one sentence, three numbers, See more); 'full' = the Care > This week page. */
  function renderRecap(root, ctx, st, mode, thisWeek) {
    const compact = mode === 'compact';
    let now = new Date();
    try { if (ctx.now) { const n = toDate(typeof ctx.now === 'function' ? ctx.now() : ctx.now); if (n) now = n; } } catch (e) { /* ignore */ }
    const w = weekWindow(now, thisWeek);
    const endShown = w.last ? new Date(w.end.getTime() - 1) : w.end;
    const hd = el('div', 'hg-care-recap-head');
    hd.appendChild(el('h3', '', esc(w.label)));
    hd.appendChild(el('span', 'hg-care-muted', esc(fmtShort(w.start)) + (dayDiff(endShown, w.start) > 0 ? ' to ' + esc(fmtShort(endShown)) : '')));
    if (!compact) root.appendChild(hd);
    const body = el('div', 'hg-care-recap-body');
    root.appendChild(body);
    loading(body);

    const span = Math.ceil((now - w.start) / DAY) + 1;
    const rng = span <= 7 ? '7d' : span + 'd';
    Promise.all([
      get(ctx, '/api/sessions?range=' + rng),
      get(ctx, '/api/records'),
      get(ctx, '/api/crashes?range=' + rng),
      get(ctx, '/api/history?range=' + rng)
    ]).then(([sess, rec, cr, hist]) => {
      if (!st.alive) return;
      body.textContent = '';
      if (!sess && !rec && !cr && !hist) { body.appendChild(empty('Recap not available', HELPER_DOWN)); return; }
      const S = w.start.getTime(), E = w.end.getTime();
      const inWin = d => d && d.getTime() >= S && d.getTime() < E;

      // Games
      const per = {};
      let longest = null, anySess = false;
      listOf(sess, 'sessions').forEach(s => {
        if (!s) return;
        const a = toDate(s.start), b = toDate(s.end) || (num(s.minutes) != null && a ? new Date(a.getTime() + s.minutes * MIN) : now);
        if (!a || b <= a) return;
        const cs = Math.max(a.getTime(), S), ce = Math.min(b.getTime(), E);
        if (ce <= cs) return;
        anySess = true;
        const min = (ce - cs) / MIN, g = 'Gaming sessions'; // never show game titles
        per[g] = (per[g] || 0) + min;
        const full = (b - a) / MIN;
        if (!longest || full > longest.min) longest = { min: full, game: g, d: a };
      });
      const top = Object.keys(per).map(g => ({ g, m: per[g] })).sort((a, b) => b.m - a.m);
      const games = el('div', 'hg-care-recap-games');
      if (!top.length) games.appendChild(el('p', 'hg-care-muted hg-care-recap-none', sess ? 'No games played ' + (w.last ? 'last week.' : 'yet this week.') : 'Play time not available.'));
      else {
        const max = top[0].m;
        top.slice(0, 3).forEach(t => games.appendChild(el('div', 'hg-care-gbar',
          `<span class="hg-care-gbar-n" title="${esc(t.g)}">${esc(t.g)}</span><span class="hg-care-gbar-t"><span style="width:${Math.max(3, t.m / max * 100).toFixed(1)}%"></span></span><span class="hg-care-gbar-v">${esc(fmtHours(t.m))}</span>`)));
        if (top.length > 3) games.appendChild(el('p', 'hg-care-muted hg-care-recap-none', `Plus ${top.length - 3} more ${top.length - 3 === 1 ? 'game' : 'games'}, ${esc(fmtHours(top.slice(3).reduce((a, t) => a + t.m, 0)))} in all.`));
      }
      const gameMin = top.reduce((a, t) => a + t.m, 0);

      // Temperatures and uptime
      const cpu = historySeries(hist, 'cpuTemp').filter(p => inWin(p[0]));
      const gpu = historySeries(hist, 'gpuTemp').filter(p => inWin(p[0]));
      const recs = listOf(rec, 'records');
      const peak = (pts, key) => {
        let best = null;
        pts.forEach(p => { if (!best || p[1] > best.c) best = { c: p[1], d: p[0] }; });
        const alt = rec && rec[key === 'cpuTempMax' ? 'maxCpuTemp' : 'maxGpuTemp'];
        if (alt && typeof alt === 'object') { const d = toDate(alt.date || alt.time), c = num(alt.value); if (inWin(d) && c != null && (!best || c > best.c)) best = { c, d }; }
        recs.forEach(r => {
          if (!r || r.key !== key) return;
          const d = toDate(r.time), c = num(r.valueC != null ? r.valueC : r.value);
          if (inWin(d) && c != null && (!best || c > best.c)) best = { c, d };
        });
        return best;
      };
      const pc = peak(cpu, 'cpuTempMax'), pg = peak(gpu, 'gpuTempMax');

      let upMs = 0;
      const base = cpu.length ? cpu : gpu;
      if (base.length > 1) {
        const gap = Math.max(5 * MIN, 1.5 * (num(hist && (hist.stepSec || hist.intervalSec)) || 10) * 1000);
        for (let i = 1; i < base.length; i++) { const dt = base[i][0] - base[i - 1][0]; if (dt > 0 && dt <= gap) upMs += dt; }
      } else if (hist && num(hist.uptimeSeconds) != null) upMs = hist.uptimeSeconds * 1000;

      // Crashes
      const crashes = cr ? listOf(cr, 'crashes').filter(c => c && inWin(toDate(c.time))) : null;

      // Benchmarks
      let bench = null;
      const bl = listOf(rec && rec.benchmarks, 'items').map(b => b && { d: toDate(b.time), name: txt(b.name, 'Benchmark'), s: num(b.score), unit: b.unit || '' })
        .filter(b => b && b.d && b.s != null).sort((a, b) => a.d - b.d);
      const latest = bl.filter(b => inWin(b.d)).pop();
      if (latest) {
        const prev = bl.filter(b => b.name === latest.name && b.d < latest.d).pop();
        bench = { latest, prev };
      }

      const dl = el('dl', 'hg-care-stats');
      const stat = (k, v, cls, sub) => dl.appendChild(el('div', 'hg-care-stat' + (cls ? ' ' + cls : ''), `<dt>${esc(k)}</dt><dd>${v}</dd>` + (sub ? `<div class="hg-care-stat-sub">${sub}</div>` : '')));
      const none = '<span class="hg-care-muted">No data yet</span>';
      stat('PC on for', upMs > 0 ? esc(fmtDur(upMs / MIN)) : none);
      stat('Longest session', longest ? esc(fmtDur(longest.min)) : (anySess || sess ? '<span class="hg-care-muted">None</span>' : none), '', longest ? 'Gaming session, ' + esc(fmtDay(longest.d)) : '');
      stat('Hottest CPU', pc ? esc(tempText(ctx, pc.c)) : none, '', pc ? esc(fmtDay(pc.d)) : '');
      stat('Hottest GPU', pg ? esc(tempText(ctx, pg.c)) : none, '', pg ? esc(fmtDay(pg.d)) : '');
      if (crashes) stat('Crashes', crashes.length ? String(crashes.length) : 'None', crashes.length ? 'hg-care-stat-bad' : 'hg-care-stat-ok', crashes.length ? 'See the PC Journal for details' : 'Nice and stable');
      else stat('Crashes', none);
      if (bench) {
        const { latest: L, prev: P } = bench;
        let v = esc(Math.round(L.s).toLocaleString()) + (L.unit ? ' ' + esc(L.unit) : ''), cls = '', sub = esc(L.name);
        if (P && P.s) {
          const ch = (L.s - P.s) / P.s * 100;
          const sign = ch > 0.05 ? '+' : ch < -0.05 ? '-' : '';
          v = (sign || '') + Math.abs(ch).toFixed(1) + '%';
          cls = ch >= 0 ? 'hg-care-stat-ok' : ch < -3 ? 'hg-care-stat-warn' : '';
          sub = esc(L.name) + ': ' + esc(Math.round(L.s).toLocaleString()) + ', was ' + esc(Math.round(P.s).toLocaleString());
        }
        stat('Benchmark', v, cls, sub);
      }
      // Plain sentence first (both modes)
      const tempW = c => tempText(ctx, c);
      const parts = [];
      if (upMs > 0) parts.push('on for ' + fmtDur(upMs / MIN));
      if (gameMin > 0) parts.push(fmtDur(gameMin) + ' gaming');
      else if (sess) parts.push('no games yet');
      if (pg) parts.push('hottest GPU ' + tempW(pg.c));
      else if (pc) parts.push('hottest CPU ' + tempW(pc.c));
      if (crashes) parts.push(crashes.length ? crashes.length + (crashes.length === 1 ? ' crash' : ' crashes') : 'no crashes');
      const enough = upMs > 0 || gameMin > 0 || pg || pc;
      // Monday with nothing recorded last week (a new PC): show this week so far instead.
      if (!enough && w.last && !thisWeek) { while (root.firstChild) root.removeChild(root.firstChild); renderRecap(root, ctx, st, mode, true); return; }
      const lead = w.last ? 'Last week: ' : 'This week: ';
      const sentence = enough ? lead + parts.join(', ') + '.' : 'Your first week is still filling in. Check back Sunday.';
      if (compact) {
        body.appendChild(el('p', 'hg-care-recap-sent', esc(sentence)));
        if (enough) {
          const mini = el('dl', 'hg-care-recap-mini');
          const m = (k, v) => mini.appendChild(el('div', '', `<dt>${esc(k)}</dt><dd>${v}</dd>`));
          m('PC on for', upMs > 0 ? esc(fmtDur(upMs / MIN)) : '<span class="hg-care-muted">No data yet</span>');
          m('Gaming', gameMin > 0 ? esc(fmtDur(gameMin)) : 'None yet');
          m(pg || !pc ? 'Hottest GPU' : 'Hottest CPU', pg ? esc(tempW(pg.c)) : pc ? esc(tempW(pc.c)) : '<span class="hg-care-muted">No data yet</span>');
          body.appendChild(mini);
        }
        const a = el('a', 'hg-care-recap-more', 'See more &rarr;');
        a.href = '#week';
        body.appendChild(a);
        return;
      }
      body.appendChild(el('p', 'hg-care-recap-sent', esc(sentence)));
      if (enough && longest) body.appendChild(el('p', 'hg-care-recap-sent2', esc('Your longest gaming session was ' + fmtDur(longest.min) + ', on ' + fmtDay(longest.d) + '.')));
      if (enough) body.appendChild(dl);
      if (top.length) {
        body.appendChild(el('h4', 'hg-care-recap-h4', 'Time spent gaming'));
        body.appendChild(games);
      }
    });
  }

  /* ---------- register ---------- */
  V.updates = makeView({ title: 'Updates', icon: ICON.updates, kind: 'updates' }, renderUpdates);
  V.cleanup = makeView({ title: 'Clean-up', icon: ICON.cleanup, kind: 'cleanup' }, renderCleanup);
  V.journal = makeView({ title: 'PC Journal', icon: ICON.journal, kind: 'journal' }, renderJournal);
  V.weeklyRecap = makeView({ title: 'This week', icon: ICON.week, kind: 'recap', widget: true }, (r, c, s) => renderRecap(r, c, s, 'compact'));
  V.week = makeView({ title: 'This week', icon: ICON.week, kind: 'week' }, function (root, ctx, st) {
    root.appendChild(head('This week', 'Your week on this PC in plain words: time on, gaming, temperatures and crashes.'));
    const box = el('section', 'hg-care-card hg-care-recap-page');
    root.appendChild(box);
    renderRecap(box, ctx, st, 'full');
  });
})();
