/* PC Manager: "Make it yours" customization.
   Fully offline, no AI, no network of its own. Everything is stored through the shell's
   ctx.settings (localStorage, mirrored to /api/settings by the shell) and applied live as
   data attributes and CSS variables on <html>, so every page picks it up.
   Public API: window.HGCustomize = { KEYS, DEFAULTS, BIG_NUMBERS, HOME_CARDS, get(key), set(key, value),
                                      apply(), render(container, ctx), reset(group) }
   Setting keys (read them with ctx.settings.get or HGCustomize.get, which fills in defaults):
     ui.textSize        'small' | 'normal' | 'large' | 'xl'
     ui.density         'comfortable' | 'compact'
     ui.radius          'sharp' | 'normal' | 'round'
     accent             preset id ('sky', 'teal', ...) or '#rrggbb' (shared with the shell)
     theme              'dark' | 'light' (shared with the shell)
     ui.grid            (kept for old settings; the grid is always on)
     ui.gridStrength    100 = Soft (default) | 200 = Stronger
     ui.motion          'auto' (follow Windows) | 'on' | 'off'
     ui.home.bigNumbers array of 4 ids from BIG_NUMBERS
     ui.home.cards      array of card ids from HOME_CARDS, in display order (only the shown ones)
     ui.nav             { order: [ids], hidden: [ids], names: { id: label } }
     ui.greetName       '' (Hari's default: {{OWNER_NAME_JS}}) | any short name
     ui.charts.style    'lines' | 'bars'
     ui.charts.summaries true | false
     ui.tempOrder       'C' (°C first) | 'F' (°F first); both are always shown
     ui.fanNames        { "<raw sensor name>": "<label>" } */
(() => {
  'use strict';

  const BIG_NUMBERS = [
    ['cpuTemp', 'CPU temp', 'How warm the processor (CPU) is right now, in °C and °F.'],
    ['gpuTemp', 'GPU temp', 'How warm the graphics card (GPU) is right now, in °C and °F.'],
    ['storageFree', 'Storage free', 'How much space is left on your drives.'],
    ['timeOn', 'Time on', 'How long the PC has been on since it last started.'],
    ['ramUsed', 'RAM used', 'How much of the 32 GB of memory programs are using.'],
    ['gpuLoad', 'GPU load', 'How busy the graphics card is, from 0 to 100 percent.'],
    ['netSpeed', 'Network speed', 'How fast data is moving in and out over the internet right now.'],
    ['energyToday', 'Energy today', 'Roughly how much electricity the PC used today.']
  ];
  const HOME_CARDS = [
    ['week', 'This week'], ['quick', 'Games quick launch'], ['ai', 'Local AI'], ['energy', 'Energy today'],
    ['crashes', 'Crash history'], ['cpu', 'Processor'], ['gpu', 'Graphics card'], ['ram', 'Memory'],
    ['drives', 'Drives'], ['fans', 'Fans'], ['net', 'Network'], ['recap', 'This week in detail'],
    ['uptime', 'Uptime and sessions today'], ['firsthour', 'Your first hour'], ['note', 'Note from Hari']
  ];
  const ACCENTS = [
    // id, name, light, dark, shell knows the id by name
    ['shore', 'Shore blue', '#4257b3', '#86b4e8', true, 'default'],
    ['sky', 'Sky blue', '#1b7fd1', '#6cc4ff', true],
    ['rust', 'Rust', '#b3593a', '#e39a78', false, "Hari's second colour"],
    ['teal', 'Teal', '#0f766e', '#5eead4', true],
    ['indigo', 'Indigo', '#4f46e5', '#a5b4fc', true],
    ['violet', 'Violet', '#7c3aed', '#c4b5fd', false],
    ['green', 'Green', '#15803d', '#86efac', true],
    ['rose', 'Rose', '#be185d', '#f9a8d4', false],
    ['graphite', 'Graphite', '#334155', '#cbd5e1', true]
  ];
  const FAN_DEFAULTS = { 'Fan #1': 'CPU fan', 'Fan #4': 'Back case fan', 'GPU Fan 1': 'Graphics card fan' };
  const DEFAULTS = {
    'ui.textSize': 'normal', 'ui.density': 'comfortable', 'ui.radius': 'normal',
    accent: 'shore', theme: 'dark', 'ui.grid': true, 'ui.gridStrength': 100, 'ui.motion': 'auto',
    'ui.home.bigNumbers': ['cpuTemp', 'gpuTemp', 'storageFree', 'timeOn'],
    'ui.home.cards': ['week', 'quick', 'ai', 'energy', 'crashes'],
    'ui.nav': { order: [], hidden: [], names: {} },
    'ui.greetName': '{{OWNER_NAME_JS}}',
    'ui.charts.style': 'lines', 'ui.charts.summaries': true, 'ui.tempOrder': 'C',
    'ui.fanNames': FAN_DEFAULTS,
    // Fun and alerts (read by greeting.js, gamerecap.js, reportcard.js and the heat-alert add-on)
    'fun.greeting.enabled': true, 'fun.recap.enabled': true, 'fun.recap.hours': 24,
    'fun.reportcard.enabled': true, 'fun.reportcard.homeSunday': true,
    'alerts.heat.enabled': true, 'alerts.heat.hotC': 90, 'alerts.heat.cpuHotC': 88, 'alerts.heat.cooldownMin': 30,
    'alerts.heat.quietInGames': true, 'alerts.warm.gpuC': 84, 'alerts.warm.cpuC': 86, 'alerts.warm.inRecap': true,
    // Warranty and specs (read live by mypc-specs.js)
    'ui.warranty.purchaseDate': '', 'ui.warranty.reminders': true,
    'ui.specs.manual.psu': '', 'ui.specs.manual.case': '', 'ui.specs.showSerials': false,
    // Life and AI (read by life.js, aichat.js, memorycard.js, jarvis.js and the helper add-ons; see life-os-spec.md)
    'life.enabled': true, 'life.mode': 'simple', 'life.checkinOnHome': true,
    'life.track.health': true, 'life.track.money': true, 'life.track.car': true, 'life.track.career': true,
    'life.imports.enabled': true, 'life.money.overDollars': 20, 'life.money.overPct': 10,
    'ai.chat.enabled': true, 'ai.chat.model': 'huihui_ai/qwen3-abliterated:8b', 'ai.chat.longContext': false, 'ai.chat.saveChats': true,
    'ai.memory.enabled': true, 'ai.memory.review': true,
    'ai.weekly.enabled': true, 'ai.weekly.time': 'Sun 19:00',
    'ai.voice.enabled': true, 'ai.voice.speak': true, 'ai.voice.speakMode': 'afterVoice', 'ai.voice.voice': 'bm_george', 'ai.voice.pushToTalkKey': 'Space',
    // App identity and start page (read by the shell), phone chat (read by the phone companion)
    'ui.appName': "PC Manager", 'ui.startPage': 'home', 'phone.aiChat': false
  };
  const APP_NAMES = [["PC Manager", "PC Manager"], ['{{AI_NAME_JS}}', '{{AI_NAME_JS}}']];
  const START_PAGES = [['home', 'Home'], ['aichat', '{{AI_NAME_JS}}'], ['last', 'Where I left off']];
  const SPEAK_MODES = [['afterVoice', 'When I talk'], ['always', 'Always'], ['never', 'Never']];
  const AI_MODELS = [['huihui_ai/qwen3-abliterated:8b', 'Qwen3 8B (smart)'], ['huihui_ai/qwen3-abliterated:1.7b', 'Qwen3 1.7B (fast, light)']];
  const VOICES = [['bm_george', 'George'], ['bm_lewis', 'Lewis'], ['am_michael', 'Michael']];
  const PTT_KEYS = [['Space', 'Space'], ['KeyV', 'V'], ['KeyT', 'T']];
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const NUM_RANGE = { 'life.money.overDollars': [1, 1000], 'life.money.overPct': [1, 100], 'alerts.heat.hotC': [80, 100], 'alerts.heat.cpuHotC': [80, 89], 'alerts.heat.cooldownMin': [10, 240], 'alerts.warm.gpuC': [70, 95], 'alerts.warm.cpuC': [70, 89] };
  const KEYS = Object.keys(DEFAULTS);
  const GROUPS = {
    greeting: ['ui.greetName'],
    text: ['ui.textSize', 'ui.density', 'ui.radius'],
    colour: ['theme', 'accent', 'ui.grid', 'ui.gridStrength', 'ui.motion'],
    home: ['ui.home.bigNumbers', 'ui.home.cards'],
    nav: ['ui.nav'],
    fans: ['ui.fanNames'],
    charts: ['ui.charts.style', 'ui.charts.summaries', 'ui.tempOrder'],
    fun: ['fun.greeting.enabled', 'fun.recap.enabled', 'fun.recap.hours', 'fun.reportcard.enabled', 'fun.reportcard.homeSunday'],
    warranty: ['ui.warranty.purchaseDate', 'ui.warranty.reminders', 'ui.specs.manual.psu', 'ui.specs.manual.case', 'ui.specs.showSerials'],
    lifetrack: ['life.enabled', 'life.mode', 'life.checkinOnHome', 'life.track.health', 'life.track.money', 'life.track.car', 'life.track.career', 'life.imports.enabled', 'life.money.overDollars', 'life.money.overPct'],
    aichat: ['ai.chat.enabled', 'ai.chat.model', 'ai.chat.longContext', 'ai.chat.saveChats', 'ai.memory.enabled', 'ai.memory.review'],
    weekly: ['ai.weekly.enabled', 'ai.weekly.time'],
    voice: ['ai.voice.enabled', 'ai.voice.speakMode', 'ai.voice.voice', 'ai.voice.pushToTalkKey'],
    appid: ['ui.appName', 'ui.startPage', 'phone.aiChat'],
    alerts: ['alerts.heat.enabled', 'alerts.heat.hotC', 'alerts.heat.cpuHotC', 'alerts.heat.cooldownMin', 'alerts.heat.quietInGames', 'alerts.warm.gpuC', 'alerts.warm.cpuC', 'alerts.warm.inRecap']
  };
  const SCALE = { small: 0.9, normal: 1, large: 1.12, xl: 1.25 };
  const RADII = { sharp: ['4px', '3px'], normal: [null, null], round: ['18px', '12px'] };
  const NAV_LOCK = { home: 1, settings: 1 };
  const HEX_RE = /^#[0-9a-f]{6}$/i;
  const LS_KEY = 'harisGift.settings';
  const root = document.documentElement;

  const copy = v => (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
  const strArr = (v, okIds, max) => Array.isArray(v) ? v.filter((x, i) => typeof x === 'string' && (!okIds || okIds.includes(x)) && v.indexOf(x) === i).slice(0, max || 50) : null;
  const cleanText = (s, n) => Array.from(String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '')).filter(c => c.charCodeAt(0) !== 8211 && c.charCodeAt(0) !== 8212).join('').trim().slice(0, n);

  function clean(k, v) {
    const d = DEFAULTS[k];
    if (typeof d === 'boolean' && (k.startsWith('fun.') || k.startsWith('alerts.'))) return typeof v === 'boolean' ? v : d;
    if (k === 'ui.warranty.reminders' || k === 'ui.specs.showSerials') return typeof v === 'boolean' ? v : d;
    if (typeof d === 'boolean' && (k.startsWith('life.') || k.startsWith('ai.') || k.startsWith('phone.'))) return typeof v === 'boolean' ? v : d;
    if (k === 'ui.appName') return APP_NAMES.some(a => a[0] === v) ? v : d;
    if (k === 'ui.startPage') return ['home', 'aichat', 'last'].includes(v) ? v : d;
    /* speakMode replaces the old ai.voice.speak switch: an old "off" still reads as "never" */
    if (k === 'ai.voice.speakMode') return ['afterVoice', 'always', 'never'].includes(v) ? v : (raw('ai.voice.speak') === false ? 'never' : d);
    if (k === 'life.mode') return v === 'full' ? 'full' : 'simple';
    if (k === 'ai.chat.model') return typeof v === 'string' && /^[A-Za-z0-9._:\/-]{1,100}$/.test(v) ? v : d;
    if (k === 'ai.voice.voice') return typeof v === 'string' && /^[a-z]{2}_[a-z]+$/.test(v) ? v : d;
    if (k === 'ai.voice.pushToTalkKey') return ['Space', 'KeyV', 'KeyT'].includes(v) ? v : d;
    if (k === 'ai.weekly.time') return typeof v === 'string' && /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) ([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d;
    if (k === 'ui.warranty.purchaseDate') { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || '')); if (!m) return d; const t = new Date(+m[1], m[2] - 1, +m[3]); return t.getFullYear() === +m[1] && t.getMonth() === m[2] - 1 && t.getDate() === +m[3] && +m[1] >= 2000 && +m[1] <= 2100 ? String(v) : d; }
    if (k === 'ui.specs.manual.psu' || k === 'ui.specs.manual.case') return cleanText(v, 120);
    if (k === 'fun.recap.hours') { const n = Number(v); return [6, 12, 24, 48].includes(n) ? n : d; }
    if (NUM_RANGE[k]) { const n = Math.round(Number(v)); return v !== null && v !== '' && isFinite(n) ? Math.min(NUM_RANGE[k][1], Math.max(NUM_RANGE[k][0], n)) : d; }
    switch (k) {
      case 'ui.textSize': return v in SCALE ? v : d;
      case 'ui.density': return v === 'compact' ? 'compact' : d;
      case 'ui.radius': return v in RADII ? v : d;
      case 'theme': return v === 'light' ? 'light' : v === 'auto' ? 'auto' : 'dark';
      case 'accent': {
        if (typeof v !== 'string') return d;
        if (ACCENTS.some(a => a[0] === v)) return v;
        return HEX_RE.test(v) && v.toLowerCase() !== '#38d0ff' ? v.toLowerCase() : d; }
      case 'ui.grid': case 'ui.charts.summaries': return typeof v === 'boolean' ? v : d;
      case 'ui.gridStrength': { const n = Math.round(Number(v)); return isFinite(n) && v !== null && v !== '' ? (n >= 150 ? 200 : 100) : d; }
      case 'ui.motion': return v === 'on' || v === 'off' ? v : d;
      case 'ui.home.bigNumbers': {
        const a = strArr(v, BIG_NUMBERS.map(b => b[0]), 4);
        if (!a) return copy(d);
        for (const id of d) if (a.length < 4 && !a.includes(id)) a.push(id);
        for (const b of BIG_NUMBERS) if (a.length < 4 && !a.includes(b[0])) a.push(b[0]);
        return a; }
      case 'ui.home.cards': { const a = strArr(v, null, 40); return a ? a.map(x => x.slice(0, 40)) : copy(d); }
      case 'ui.nav': {
        if (!v || typeof v !== 'object') return copy(d);
        const names = {};
        if (v.names && typeof v.names === 'object') for (const [id, n] of Object.entries(v.names)) { const t = cleanText(n, 24); if (t && /^[a-z0-9:-]{1,40}$/i.test(id)) names[id] = t; }
        return { order: strArr(v.order) || [], hidden: (strArr(v.hidden) || []).filter(x => !NAV_LOCK[x]), names }; }
      case 'ui.greetName': return cleanText(v, 24);
      case 'ui.charts.style': return v === 'bars' ? 'bars' : d;
      case 'ui.tempOrder': return v === 'F' ? 'F' : 'C';
      case 'ui.fanNames': {
        if (!v || typeof v !== 'object') return copy(d);
        const o = {};
        for (const [raw, n] of Object.entries(v)) { const t = cleanText(n, 30); if (t && raw.length <= 60) o[raw] = t; }
        return o; }
    }
    return v;
  }

  /* ---------- storage: the shell's ctx.settings, or localStorage on the stand-alone demo page ---------- */
  const shell = () => (window.HGctx && window.HGctx.settings) || null;
  function readLS() { try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch { return {}; } }
  function raw(k) {
    const s = shell();
    if (s) { try { return s.get(k); } catch { /* fall through */ } }
    if (k === 'theme') return root.getAttribute('data-theme');
    return readLS()[k];
  }
  function get(k) { return clean(k, raw(k)); }
  function set(k, v) {
    v = clean(k, v);
    const s = shell();
    if (s) { try { s.set(k, copy(v)); } catch { /* ignore */ } }
    else {
      try { const o = readLS(); o[k] = v; localStorage.setItem(LS_KEY, JSON.stringify(o)); } catch { /* ignore */ }
      if (k === 'theme') { root.setAttribute('data-theme', v); try { localStorage.setItem('hg-theme-v2', v); } catch { /* ignore */ } }
    }
    if (k === 'ui.nav') syncNavLayout(v);
    apply();
    try { window.dispatchEvent(new CustomEvent('hg:customize', { detail: { key: k, value: copy(v) } })); } catch { /* ignore */ }
    return v;
  }

  /* ---------- apply to <html> ---------- */
  function rgba(hex, a) { const n = parseInt(hex.slice(1), 16); return 'rgba(' + (n >> 16) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')'; }
  function accentPair() {
    const a = get('accent');
    const p = ACCENTS.find(x => x[0] === a || x[2] === a);
    return p ? { id: p[0], light: p[2], dark: p[3], shellKnows: p[4] && p[0] === a } : { id: 'custom', light: a, dark: null, shellKnows: false };
  }
  function enforceAccent() {
    const p = accentPair();
    const dark = root.getAttribute('data-theme') !== 'light';
    if (p.id === 'shore') { if (!shell()) clearAccentVars(); return; }   // the default comes straight from tokens.css
    if (p.id === 'sky' || p.shellKnows) { if (!shell()) setAccentVars(dark ? p.dark : p.light, dark); return; }
    if (!p.dark && shell()) return; // custom colour: the shell sets it (with its own lighter dark-mode shade)
    setAccentVars(dark ? (p.dark || p.light) : p.light, dark);
  }
  function setAccentVars(c, dark) {
    // one variable: --a. Every tint (--a-soft, --a-line, --accent ...) is derived from it in tokens.css and pcm-theme.css.
    const want = { '--a': c };
    for (const [k, v] of Object.entries(want)) if (root.style.getPropertyValue(k) !== v) root.style.setProperty(k, v);
  }
  function clearAccentVars() { for (const k of ['--a', '--accent', '--info', '--accent-line', '--accent-soft', '--info-soft']) if (root.style.getPropertyValue(k)) root.style.removeProperty(k); }
  // The page grid is never off. "Soft" is the token default (6% page, 11% charts); "Stronger" doubles it. ui.gridStrength: 100 = Soft, 200 = Stronger.
  const gridStronger = () => get('ui.gridStrength') >= 150;
  function applyGrid() {
    const strong = gridStronger();
    root.setAttribute('data-grid', 'on');
    for (const [k, v] of [['--grid-soft', '12%'], ['--grid-strong', '22%']]) {
      if (strong) { if (root.style.getPropertyValue(k) !== v) root.style.setProperty(k, v); }
      else if (root.style.getPropertyValue(k)) root.style.removeProperty(k);
    }
  }
  function apply() {
    const ts = get('ui.textSize');
    root.setAttribute('data-text-size', ts);
    root.style.setProperty('--hg-text-scale', String(SCALE[ts]));
    root.setAttribute('data-density', get('ui.density'));
    const r = get('ui.radius'); root.setAttribute('data-radius', r);
    if (RADII[r][0]) { root.style.setProperty('--r', RADII[r][0]); root.style.setProperty('--rb', RADII[r][1]); root.style.setProperty('--hs-r', RADII[r][0]); }
    else { root.style.removeProperty('--r'); root.style.removeProperty('--rb'); root.style.removeProperty('--hs-r'); }
    root.setAttribute('data-motion', get('ui.motion'));
    root.setAttribute('data-chart-style', get('ui.charts.style'));
    root.setAttribute('data-chart-summaries', get('ui.charts.summaries') ? 'on' : 'off');
    root.setAttribute('data-temp-order', get('ui.tempOrder'));
    applyGrid();
    enforceAccent();
    applyGreeting();
    applyNav();
  }

  /* ---------- greeting ---------- */
  function applyGreeting() {
    const n = get('ui.greetName');
    document.querySelectorAll('#greet-name, [data-greet-name]').forEach(el => {
      if (!n) { // Hari's default: leave the page's own pick ({{OWNER_NAME_JS}}) alone
        if (el.hasAttribute('data-hg-orig')) { el.textContent = el.getAttribute('data-hg-orig'); el.removeAttribute('data-hg-orig'); }
        return;
      }
      if (!el.hasAttribute('data-hg-orig')) el.setAttribute('data-hg-orig', el.textContent);
      if (el.textContent !== n) el.textContent = n;
    });
  }

  /* ---------- sidebar ---------- */
  function navLinks() { const nav = document.querySelector('.nav'); return nav ? Array.from(nav.querySelectorAll(':scope > a[data-view]')) : []; }
  // Original menu labels, remembered per page id (kept in localStorage) so a renamed or rebuilt link never
  // becomes its own "original".
  let ORIG = null;
  function origMap() { if (!ORIG) { try { ORIG = JSON.parse(localStorage.getItem('hg-nav-orig') || '{}') || {}; } catch { ORIG = {}; } } return ORIG; }
  function origLabel(a) {
    if (a.hasAttribute('data-hg-orig')) return a.getAttribute('data-hg-orig');
    const id = a.getAttribute('data-view'), txt = a.textContent.trim(), m = origMap(), named = get('ui.nav').names[id];
    let o = txt;
    if (named && txt === named && m[id]) o = m[id];
    else if (!named || txt !== named) { if (m[id] !== txt) { m[id] = txt; try { localStorage.setItem('hg-nav-orig', JSON.stringify(m)); } catch { /* ignore */ } } }
    a.setAttribute('data-hg-orig', o);
    return o;
  }
  function setLabel(a, text) {
    const nodes = Array.from(a.childNodes).filter(n => n.nodeType === 3 && n.textContent.trim());
    if (!nodes.length) { a.append(document.createTextNode(text)); return; }
    if (nodes[nodes.length - 1].textContent !== text) nodes[nodes.length - 1].textContent = text;
    nodes.slice(0, -1).forEach(n => n.remove());
  }
  let navBusy = false;
  function applyNav() {
    const nav = document.querySelector('.nav');
    if (!nav || navBusy) return;
    navBusy = true;
    try {
      const v = get('ui.nav'), links = navLinks();
      links.forEach(a => {
        const id = a.getAttribute('data-view');
        setLabel(a, v.names[id] || origLabel(a));
        a.classList.toggle('nav-hidden', v.hidden.includes(id) && !NAV_LOCK[id] && !nav.classList.contains('nav-editing'));
      });
      links.forEach((a, i) => { if (!a.hasAttribute('data-hg-idx')) a.setAttribute('data-hg-idx', String(i)); });
      const idx = a => Number(a.getAttribute('data-hg-idx')) || 0;
      if (!v.order.length) { // back to the shell's own order (after a reset)
        const sorted = links.slice().sort((x, y) => idx(x) - idx(y));
        if (sorted.some((a, i) => a !== links[i])) sorted.forEach(a => nav.appendChild(a));
      } else {
        const pos = id => { const i = v.order.indexOf(id); return i < 0 ? 999 : i; };
        const sorted = links.slice().sort((x, y) => pos(x.getAttribute('data-view')) - pos(y.getAttribute('data-view')));
        if (sorted.some((a, i) => a !== links[i])) sorted.forEach(a => nav.appendChild(a));
      }
    } finally { navBusy = false; }
  }
  function syncNavLayout(v) {
    // keep the shell's own menu editor ("Edit menu") in step: it stores { order, hidden } under nav.layout
    try { localStorage.setItem('nav.layout', JSON.stringify({ order: v.order.slice(), hidden: v.hidden.slice() })); } catch { /* ignore */ }
  }

  /* ---------- temperatures: both units always, order chosen here ---------- */
  function wrapTemp() {
    const c = window.HGctx;
    if (!c || typeof c.temp !== 'function' || c.temp.__hgOrder) return;
    const orig = c.temp;
    const t = function () {
      const s = orig.apply(this, arguments);
      if (get('ui.tempOrder') !== 'F' || typeof s !== 'string') return s;
      const m = /^(.*?°C)\s*\/\s*(.*?°F)(.*)$/.exec(s);
      return m ? m[2] + ' / ' + m[1] + m[3] : s;
    };
    t.__hgOrder = true;
    c.temp = t;
  }
  function fmtTemp(c) {
    const C = Math.round(c) + ' °C', F = Math.round(c * 9 / 5 + 32) + ' °F';
    return get('ui.tempOrder') === 'F' ? F + ' / ' + C : C + ' / ' + F;
  }
  /* fan label fallback (the shell may define its own window.HGFanName; that one wins) */
  function fanName(rawName) { const m = get('ui.fanNames'); return (m && m[rawName]) || FAN_DEFAULTS[rawName] || rawName; }

  /* ---------- start-up: once the shell exists ---------- */
  let started = false;
  function start() {
    if (started) return; started = true;
    apply();
    wrapTemp();
    if (!window.HGFanName) window.HGFanName = fanName;
    const s = shell();
    if (s && typeof s.onChange === 'function') s.onChange(k => { if (KEYS.includes(k) || k === 'theme') apply(); if (k === 'accent') enforceAccent(); });
    // the shell rewrites accent and grid colours on theme switches, focus and after loading saved settings
    new MutationObserver(() => { enforceAccent(); applyGrid(); }).observe(root, { attributes: true, attributeFilter: ['style', 'data-theme'] });
    window.addEventListener('focus', () => setTimeout(apply, 0));
    const watchNav = () => {
      const nav = document.querySelector('.nav'); if (!nav || nav.__hgCz) return; nav.__hgCz = true;
      let t = 0;
      new MutationObserver(() => { if (navBusy) return; clearTimeout(t); t = setTimeout(applyNav, 30); }).observe(nav, { childList: true, attributes: true, attributeFilter: ['class'] });
    };
    watchNav(); setTimeout(() => { watchNav(); apply(); }, 1500);
    window.addEventListener('hashchange', () => setTimeout(applyGreeting, 80));
  }
  // early pass from saved values (no flash), then the full start once the shell script has run
  try { apply(); } catch { /* the page is still loading */ }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else setTimeout(start, 0);

  /* ================================================================ the "Make it yours" UI */
  let ui = null; // { container, ctx, offStatus }

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat(3)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
    return el;
  }
  function toast(msg) { try { const c = (ui && ui.ctx) || window.HGctx; if (c && c.toast) c.toast(msg); } catch { /* ignore */ } }
  function info(id, text) {
    const c = (ui && ui.ctx) || window.HGctx;
    try {
      if (c && typeof c.info === 'function') { const r = c.info('custom.' + id, text); if (r instanceof Node && r.isConnected !== undefined && r.nodeName !== '#text') return r; }
    } catch { /* fall back */ }
    return h('button', { class: 'hg-cz-info', type: 'button', title: text, 'aria-label': 'About this: ' + text, onclick: () => toast(text) }, 'ⓘ');
  }
  function row(id, label, desc, control, stack) {
    return h('div', { class: 'hg-settings-row' + (stack ? ' hg-settings-row-stack' : '') },
      h('div', { class: 'hg-settings-label' },
        h('div', { class: 'hg-settings-name' }, h('span', { id: 'hg-cz-l-' + id }, label), info(id, desc)),
        h('div', { class: 'hg-settings-desc' }, desc)),
      h('div', { class: 'hg-settings-control', 'aria-labelledby': 'hg-cz-l-' + id }, control));
  }
  function card(group, title, sub, ...rows) {
    const reset = h('button', { class: 'hg-cz-reset', type: 'button', onclick: () => { reset_(group); toast(title + ' is back to default.'); } }, 'Reset to default');
    return h('section', { class: 'hg-settings-card hg-cz-card', 'data-cz': group },
      h('div', { class: 'hg-cz-cardhead' }, h('h2', { class: 'hg-settings-h2' }, title), reset),
      sub ? h('p', { class: 'hg-settings-sub' }, sub) : null, rows);
  }
  function seg(key, options, label, after) {
    const cur = get(key);
    const wrap = h('div', { class: 'hg-settings-seg', role: 'radiogroup', 'aria-label': label });
    const btns = options.map(([val, text]) => h('button', {
      class: 'hg-settings-segbtn', type: 'button', role: 'radio', 'aria-checked': String(cur === val), tabindex: cur === val ? '0' : '-1',
      onclick: () => choose(val)
    }, text));
    function choose(val, focus) {
      btns.forEach((b, i) => { const on = options[i][0] === val; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
      if (get(key) !== val) { set(key, val); if (after) after(val); }
    }
    wrap.addEventListener('keydown', e => {
      const i = options.findIndex(o => o[0] === get(key)); let j = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % options.length;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + options.length) % options.length;
      if (j >= 0) { e.preventDefault(); choose(options[j][0], true); }
    });
    wrap.append(...btns);
    return wrap;
  }
  function sw(key, label, after) {
    const b = h('button', { class: 'hg-settings-switch', type: 'button', role: 'switch', 'aria-checked': String(!!get(key)), 'aria-label': label }, h('span', { class: 'hg-settings-knob' }));
    b.addEventListener('click', () => { const next = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(next)); set(key, next); if (after) after(next); });
    return b;
  }
  function mini(text, label, onclick, disabled) { return h('button', { class: 'hg-cz-mini', type: 'button', 'aria-label': label, title: label, disabled: !!disabled, onclick }, text); }

  /* ---- preview ---- */
  function preview() {
    const t = h('b', { class: 'hg-cz-pv-big' }, fmtTemp(52));
    const box = h('div', { class: 'hg-cz-preview', 'aria-label': 'Live preview' },
      h('div', { class: 'hg-cz-pv-label' }, 'Live preview'),
      h('div', { class: 'hg-cz-pv-card' },
        h('div', { class: 'hg-cz-pv-row' }, h('span', { class: 'hg-cz-pv-dot' }), h('span', { class: 'hg-cz-pv-title' }, 'Processor'), h('span', { class: 'pill hg-cz-pv-pill' }, 'Normal')),
        t,
        h('p', { class: 'hg-cz-pv-sum' }, 'Plain sentence: the processor is cool and has lots of headroom.'),
        pvChart(),
        h('div', { class: 'hg-cz-pv-btns' }, h('span', { class: 'hg-cz-pv-btn primary' }, 'Primary button'), h('span', { class: 'hg-cz-pv-btn' }, 'Other button'))));
    box.__temp = t;
    return box;
  }
  function pvChart() {
    const vals = [40, 62, 48, 75, 55, 68, 50];
    const box = h('div', { class: 'hg-cz-pv-bars', 'aria-hidden': 'true' }, vals.map(v => h('i', { style: '--v:' + v + '%' })));
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('preserveAspectRatio', 'none');
    const pts = vals.map((v, i) => (i * 100 / (vals.length - 1)).toFixed(1) + ',' + (100 - v)).join(' ');
    const area = document.createElementNS(NS, 'polygon'); area.setAttribute('points', '0,100 ' + pts + ' 100,100');
    const line = document.createElementNS(NS, 'polyline'); line.setAttribute('points', pts);
    svg.append(area, line); box.append(svg);
    return box;
  }
  function refreshPreview() {
    if (!ui) return;
    const p = ui.container.querySelector('.hg-cz-preview') || document.querySelector('.hg-cz-preview'); // settings.js moves the cards out of the container
    if (p && p.__temp) p.__temp.textContent = fmtTemp(52);
  }

  /* ---- groups ---- */
  function secGreeting() {
    const cur = get('ui.greetName');
    const input = h('input', { class: 'hg-settings-input', type: 'text', maxlength: '24', spellcheck: 'false', autocomplete: 'off', placeholder: '{{OWNER_NAME_JS}}', value: cur, 'aria-label': 'Name on Home' });
    const presets = [['', "Hari's default"]];
    const btns = presets.map(([v, t]) => h('button', { class: 'hg-settings-segbtn', type: 'button', role: 'radio', 'aria-checked': String(cur === v), onclick: () => { input.value = v; save(); } }, t));
    function save() {
      const v = set('ui.greetName', input.value);
      btns.forEach((b, i) => b.setAttribute('aria-checked', String(presets[i][0] === v)));
    }
    let t = 0; input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(save, 300); });
    return card('greeting', 'Greeting', 'App name and icon are just above. This is the name Home says hello to.',
      row('greetName', 'Name on Home', "Home greets you by this name. Hari's default says {{OWNER_NAME_JS}}. Type anything you like (up to 24 letters).",
        h('div', { class: 'hg-cz-stackctl' }, h('div', { class: 'hg-settings-seg', role: 'radiogroup', 'aria-label': 'Greeting presets' }, btns), input), true));
  }

  function secText() {
    return card('text', 'Text and spacing', 'Bigger text is easier to read from across the desk.',
      row('textSize', 'Text size', 'Makes everything in the app bigger or smaller, like zooming in. Normal is what Hari designed.',
        seg('ui.textSize', [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large'], ['xl', 'Extra large']], 'Text size')),
      row('density', 'Density', 'Comfortable leaves breathing room. Compact fits more on screen by tightening the gaps.',
        seg('ui.density', [['comfortable', 'Comfortable'], ['compact', 'Compact']], 'Density')),
      row('radius', 'Corner roundness', 'How round the corners of cards and buttons are.',
        seg('ui.radius', [['sharp', 'Sharp'], ['normal', 'Normal'], ['round', 'Round']], 'Corner roundness')));
  }

  function secColour() {
    const cur = get('accent');
    const pair = accentPair();
    const name = h('span', { class: 'hg-settings-swname' });
    const setName = () => { const p = accentPair(); const a = ACCENTS.find(x => x[0] === p.id); name.textContent = a ? a[1] + (a[5] ? ' (' + a[5] + ')' : '') : 'Custom colour ' + get('accent'); };
    const picker = h('input', { class: 'hg-cz-picker', type: 'color', value: HEX_RE.test(cur) ? cur : pair.light, 'aria-label': 'Pick any colour', title: 'Pick any colour' });
    const sws = ACCENTS.map(a => h('button', {
      class: 'hg-settings-swatch', type: 'button', role: 'radio', 'aria-checked': String(pair.id === a[0]),
      'aria-label': a[1] + (a[5] ? ' (' + a[5] + ')' : ''), title: a[1] + (a[5] ? ', ' + a[5] : ''),
      style: '--hg-settings-sw:' + a[2] + ';--hg-settings-sw-dark:' + a[3],
      onclick: () => pick(a[4] ? a[0] : a[2])
    }, h('span', { class: 'hg-settings-swatch-dot' })));
    function pick(v) {
      set('accent', v);
      const p = accentPair();
      sws.forEach((b, i) => b.setAttribute('aria-checked', String(ACCENTS[i][0] === p.id)));
      if (p.id !== 'custom') picker.value = p.light;
      setName();
    }
    let pt = 0; picker.addEventListener('input', () => { clearTimeout(pt); pt = setTimeout(() => pick(picker.value), 120); });
    setName();
    const themeOpts = [
      ['auto', 'Match Windows', 'Follows your system', 'hg-cz-prev-s'],
      ['light', 'Light', 'Shore mist', 'hg-cz-prev-l'],
      ['dark', 'Dark', 'Dusk indigo', 'hg-cz-prev-d']
    ];
    const themeCards = h('div', { class: 'hg-cz-themes', role: 'radiogroup', 'aria-label': 'Theme' }, themeOpts.map(([val, name, hint, cls]) => h('button', {
      class: 'hg-cz-theme', type: 'button', role: 'radio', 'aria-checked': String(get('theme') === val), 'data-theme-opt': val,
      onclick: () => { set('theme', val); themeCards.querySelectorAll('.hg-cz-theme').forEach(b => b.setAttribute('aria-checked', String(b.getAttribute('data-theme-opt') === get('theme')))); }
    }, h('span', { class: 'hg-cz-prev ' + cls, 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')), h('span', { class: 'hg-cz-theme-name' }, name), h('span', { class: 'hg-settings-why' }, hint))));
    return card('colour', 'Colour and background', null,
      row('theme', 'Theme', 'Pick how the app looks. Match Windows follows light and dark mode on your PC. The theme button in the sidebar changes it too.', themeCards, true),
      row('accent', 'Accent colour', "The colour of buttons, highlights and charts. Each preset has a light and a dark shade so it reads well in both themes. The last circle lets you pick any colour.",
        h('div', { class: 'hg-cz-stackctl' }, h('div', { class: 'hg-settings-inline' }, h('div', { class: 'hg-settings-swatches', role: 'radiogroup', 'aria-label': 'Accent colour' }, sws), picker), name), true),
      row('grid', 'Background grid', 'The soft squares behind everything. Stronger makes them easier to see. The grid is always on.',
        seg('ui.gridStrength', [[100, 'Soft'], [200, 'Stronger']], 'Background grid')),
      row('motion', 'Animations', 'Auto follows the Windows setting "Animation effects". Off stops fades, slides and spinners everywhere in the app.',
        seg('ui.motion', [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']], 'Animations')));
  }

  function secHome() {
    const big = get('ui.home.bigNumbers');
    const selects = big.map((id, slot) => {
      const s = h('select', { class: 'hg-cz-select', 'aria-label': 'Big number ' + (slot + 1) },
        BIG_NUMBERS.map(b => h('option', { value: b[0], selected: b[0] === id }, b[1])));
      s.addEventListener('change', () => {
        const cur = get('ui.home.bigNumbers'), v = s.value, other = cur.indexOf(v);
        if (other !== -1 && other !== slot) { cur[other] = cur[slot]; selects[other].value = cur[slot]; } // swap so all 4 stay different
        cur[slot] = v; set('ui.home.bigNumbers', cur);
      });
      return h('label', { class: 'hg-cz-slot' }, h('span', null, 'Number ' + (slot + 1)), s);
    });
    const cardsBox = h('ol', { class: 'hg-cz-list' });
    function drawCards() {
      const shown = get('ui.home.cards');
      const all = shown.filter(id => HOME_CARDS.some(c => c[0] === id)).concat(HOME_CARDS.map(c => c[0]).filter(id => !shown.includes(id)));
      cardsBox.textContent = '';
      all.forEach(id => {
        const label = (HOME_CARDS.find(c => c[0] === id) || [id, id])[1], on = shown.includes(id), i = shown.indexOf(id);
        const cb = h('input', { type: 'checkbox', checked: on, 'aria-label': 'Show ' + label });
        cb.addEventListener('change', () => { const s = get('ui.home.cards'); if (cb.checked) s.push(id); else s.splice(s.indexOf(id), 1); set('ui.home.cards', s); drawCards(); });
        const move = d => { const s = get('ui.home.cards'), j = i + d; [s[i], s[j]] = [s[j], s[i]]; set('ui.home.cards', s); drawCards(); const b = cardsBox.querySelector('[data-id="' + id + '"] [data-d="' + d + '"]'); if (b && !b.disabled) b.focus(); };
        const up = mini('▲', 'Move ' + label + ' up', () => move(-1), !on || i === 0); up.setAttribute('data-d', '-1');
        const dn = mini('▼', 'Move ' + label + ' down', () => move(1), !on || i === shown.length - 1); dn.setAttribute('data-d', '1');
        cardsBox.append(h('li', { class: 'hg-cz-item' + (on ? '' : ' off'), 'data-id': id }, h('label', { class: 'hg-cz-check' }, cb, h('span', null, label)), h('span', { class: 'hg-cz-moves' }, up, dn)));
      });
    }
    drawCards();
    return card('home', 'Home', 'Pick what Home shows first.',
      row('bigNumbers', 'The 4 big numbers', 'The four large numbers at the top of Home. Pick any four; choosing one that is already used swaps the two.',
        h('div', { class: 'hg-cz-slots' }, selects), true),
      row('homeCards', 'Cards on Home', 'Tick the cards you want on Home and use the arrows to set their order. Unticked cards are hidden, not deleted.', cardsBox, true));
  }

  function secNav() {
    const box = h('ol', { class: 'hg-cz-list' });
    let dragId = null;
    function draw() {
      const v = get('ui.nav'), links = navLinks();
      box.textContent = '';
      if (!links.length) { box.append(h('li', { class: 'hg-cz-empty' }, 'The menu is not on this page.')); return; }
      const ids = links.map(a => a.getAttribute('data-view'));
      ids.forEach((id, i) => {
        const a = links[i], orig = origLabel(a), locked = !!NAV_LOCK[id], hidden = v.hidden.includes(id);
        const name = h('input', { class: 'hg-settings-input hg-cz-navname', type: 'text', maxlength: '24', value: v.names[id] || '', placeholder: orig, 'aria-label': 'Name for ' + orig, disabled: locked });
        let t = 0;
        name.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { const n = get('ui.nav'); const s = cleanText(name.value, 24); if (s && s !== orig) n.names[id] = s; else delete n.names[id]; set('ui.nav', n); }, 300); });
        const eye = h('button', { class: 'hg-cz-mini hg-cz-eye', type: 'button', 'aria-pressed': String(!hidden), disabled: locked,
          title: locked ? orig + ' always stays so you can get back' : (hidden ? 'Show ' : 'Hide ') + orig,
          onclick: () => { const n = get('ui.nav'); const k = n.hidden.indexOf(id); if (k === -1) n.hidden.push(id); else n.hidden.splice(k, 1); set('ui.nav', n); draw(); } }, hidden ? 'Hidden' : 'Shown');
        const move = d => { const n = get('ui.nav'), o = ids.slice(), j = i + d; [o[i], o[j]] = [o[j], o[i]]; n.order = o; set('ui.nav', n); draw(); const b = box.querySelector('[data-id="' + id + '"] [data-d="' + d + '"]'); if (b && !b.disabled) b.focus(); };
        const up = mini('▲', 'Move ' + orig + ' up', () => move(-1), i === 0); up.setAttribute('data-d', '-1');
        const dn = mini('▼', 'Move ' + orig + ' down', () => move(1), i === ids.length - 1); dn.setAttribute('data-d', '1');
        const li = h('li', { class: 'hg-cz-item hg-cz-navitem' + (hidden ? ' off' : ''), 'data-id': id, draggable: 'true' },
          h('span', { class: 'hg-cz-grip', 'aria-hidden': 'true', title: 'Drag to move' }, '⠿'),
          h('span', { class: 'hg-cz-orig' }, orig), name, eye, h('span', { class: 'hg-cz-moves' }, up, dn));
        li.addEventListener('dragstart', e => { dragId = id; li.classList.add('dragging'); try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); } catch { /* ignore */ } });
        li.addEventListener('dragend', () => { li.classList.remove('dragging'); dragId = null; });
        li.addEventListener('dragover', e => { if (dragId && dragId !== id) { e.preventDefault(); li.classList.add('over'); } });
        li.addEventListener('dragleave', () => li.classList.remove('over'));
        li.addEventListener('drop', e => {
          e.preventDefault(); li.classList.remove('over'); if (!dragId || dragId === id) return;
          const o = ids.filter(x => x !== dragId); o.splice(o.indexOf(id) + (ids.indexOf(dragId) < i ? 1 : 0), 0, dragId);
          const n = get('ui.nav'); n.order = o; set('ui.nav', n); draw();
        });
        box.append(li);
      });
    }
    draw();
    const c = card('nav', 'Sidebar menu', 'Rename, hide or reorder the pages in the menu. Home and Settings always stay so you can always get back.',
      row('nav', 'Menu items', 'Type a new name (leave it empty to keep the original), press Shown/Hidden to hide a page, and drag the dots or use the arrows to reorder.', box, true));
    c.__redraw = draw;
    return c;
  }

  function secFans() {
    const box = h('ul', { class: 'hg-cz-list hg-cz-fans' });
    const rpmEls = {};
    function fanList() {
      const sens = ui && ui.ctx && typeof ui.ctx.sensors === 'function' ? ui.ctx.sensors() : null;
      const out = [];
      const add = (f, gpu) => { if (f && typeof f.name === 'string' && !out.some(x => x.name === f.name)) out.push({ name: f.name, rpm: f.rpm, gpu }); };
      if (sens) {
        ((sens.motherboard && sens.motherboard.fans) || []).forEach(f => add(f, false));
        ((sens.gpu && sens.gpu.fans) || []).forEach(f => add(f, true));
      }
      for (const k of Object.keys(FAN_DEFAULTS).concat(Object.keys(get('ui.fanNames')))) if (!out.some(x => x.name === k)) out.push({ name: k, rpm: null, gpu: /^GPU/i.test(k) });
      return out;
    }
    function rpmText(r, gpu) { return r == null ? 'no reading' : Math.round(r) === 0 ? (gpu ? '0 RPM (resting; it spins up when the card warms up)' : '0 RPM (not spinning or not connected)') : Math.round(r) + ' RPM'; }
    function draw() {
      const names = get('ui.fanNames');
      box.textContent = '';
      fanList().forEach(f => {
        const input = h('input', { class: 'hg-settings-input hg-cz-fanname', type: 'text', maxlength: '30', value: names[f.name] || '', placeholder: f.name, 'aria-label': 'Name for ' + f.name });
        let t = 0;
        input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => {
          const m = get('ui.fanNames'), s = cleanText(input.value, 30);
          if (s) m[f.name] = s; else delete m[f.name];
          set('ui.fanNames', m);
        }, 300); });
        const rpm = h('span', { class: 'hg-cz-rpm' + (f.rpm ? ' on' : '') }, rpmText(f.rpm, f.gpu));
        rpmEls[f.name] = rpm;
        box.append(h('li', { class: 'hg-cz-item hg-cz-fan' }, h('span', { class: 'hg-cz-orig' }, f.name), input, rpm));
      });
    }
    draw();
    const c = card('fans', 'Name your fans', 'The sensors only know fans as "Fan #1", "Fan #2" and so on. Give them real names and every page uses them.',
      row('fanNames', 'Fan names', 'Spin a fan up, for example by gaming, and watch which number climbs. Leave a box empty to use the sensor name.', box, true));
    c.__live = () => {
      const list = fanList();
      if (list.some(f => !rpmEls[f.name])) { draw(); return; }
      list.forEach(f => { const el = rpmEls[f.name]; if (el) { el.textContent = rpmText(f.rpm, f.gpu); el.classList.toggle('on', !!f.rpm); } });
    };
    return c;
  }

  function secCharts() {
    const ex = h('span', { class: 'hg-cz-example' }, 'Example: ' + fmtTemp(52));
    return card('charts', 'Charts and units', null,
      row('chartStyle', 'Chart style', 'Lines show how things change over time. Bars where possible turns history charts into bars, which some people find easier to compare.',
        seg('ui.charts.style', [['lines', 'Lines'], ['bars', 'Bars where possible']], 'Chart style')),
      row('chartSummaries', 'Plain-sentence summaries', 'The one-line summary above each chart, like "Your processor stayed cool all day". Turn off for charts only.',
        sw('ui.charts.summaries', 'Plain-sentence summaries')),
      row('tempOrder', 'Temperature order', 'Temperatures always show both units. Pick which one comes first.',
        h('div', { class: 'hg-cz-stackctl' }, seg('ui.tempOrder', [['C', '°C first'], ['F', '°F first']], 'Temperature order', () => { ex.textContent = 'Example: ' + fmtTemp(52); refreshPreview(); }), ex)));
  }

  function tempStepper(key, label) {
    const [lo, hi] = NUM_RANGE[key];
    const inp = h('input', { class: 'hg-settings-input hg-cz-num', type: 'number', min: String(lo), max: String(hi), step: '1', value: String(get(key)), 'aria-label': label + ' in °C and °F' });
    const out = h('span', { class: 'hg-cz-out hg-cz-both' });
    const show = c => { out.textContent = '°C (' + Math.round(c * 9 / 5 + 32) + ' °F)'; };
    show(get(key));
    let t = 0;
    const commit = () => { clearTimeout(t); const v = set(key, inp.value); inp.value = String(v); show(v); };
    inp.addEventListener('input', () => { const n = Number(inp.value); if (isFinite(n) && inp.value !== '') show(Math.min(hi, Math.max(lo, n))); clearTimeout(t); t = setTimeout(commit, 700); });
    inp.addEventListener('change', commit);
    return h('div', { class: 'hg-settings-inline' }, inp, out);
  }
  function secFun() {
    return card('fun', 'Fun extras', 'Small touches Hari added. Turn off anything you do not want.',
      row('funGreeting', 'Playful greeting', 'Changes the Home greeting by time of day, like "Morning" or "Still up?" late at night. Off always says "What\'s up".', sw('fun.greeting.enabled', 'Playful greeting')),
      row('funRecap', 'Post-game summary', 'After a gaming session, a short card on Home: how long it lasted, how warm the graphics card got and about how much electricity it used.', sw('fun.recap.enabled', 'Post-game summary')),
      row('funRecapHours', 'Keep the summary for', 'How long the card stays on Home after a session. You can always dismiss it sooner.',
        seg('fun.recap.hours', [[6, '6 h'], [12, '12 h'], [24, '24 h'], [48, '48 h']], 'Keep the summary for')),
      row('funReport', 'Weekly report card', 'A grade from A to F for temperatures, storage, updates, crashes and restart habits over the last 7 days, with one tip. Lives in Care.', sw('fun.reportcard.enabled', 'Weekly report card')),
      row('funReportHome', 'Show the report card on Home on Sundays', 'On Sundays, a small card on Home with the overall grade and the tip.', sw('fun.reportcard.homeSunday', 'Show the report card on Home on Sundays')));
  }
  function secHeat() {
    return card('alerts', 'Heat alerts', 'Temperatures are typed in °C; the °F value is shown next to each one.',
      row('heatOn', 'Heat alerts (Windows notification)', 'A quiet Windows notification only when the PC gets really hot. Normal gaming warmth never pops up.', sw('alerts.heat.enabled', 'Heat alerts')),
      row('heatGpu', 'Really hot: graphics card', 'The graphics card temperature that counts as really hot. 90 °C / 194 °F is a safe default. Allowed: 80 to 100 °C (176 to 212 °F).', tempStepper('alerts.heat.hotC', 'Really hot: graphics card')),
      row('heatCpu', 'Really hot: processor', "The processor's own limit is 89 °C / 192 °F, where it slows itself down to stay safe, so this alert sits just below that. Allowed: 80 to 89 °C (176 to 192 °F).", tempStepper('alerts.heat.cpuHotC', 'Really hot: processor')),
      row('heatCooldown', 'At most one alert every', 'Minutes to wait before another heat notification.',
        seg('alerts.heat.cooldownMin', [[10, '10 min'], [30, '30 min'], [60, '1 h'], [120, '2 h'], [240, '4 h']], 'At most one alert every')),
      row('heatQuiet', 'Never during games', 'While a game or anything else is fullscreen, the alert waits and shows after you finish.', sw('alerts.heat.quietInGames', 'Never during games')),
      row('warmGpu', 'Warm: graphics card', 'Warm is normal in games. Warm never interrupts; it is only mentioned in the post-game summary.', tempStepper('alerts.warm.gpuC', 'Warm: graphics card')),
      row('warmCpu', 'Warm: processor', 'Warm is normal in games. Warm never interrupts; it is only mentioned in the post-game summary.', tempStepper('alerts.warm.cpuC', 'Warm: processor')),
      row('warmRecap', 'Mention warm temps in the post-game summary', 'Adds one line to the summary when a session ran warm.', sw('alerts.warm.inRecap', 'Mention warm temps in the post-game summary')));
  }

  /* ---- Life and AI ---- */
  function numIn(key, min, max, label, unit) {
    const inp = h('input', { class: 'hg-settings-input hg-cz-num', type: 'number', min: String(min), max: String(max), step: '1', value: String(get(key)), 'aria-label': label });
    inp.addEventListener('change', () => { inp.value = String(set(key, Number(inp.value))); });
    return unit ? h('span', { class: 'hg-cz-stackctl' }, inp, h('span', { class: 'hg-cz-out' }, unit)) : inp;
  }
  function secLife() {
    return card('lifetrack', 'Life tracking', 'Habits, mood, sleep, gym, money, car and career, all saved as notes in your {{AI_NAME_JS}} vault on this PC.',
      row('lifeOn', 'Track my life', 'Turns the Life page, the Home check-in and logging from chat on or off. Your notes stay in the vault either way.', sw('life.enabled', 'Track my life')),
      row('lifeMode', 'Life page style', 'Simple shows today and a few quick buttons. Full adds charts, money and car pages.', seg('life.mode', [['simple', 'Simple'], ['full', 'Full']], 'Life page style')),
      row('lifeHome', 'Check-in on Home', 'A small card on Home for mood, sleep and habits. Two taps and done.', sw('life.checkinOnHome', 'Check-in on Home')),
      row('lifeHealth', 'Health and gym', 'Workouts, weight and steps.', sw('life.track.health', 'Health and gym')),
      row('lifeMoney', 'Money', 'Spending by month and category, from bank exports you drop into the imports folder. Nothing connects to your bank.', sw('life.track.money', 'Money')),
      row('lifeCar', 'Car', 'Car maintenance and coding log.', sw('life.track.car', 'Car')),
      row('lifeCareer', 'Career', 'Work wins and what you learned.', sw('life.track.career', 'Career')),
      row('lifeImports', 'Read dropped-in exports', 'Files you drop into 00 Inbox\\Imports (bank, health or fitness exports) get read on this PC and filed into your notes. Raw files never leave the PC.', sw('life.imports.enabled', 'Read dropped-in exports')),
      row('lifeOverDollars', 'Flag spending over', 'A category counts as over when it is this many dollars above its usual month.', numIn('life.money.overDollars', 1, 1000, 'Flag spending over', 'dollars')),
      row('lifeOverPct', 'And over', 'It also has to be this much above its usual month, so small categories do not nag you.', numIn('life.money.overPct', 1, 100, 'And over', 'percent')));
  }
  function secAI() {
    const confirmIn = h('input', { class: 'hg-settings-input', type: 'text', maxlength: '10', placeholder: 'Type FORGET', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Type FORGET to confirm' });
    const forgetBtn = h('button', { class: 'hg-settings-btn hg-settings-btn-danger', type: 'button', onclick: () => {
      if (confirmIn.value.trim() !== 'FORGET') { toast('Type FORGET in the box first.'); confirmIn.focus(); return; }
      const c = (ui && ui.ctx) || window.HGctx;
      if (!c || !c.api || !c.online) { toast("Open PC Manager from the desktop icon to do this."); return; }
      forgetBtn.disabled = true;
      Promise.resolve(c.api.post('/api/ai/memory/forget-all', { confirm: 'FORGET' })).then(r => { toast((r && r.message) || 'Done.'); confirmIn.value = ''; }, () => toast("Couldn't reach the app. Try again in a few seconds.")).then(() => { forgetBtn.disabled = false; });
    } }, 'Forget everything learned');
    return card('aichat', '{{AI_NAME_JS}}', 'Your local AI. It runs on this PC and nothing leaves it.',
      row('aiOn', '{{AI_NAME_JS}} chat', 'The Talk page and the orb. Off means the app never starts the AI by itself.', sw('ai.chat.enabled', '{{AI_NAME_JS}} chat')),
      row('aiModel', 'Model', 'The 8B model is smarter; the 1.7B one is quicker and tiny. While you game it switches to a lighter setup by itself if the graphics card is busy.', seg('ai.chat.model', AI_MODELS, 'Model')),
      row('aiLong', 'Long read', 'Lets the AI read longer notes and chats at once. Uses more graphics memory, so it only kicks in when there is room.', sw('ai.chat.longContext', 'Long read')),
      row('aiSave', 'Save my chats', 'Saves chats as notes in 00 Inbox\\Chats so your second brain keeps them. Obvious secrets like passwords and card numbers are blanked out.', sw('ai.chat.saveChats', 'Save my chats')),
      row('aiMemory', 'Let it learn about me', '{{AI_NAME_JS}} remembers useful things from your chats so it gets to know you. It all stays on this PC in 02 Areas\\Me\\Profile.md. You can see, edit or forget anything.', sw('ai.memory.enabled', 'Let it learn about me')),
      row('aiReview', 'Review what it learned', 'Shows "learned N things today" on Home with Keep, Edit and Forget. Anything you do not touch is kept after a day.', sw('ai.memory.review', 'Review what it learned')),
      row('aiForget', 'Forget everything learned', 'Moves everything {{AI_NAME_JS}} learned (the auto part of your Profile and the me pages in your wiki) to the Recycle Bin. Your own notes and chats stay. Type FORGET to confirm.', h('div', { class: 'hg-cz-stackctl' }, confirmIn, forgetBtn)));
  }
  function secWeekly() {
    const cur = get('ai.weekly.time').split(' ');
    const day = h('select', { class: 'hg-settings-input', 'aria-label': 'Day' }, DAYS.map(d => h('option', { value: d, selected: d === cur[0] }, d)));
    const time = h('input', { class: 'hg-settings-input', type: 'time', value: cur[1], 'aria-label': 'Time' });
    const save = () => { const v = set('ai.weekly.time', day.value + ' ' + time.value); const p = String(v).split(' '); day.value = p[0]; time.value = p[1]; };
    day.addEventListener('change', save); time.addEventListener('change', save);
    return card('weekly', 'Your week note', 'Once a week the local AI writes a short "your week" note from your logs and PC data. Saved to your vault and shown on Home.',
      row('weeklyOn', 'Write my week note', 'Skipped while you are gaming; it waits until you are done.', sw('ai.weekly.enabled', 'Write my week note')),
      row('weeklyTime', 'When', 'Day and time to write it. If the PC is off then, it writes it the next time you are on.', h('div', { class: 'hg-cz-stackctl' }, day, time)));
  }
  function secApp() {
    return card('appid', 'App and phone', 'How the app opens and what your phone may do.',
      row('appName', 'App name', 'The name on the window, the desktop icon and the top of the menu.', seg('ui.appName', APP_NAMES, 'App name')),
      row('startPage', 'Open on', 'The page the app shows when it opens. "Where I left off" reopens the last page you used.', seg('ui.startPage', START_PAGES, 'Open on')),
      row('phoneChat', 'Let my phone chat with {{AI_NAME_JS}}', 'Your iPhone (on home Wi-Fi, paired with this PC) can send messages to {{AI_NAME_JS}}. The AI still runs only on this PC. Off by default.', sw('phone.aiChat', 'Let my phone chat with {{AI_NAME_JS}}')));
  }
  function secVoice() {
    return card('voice', 'Voice and orb', 'Push to talk only. No always-on microphone.',
      row('voiceOn', 'Talk to {{AI_NAME_JS}}', 'The orb on Home and in {{AI_NAME_JS}}. Tap it or hold Space while it is selected. Your voice turns into text on this PC and never leaves it.', sw('ai.voice.enabled', 'Talk to {{AI_NAME_JS}}')),
      row('voiceSpeak', 'Spoken replies', 'When {{AI_NAME_JS}} reads its answer out loud. "When I talk" means only after you used your voice; typed questions get text answers.', seg('ai.voice.speakMode', SPEAK_MODES, 'Spoken replies', v => { set('ai.voice.speak', v !== 'never'); })),
      row('voiceVoice', 'Voice', 'Which voice reads the answers.', seg('ai.voice.voice', VOICES, 'Voice')),
      row('voiceKey', 'Hold to talk key', 'Hold this key while the orb is selected to talk.', seg('ai.voice.pushToTalkKey', PTT_KEYS, 'Hold to talk key')));
  }

  function secWarranty() {
    const date = h('input', { class: 'hg-settings-input hg-cz-date', type: 'date', value: get('ui.warranty.purchaseDate'), min: '2000-01-01', max: '2100-12-31', 'aria-label': 'Purchase date' });
    const ends = h('span', { class: 'hg-cz-out hg-cz-both' });
    const showEnds = () => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(get('ui.warranty.purchaseDate')); if (!m) { ends.textContent = ''; return; } const e = new Date(+m[1] + 1, m[2] - 1, +m[3]); ends.textContent = 'Warranty ends ' + e.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }); };
    showEnds();
    date.addEventListener('change', () => { const v = set('ui.warranty.purchaseDate', date.value); date.value = v; showEnds(); });
    const note = key => {
      const inp = h('input', { class: 'hg-settings-input', type: 'text', maxlength: '120', spellcheck: 'false', autocomplete: 'off', value: get(key), placeholder: 'Not filled in yet', 'aria-label': key.endsWith('psu') ? 'Power supply' : 'Case' });
      let t = 0; inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => set(key, inp.value), 400); });
      inp.addEventListener('change', () => { clearTimeout(t); set(key, inp.value); });
      return inp;
    };
    return card('warranty', 'Warranty and specs', 'Used by My PC for the warranty countdown and the parts list.',
      row('purchaseDate', 'Purchase date', 'The day the PC was bought. The 1 year warranty counts from this date. Check your receipt.', h('div', { class: 'hg-cz-stackctl' }, date, ends)),
      row('warrantyReminders', 'Warranty reminders', 'Shows a gentle note on Home 60 days and 14 days before the warranty ends. Never a popup.', sw('ui.warranty.reminders', 'Warranty reminders')),
      row('specsPsu', 'Power supply (your note)', "Software can't see these, so type the exact name from the receipt or the label inside.", note('ui.specs.manual.psu')),
      row('specsCase', 'Case (your note)', "Software can't see these, so type the exact name from the receipt or the label inside.", note('ui.specs.manual.case')),
      row('showSerials', 'Show serial numbers by default', "You need these for warranty claims and support. Don't post them online.", sw('ui.specs.showSerials', 'Show serial numbers by default')));
  }

  function secBackup() {
    const file = h('input', { type: 'file', accept: '.json,application/json', class: 'hg-cz-file', 'aria-label': 'Choose a customization file', tabindex: '-1' });
    file.addEventListener('change', () => { const f = file.files && file.files[0]; file.value = ''; if (f) importFile(f); });
    const btn = (t, fn, cls) => h('button', { class: 'hg-settings-btn' + (cls ? ' ' + cls : ''), type: 'button', onclick: fn }, t);
    return h('section', { class: 'hg-settings-card hg-cz-card', 'data-cz': 'backup' },
      h('div', { class: 'hg-cz-cardhead' }, h('h2', { class: 'hg-settings-h2' }, 'Save, share and reset')),
      row('export', 'Export my customization', 'Saves all your choices on this page as a small file (hg-customization.json) in Downloads. Keep it as a backup or move it to another PC.',
        btn('Export', exportFile)),
      row('import', 'Import a customization', 'Loads a file you exported before. Only look and layout choices are read from it; nothing else on the PC changes.',
        h('div', null, btn('Import...', () => file.click()), file)),
      row('resetAll', 'Reset everything', 'Puts every choice in "Make it yours" and "Fun and alerts" back the way Hari set it up. The app name and icon stay as they are.',
        btn('Reset everything', () => { if (window.confirm('Reset every "Make it yours" choice to how Hari set it up?')) { reset_('all'); toast('Everything is back to how Hari set it up.'); } }, 'hg-settings-btn-danger')));
  }

  /* ---------- export / import / reset ---------- */
  function snapshot() { const o = {}; for (const k of KEYS) o[k] = copy(get(k)); return o; }
  function exportFile() {
    const data = { app: "PC Manager", kind: 'customization', version: 1, exported: new Date().toISOString(), settings: snapshot() };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'hg-customization.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Saved hg-customization.json to your Downloads folder.');
  }
  function importFile(f) {
    if (f.size > 200000) { toast('That file is too big to be a customization file.'); return; }
    const r = new FileReader();
    r.onload = () => {
      let d = null; try { d = JSON.parse(String(r.result)); } catch { /* bad */ }
      const s = d && typeof d === 'object' ? (d.settings && typeof d.settings === 'object' ? d.settings : d) : null;
      if (!s) { toast('That file is not a customization file from this app.'); return; }
      let n = 0;
      for (const k of KEYS) if (k in s) { set(k, s[k]); n++; }
      toast(n ? 'Loaded ' + n + ' choices from ' + f.name + '.' : 'Nothing to load in that file.');
      rerender();
    };
    r.onerror = () => toast('Could not read that file.');
    r.readAsText(f);
  }
  function reset_(group) {
    const keys = group === 'all' ? KEYS : (GROUPS[group] || []);
    for (const k of keys) set(k, copy(DEFAULTS[k]));
    if (group === 'all' || group === 'nav') { try { localStorage.removeItem('nav.layout'); } catch { /* ignore */ } }
    rerender();
  }

  /* ---------- render ---------- */
  function rerender() {
    if (!ui || !ui.container.isConnected) return;
    const y = window.scrollY;
    draw();
    window.scrollTo(0, y);
  }
  function draw() {
    const c = ui.container;
    c.textContent = '';
    ui.fans = secFans();
    ui.nav = secNav();
    c.append(h('div', { class: 'hg-cz' },
      preview(),
      secGreeting(), secText(), secColour(), secHome(), ui.nav, ui.fans, secWarranty(), secCharts(),
      h('div', { class: 'hg-cz-group' }, h('h2', null, 'Fun and alerts'), h('p', null, "Hari's extras, and when the PC is allowed to warn you about heat.")),
      secFun(), secHeat(),
      h('div', { class: 'hg-cz-group' }, h('h2', null, 'Life and AI'), h('p', null, 'Your second brain, life tracking and {{AI_NAME_JS}}. Everything stays on this PC.')),
      secApp(), secLife(), secAI(), secWeekly(), secVoice(), secBackup()));
    try { if (ui.ctx && typeof ui.ctx.enhance === 'function') ui.ctx.enhance(c); } catch { /* ignore */ }
  }
  function render(container, ctx) {
    if (ui && ui.off) { try { ui.off(); } catch { /* ignore */ } }
    ui = { container, ctx: ctx || window.HGctx || {} };
    draw();
    if (typeof ui.ctx.onStatus === 'function') {
      const mine = ui;
      try {
        const off = ui.ctx.onStatus(() => { if (ui === mine && container.isConnected && mine.fans && mine.fans.__live) mine.fans.__live(); });
        if (typeof off === 'function') ui.off = off;
      } catch { /* ignore */ }
    }
  }

  window.addEventListener('hg:customize', refreshPreview);

  window.HGCustomize = {
    KEYS, DEFAULTS, BIG_NUMBERS: BIG_NUMBERS.map(b => ({ id: b[0], label: b[1], about: b[2] })),
    HOME_CARDS: HOME_CARDS.map(c => ({ id: c[0], label: c[1] })), ACCENTS: ACCENTS.map(a => ({ id: a[0], name: a[1], light: a[2], dark: a[3] })),
    get: k => copy(get(k)), set, apply, render, reset: reset_, fanName, formatTemp: fmtTemp
  };
})();
