/* PC Manager: Settings view.
   Fully offline. Talks only to the 127.0.0.1 helper through ctx.api. No AI, no network.
   Contract: HGViews.settings = { title, icon, render(container, ctx), destroy() } */
(() => {
  'use strict';

  // Phone companion section. Set to false to hide it again.
  const PHONE_ENABLED = true;

  const DEFAULTS = {
    appName: "PC Manager",
    appIcon: null,
    accent: 'shore',
    theme: 'dark',
    showNote: true,
    alertsEnabled: true,
    historyDays: 90,
    widgetEnabled: false
  };
  const KEYS = Object.keys(DEFAULTS);
  const STAMP_KEY = 'settingsUpdatedAt';

  const ACCENTS = [
    // Preset names match the shell's ctx.settings.set('accent', ...) presets.
    { id: 'shore', name: 'Shore blue', hex: '#4257b3', dark: '#86b4e8', tag: 'default' },
    { id: 'sky', name: 'Sky blue', hex: '#1b7fd1', dark: '#6cc4ff' },
    { id: 'indigo', name: 'Indigo', hex: '#4f46e5', dark: '#a5b4fc' },
    { id: 'teal', name: 'Teal', hex: '#0f766e', dark: '#5eead4' },
    { id: 'green', name: 'Green', hex: '#15803d', dark: '#86efac' },
    { id: 'graphite', name: 'Graphite', hex: '#334155', dark: '#cbd5e1' }
  ];
  const HEX_RE = /^#[0-9a-f]{6}$/i;
  const HISTORY = [[30, '30 days'], [90, '90 days'], [180, '180 days'], [365, '365 days'], [0, 'Forever']];
  const NAME_RE = /^[A-Za-z0-9 ']{1,30}$/; // desktop shortcut names: letters, digits, spaces, apostrophe, max 30
  const DASH_DEFAULT = "PC Manager", AI_DEFAULT = "HariAI";
  const DASH_SUGGEST = 'PC Manager', AI_SUGGEST = '{{AI_NAME_JS}}';
  const DASH_ICON_DEFAULT = 'gift', AI_ICON_DEFAULT = 'gift-ai';
  const OFFLINE_WHY = "Needs the app's background part, which is not running right now.";

  let st = null; // live state for the current render
  const extra = {}; // cards the shell hands over: layouts (Edit the menu, Reset all layouts), appearance and share (the desktop app's own switches)

  /* ---------- small helpers ---------- */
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
  const isObj = v => v != null && typeof v === 'object';
  function pick(o, paths) {
    for (const p of paths) {
      let v = o;
      for (const part of p.split('.')) { if (!isObj(v)) { v = undefined; break; } v = v[part]; }
      if (v !== undefined && v !== null) return v;
    }
    return undefined;
  }
  function truthy(v) {
    if (v === true) return true;
    if (typeof v === 'string') return /^(ok|on|yes|true|running|present|installed|active|healthy)$/i.test(v);
    if (isObj(v)) return v.ok === true || v.running === true || v.present === true || v.installed === true || v.active === true;
    return false;
  }
  function fmtBytes(n) {
    n = Number(n);
    if (!isFinite(n) || n < 0) return null;
    const u = ['bytes', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i === 0 ? Math.round(n) : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + u[i];
  }
  function fmtDate(v) {
    if (v == null || v === '') return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v)); // date-only: read as local, not UTC
    let d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : m ? new Date(+m[1], m[2] - 1, +m[3]) : new Date(String(v));
    if (isNaN(d.getTime())) return String(v);
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  }
  function toMs(v) {
    if (v == null) return null;
    if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
    const t = Date.parse(String(v));
    return isNaN(t) ? null : t;
  }
  function ago(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + (s === 1 ? ' second' : ' seconds') + ' ago';
    const m = Math.round(s / 60);
    if (m < 60) return m + (m === 1 ? ' minute' : ' minutes') + ' ago';
    const hr = Math.round(m / 60);
    return hr + (hr === 1 ? ' hour' : ' hours') + ' ago';
  }
  function safeText(v, fallback) {
    if (v == null || v === '' || (typeof v === 'number' && !isFinite(v))) return fallback;
    if (isObj(v)) { try { return JSON.stringify(v); } catch { return fallback; } }
    return String(v);
  }
  function toast(msg) {
    try { if (st && st.ctx && typeof st.ctx.toast === 'function') st.ctx.toast(msg); } catch { /* ignore */ }
  }
  function withTimeout(p, ms) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("The app's background part did not answer in time.")), ms);
      Promise.resolve(p).then(v => { clearTimeout(t); res(v); }, e => { clearTimeout(t); rej(e); });
    });
  }
  async function call(method, path, body, ms) {
    const api = st && st.ctx && st.ctx.api;
    if (!api || typeof api[method] !== 'function') throw new Error("The app's background part is not available.");
    let r = await withTimeout(method === 'get' ? api.get(path) : api.post(path, body), ms || 8000);
    if (r && typeof r.json === 'function' && 'ok' in r) { // tolerate a raw fetch Response
      if (!r.ok) throw new Error("The app's background part could not do that.");
      r = await r.json().catch(() => null);
    }
    if (isObj(r) && r.ok === false) throw new Error(safeText(r.error || r.message, "The app's background part could not do that."));
    return r;
  }
  const errText = e => safeText(e && e.message, 'Something went wrong.');

  /* ---------- settings storage ---------- */
  function readLocal(ctx) {
    const s = {};
    const get = k => { try { return ctx.settings && ctx.settings.get(k); } catch { return undefined; } };
    for (const k of KEYS) s[k] = clean(k, get(k));
    return { s, stamp: Number(get(STAMP_KEY)) || 0 };
  }
  function clean(k, v) {
    const d = DEFAULTS[k];
    switch (k) {
      case 'appName': { const t = typeof v === 'string' ? v.replace(/\u2019/g, "'").trim() : ''; return NAME_RE.test(t) ? t : d; }
      case 'appIcon': return typeof v === 'string' && v ? v : null;
      case 'accent': {
        if (ACCENTS.some(a => a.id === v)) return v;
        if (typeof v !== 'string') return d;
        const lv = v.toLowerCase();
        if (lv === '#38d0ff') return 'shore'; // the helper's old built-in default, never picked by hand
        const m = ACCENTS.find(a => a.hex.toLowerCase() === lv || a.dark.toLowerCase() === lv);
        if (m) return m.id;
        return HEX_RE.test(v) ? v : d; }
      case 'theme': return v === 'light' ? 'light' : v === 'auto' ? 'auto' : 'dark';
      case 'historyDays': { const n = Number(v); return HISTORY.some(x => x[0] === n) && v !== null && v !== '' ? n : d; }
      default: return typeof v === 'boolean' ? v : d;
    }
  }
  // Only the keys changed on this page are sent (a patch), so an old open copy can never overwrite newer settings.
  function payload() {
    const o = {};
    for (const k of Object.keys(st.changed || {})) {
      if (k === 'alertsEnabled') o.alerts = { enabled: !!st.s.alertsEnabled }; // the server mirrors alerts.enabled to telemetry
      else if (k === 'accent') {
        // the helper only accepts accent as #rrggbb: send the preset's light shade (the shell maps it back to the name)
        const ac = ACCENTS.find(a => a.id === st.s.accent);
        if (ac) o.accent = ac.hex; else if (HEX_RE.test(String(st.s.accent || ''))) o.accent = st.s.accent;
      } else if (KEYS.includes(k)) o[k] = st.s[k];
    }
    return o;
  }
  function save(key, value) {
    st.s[key] = value;
    (st.changed = st.changed || {})[key] = 1;
    st.stamp = Date.now();
    try { st.ctx.settings.set(key, value); st.ctx.settings.set(STAMP_KEY, st.stamp); } catch { /* shell storage unavailable */ }
    try { window.dispatchEvent(new CustomEvent('hg:setting', { detail: { key, value } })); } catch { /* ignore */ }
    if (key === 'theme' || key === 'accent') applyLook();
    st.dirty = true;
    clearTimeout(st.pushTimer);
    st.pushTimer = setTimeout(push, 250);
  }
  async function push() {
    if (!st || st.destroyed) return;
    const mine = st;
    if (!helperOK()) { st.dirty = true; setSaveNote('local'); return; }
    let err = null;
    const body = payload(), sent = Object.keys(st.changed || {});
    if (!Object.keys(body).length) { st.dirty = false; return; }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await call('post', '/api/settings', body);
        err = null;
        break;
      } catch (e) {
        err = e;
        if (mine !== st) return;
        if (attempt === 0) await new Promise(r => setTimeout(r, 900)); // one quiet retry
      }
    }
    if (mine !== st) return;
    if (!err) { sent.forEach(k => { if (st.changed) delete st.changed[k]; }); st.dirty = false; setSaveNote('ok'); return; }
    st.dirty = true;
    await probe();
    if (mine !== st) return;
    const kind = helperOK() ? 'refused' : 'local';
    setSaveNote(kind);
    if (kind === 'refused') toast('Settings were not saved (' + errText(err).replace(/\.$/, '') + '). They are kept in this browser and will be sent again later.');
    else toast("The app's background part is not running, so settings are kept in this browser for now.");
  }
  function setSaveNote(kind) {
    const el = st.ui.saveNote;
    if (!el) return;
    clearTimeout(st.noteTimer);
    if (kind === 'local' || kind === 'refused') {
      el.className = 'hg-settings-savenote hg-settings-savenote-local';
      el.textContent = kind === 'local' ? "Saved on this PC only (the app's background part is offline)" : "Saved on this PC only (it could not be stored yet)";
      el.hidden = false;
    } else {
      el.className = 'hg-settings-savenote hg-settings-savenote-ok';
      el.textContent = 'Saved';
      el.hidden = false;
      st.noteTimer = setTimeout(() => { if (st) el.hidden = true; }, 1600);
    }
  }
  const shellLive = () => !!(st.ctx.settings && typeof st.ctx.settings.onChange === 'function');
  function applyLook() {
    if (shellLive()) return; // the real shell applies theme and accent itself on settings.set
    const root = document.documentElement;
    const theme = st.s.theme === 'dark' ? 'dark' : 'light';
    root.setAttribute('data-theme', theme);
    root.style.colorScheme = theme;
    const a = ACCENTS.find(x => x.id === st.s.accent);
    root.style.setProperty('--accent', a ? (theme === 'dark' ? a.dark : a.hex) : (HEX_RE.test(st.s.accent) ? st.s.accent : ACCENTS[0].hex));
  }

  /* ---------- online handling ---------- */
  // Online = the shell's helper status when it has one (ctx.status / ctx.online),
  // otherwise our own GET /api/status result. A failed /api/settings never means offline.
  function readOnline(v) {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') return /^(ok|online|up|running|ready|connected)$/i.test(v) ? true : /^(offline|down|error|stopped|disconnected)$/i.test(v) ? false : undefined;
    if (isObj(v)) {
      const x = pick(v, ['online', 'helper', 'ok', 'up', 'connected', 'running']);
      return x === undefined ? undefined : typeof x === 'boolean' ? x : readOnline(x);
    }
    return undefined;
  }
  function shellOnline() {
    const c = st.ctx;
    try {
      if (typeof c.status === 'function') { const v = readOnline(c.status()); if (v !== undefined) return v; }
      if (typeof c.online === 'function') return !!c.online();
      if (typeof c.online === 'boolean') return c.online;
    } catch { /* fall back to our own check */ }
    return undefined;
  }
  function helperOK() {
    const v = shellOnline();
    return v !== undefined ? v : st.helper !== false;
  }
  // Decide online from GET /api/status (only used when the shell gives no status).
  async function probe() {
    if (shellOnline() !== undefined) { syncOnline(); return; }
    try { await call('get', '/api/status', null, 5000); if (st) setHelper(true); }
    catch { if (st) setHelper(false); }
  }
  function setHelper(v) {
    if (st.helper === v) return;
    st.helper = v;
    syncOnline();
  }
  function needsHelper(btn) {
    const why = h('span', { class: 'hg-settings-why', hidden: true }, OFFLINE_WHY);
    st.helperBtns.push({ btn, why });
    return why;
  }
  function syncOnline() {
    if (!st || st.destroyed) return;
    const ok = helperOK();
    for (const { btn, why } of st.helperBtns) {
      btn.disabled = !ok || !!btn._busy || !!btn._invalid;
      why.hidden = ok;
      if (!ok) btn.setAttribute('title', OFFLINE_WHY); else btn.removeAttribute('title');
    }
    if (st.ui.banner) st.ui.banner.hidden = ok;
    renderStatus();
  }
  function setBusy(btn, busy, label) {
    btn._busy = busy;
    if (busy) { btn._label = btn.textContent; btn.textContent = label; }
    else if (btn._label) btn.textContent = btn._label;
    btn.disabled = busy || !helperOK() || !!btn._invalid;
    btn.setAttribute('aria-busy', busy ? 'true' : 'false');
  }
  async function action(id, extra, ms) {
    return call('post', '/api/action', Object.assign({ id }, extra || {}), ms);
  }

  /* ---------- building blocks ---------- */
  function infoBtn(key, desc) {
    let r;
    try { r = typeof st.ctx.info === 'function' ? st.ctx.info('setting.' + key) : undefined; } catch { r = undefined; }
    if (r instanceof Node) { r.classList && r.classList.add('hg-settings-infowrap'); return r; }
    const text = typeof r === 'string' && r.trim() ? r.trim() : desc;
    return h('button', {
      class: 'hg-settings-info', type: 'button', title: text, 'aria-label': 'More about this setting',
      onclick: () => toast(text)
    }, 'ⓘ');
  }
  function row(key, label, desc, control, opts) {
    opts = opts || {};
    const id = 'hg-settings-l-' + key;
    return h('div', { class: 'hg-settings-row' + (opts.stack ? ' hg-settings-row-stack' : '') },
      h('div', { class: 'hg-settings-label' },
        h('div', { class: 'hg-settings-name' }, h('span', { id }, label), infoBtn(key, desc)),
        h('div', { class: 'hg-settings-desc' }, desc)),
      h('div', { class: 'hg-settings-control', 'aria-labelledby': id }, control));
  }
  function card(title, sub, ...rows) {
    return h('section', { class: 'hg-settings-card' },
      h('h2', { class: 'hg-settings-h2' }, title),
      sub ? h('p', { class: 'hg-settings-sub' }, sub) : null,
      rows);
  }
  function toggle(key, label, onChange) {
    const btn = h('button', {
      class: 'hg-settings-switch', type: 'button', role: 'switch',
      'aria-checked': String(!!st.s[key]), 'aria-label': label
    }, h('span', { class: 'hg-settings-knob' }));
    btn.addEventListener('click', async () => {
      const next = btn.getAttribute('aria-checked') !== 'true';
      btn.setAttribute('aria-checked', String(next));
      if (onChange) {
        const ok = await onChange(next, btn);
        if (ok === false) { btn.setAttribute('aria-checked', String(!next)); return; }
      }
      save(key, next);
    });
    return btn;
  }
  function segmented(key, options, label) {
    const wrap = h('div', { class: 'hg-settings-seg', role: 'radiogroup', 'aria-label': label });
    const btns = options.map(([val, text]) => h('button', {
      class: 'hg-settings-segbtn', type: 'button', role: 'radio',
      'aria-checked': String(st.s[key] === val), tabindex: st.s[key] === val ? '0' : '-1',
      onclick: () => choose(val)
    }, text));
    function choose(val, focus) {
      btns.forEach((b, i) => {
        const on = options[i][0] === val;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
        if (on && focus) b.focus();
      });
      if (st.s[key] !== val) save(key, val);
    }
    wrap.addEventListener('keydown', e => {
      const i = options.findIndex(o => o[0] === st.s[key]);
      let j = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % options.length;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + options.length) % options.length;
      if (j >= 0) { e.preventDefault(); choose(options[j][0], true); }
    });
    wrap.append(...btns);
    return wrap;
  }
  function actionButton(text, onClick, primary) {
    const btn = h('button', { class: 'hg-settings-btn' + (primary ? ' hg-settings-btn-primary' : ''), type: 'button' }, text);
    btn.addEventListener('click', () => { if (!btn.disabled) onClick(btn); });
    return btn;
  }
  function reportView(r, emptyText) {
    const box = h('div', { class: 'hg-settings-report', role: 'status' });
    const rep = isObj(r) ? pick(r, ['report', 'steps', 'results', 'checks', 'message']) ?? r : r;
    if (rep == null || rep === '' || (isObj(rep) && !Array.isArray(rep) && !Object.keys(rep).length)) {
      box.append(emptyText);
    } else if (typeof rep === 'string' || typeof rep === 'number') {
      box.append(h('pre', { class: 'hg-settings-pre' }, String(rep)));
    } else if (Array.isArray(rep)) {
      if (!rep.length) box.append(emptyText);
      const ul = h('ul', { class: 'hg-settings-list' });
      for (const it of rep) {
        if (isObj(it)) {
          const name = safeText(pick(it, ['name', 'step', 'label', 'check', 'id']), 'Step');
          const okv = pick(it, ['ok', 'passed', 'fixed', 'status']);
          const good = okv === undefined ? null : truthy(okv) || okv === 'fixed' || okv === 'passed';
          const det = pick(it, ['detail', 'message', 'details', 'note']);
          ul.append(h('li', null,
            h('span', { class: 'hg-settings-dot hg-settings-dot-' + (good === null ? 'muted' : good ? 'ok' : 'bad') }),
            h('b', null, name), det != null ? ': ' + safeText(det, '') : ''));
        } else {
          ul.append(h('li', null, safeText(it, '')));
        }
      }
      box.append(ul);
    } else {
      const ul = h('ul', { class: 'hg-settings-list' });
      for (const [k, v] of Object.entries(rep)) if (v != null) ul.append(h('li', null, h('b', null, k), ': ' + safeText(v, '')));
      box.append(ul);
    }
    return box;
  }

  /* ---------- sections ---------- */
  // ui.* values are plain shell settings (the shell sends them to the app's background part).
  function getUi(k, d) { try { const v = st.ctx.settings && st.ctx.settings.get(k); return typeof v === 'string' && v.trim() ? v.trim() : d; } catch { return d; } }
  function setUi(k, v) { try { st.ctx.settings.set(k, v); } catch { /* shell storage unavailable */ } }
  // One name row. which = 'dash' (the dashboard, ui.appName) or 'ai' (the AI chat, ui.aiAppName).
  function nameRow(which) {
    const ai = which === 'ai';
    const key = ai ? 'ui.aiAppName' : 'ui.appName';
    const def = ai ? AI_DEFAULT : DASH_DEFAULT, sug = ai ? AI_SUGGEST : DASH_SUGGEST;
    const label = ai ? 'AI app name' : 'Dashboard name';
    const cur = () => ai ? getUi(key, def) : (getUi(key, '') || st.s.appName || def);
    const draftKey = ai ? 'aiNameDraft' : 'nameDraft';
    const input = h('input', {
      class: 'hg-settings-input', type: 'text', maxlength: '30', spellcheck: 'false', autocomplete: 'off',
      placeholder: sug, value: st[draftKey] != null ? st[draftKey] : cur(), 'aria-label': label
    });
    const msg = h('div', { class: 'hg-settings-field-msg', 'aria-live': 'polite' });
    const apply = actionButton('Apply', async btn => {
      const name = validate();
      if (!name) return;
      setBusy(btn, true, 'Renaming...');
      try {
        await action('rename-shortcut', { which, name }, 25000);
        if (ai) setUi(key, name);
        else { save('appName', name); setUi(key, name); try { document.title = name; } catch { /* ignore */ } }
        st[draftKey] = null;
        msg.className = 'hg-settings-field-msg hg-settings-good';
        msg.textContent = 'Renamed. The desktop icon now says "' + name + '". If you pinned it to the taskbar, pin it again to see the new name.';
        toast((ai ? 'AI app' : 'Dashboard') + ' renamed to ' + name);
      } catch (e) {
        msg.className = 'hg-settings-field-msg hg-settings-badtext';
        msg.textContent = 'Could not rename: ' + errText(e);
      } finally { setBusy(btn, false); validate(); }
    }, true);
    function validate() {
      const v = input.value.replace(/\u2019/g, "'").trim();
      st[draftKey] = input.value;
      let err = '';
      if (!v) err = 'Please type a name (1 to 30 characters).';
      else if (v.length > 30) err = 'That is too long. Use 30 characters or fewer.';
      else if (!NAME_RE.test(v)) err = 'Use only letters, numbers, spaces and apostrophes.';
      apply._invalid = !!err || v === cur();
      apply.disabled = apply._invalid || !helperOK() || !!apply._busy;
      if (err) { msg.className = 'hg-settings-field-msg hg-settings-badtext'; msg.textContent = err; }
      else if (msg.classList.contains('hg-settings-badtext')) { msg.textContent = ''; msg.className = 'hg-settings-field-msg'; }
      input.setAttribute('aria-invalid', err ? 'true' : 'false');
      return err ? null : v;
    }
    input.addEventListener('input', validate);
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !apply.disabled) apply.click(); });
    const why = needsHelper(apply);
    // one-tap suggestion: fills the box and applies it
    const chip = h('button', { class: 'hg-settings-chip', type: 'button', title: 'Use the name ' + sug, onclick: () => {
      if (cur() === sug) { input.value = sug; validate(); return; }
      input.value = sug; validate(); if (!apply.disabled) apply.click();
    } }, 'Use "' + sug + '"');
    validate();
    return row(ai ? 'aiAppName' : 'appName', label,
      ai ? 'What the AI chat app is called. Apply also renames its desktop icon.' : 'What the dashboard is called. Apply also renames its desktop icon.',
      h('div', { class: 'hg-settings-namebox' },
        h('div', { class: 'hg-settings-inline' }, input, apply, chip), msg, why), { stack: true });
  }

  function secPersonalize() {
    const dashNameRow = nameRow('dash');
    const aiNameRow = nameRow('ai');
    const pinNote = row('pinNote', 'Taskbar', 'After a rename, a pinned taskbar icon may keep its old name. Unpin it and pin the app again.', h('span'));

    // the app icon is fixed (the PC Manager gauge): there is no icon picker

    // Accent colour
    const swWrap = h('div', { class: 'hg-settings-swatches', role: 'radiogroup', 'aria-label': 'Accent colour' });
    const sws = ACCENTS.map(a => h('button', {
      class: 'hg-settings-swatch', type: 'button', role: 'radio', 'aria-checked': String(st.s.accent === a.id),
      'aria-label': a.name + (a.tag ? ' (' + a.tag + ')' : ''), title: a.name + (a.tag ? ', ' + a.tag : ''),
      style: '--hg-settings-sw:' + a.hex + ';--hg-settings-sw-dark:' + a.dark,
      onclick: () => {
        sws.forEach((b, i) => b.setAttribute('aria-checked', String(ACCENTS[i].id === a.id)));
        swName.textContent = a.name + (a.tag ? ' (' + a.tag + ')' : '');
        save('accent', a.id);
      }
    }, h('span', { class: 'hg-settings-swatch-dot' })));
    const cur = ACCENTS.find(a => a.id === st.s.accent);
    const swName = h('span', { class: 'hg-settings-swname' }, cur ? cur.name + (cur.tag ? ' (' + cur.tag + ')' : '') : 'Custom colour');
    swWrap.append(...sws);
    const accentRow = row('accent', 'Accent colour',
      'The colour of buttons, highlights and charts. Changes right away.',
      h('div', { class: 'hg-settings-inline' }, swWrap, swName));

    const themeRow = row('theme', 'Theme', 'Dark is easy on the eyes (the default). Light is bright and clear. Same as the theme button at the top of the app.',
      segmented('theme', [['dark', 'Dark'], ['light', 'Light']], 'Theme'));

    const noteRow = row('showNote', "Show Hari's note when the app opens",
      "Shows Hari's welcome message each time you open the app.",
      toggle('showNote', "Show Hari's note when the app opens"));

    // Theme and accent colour live in "Make it yours" (customize.js) when it is loaded.
    const own = {
      names: card('Names', 'What the dashboard and the AI app are called.', dashNameRow, aiNameRow, pinNote),
      welcome: card('Welcome note', null, noteRow)
    };
    if (!window.HGCustomize) own.look = card('Look', 'The colour of buttons and charts, and light or dark.', accentRow, themeRow);
    return own;
  }

  function renderIcons() {
    fillIcons(st.ui.iconsBox, 'dash');
    fillIcons(st.ui.iconsBoxAi, 'ai');
    syncOnline();
  }
  function fillIcons(box, which) {
    if (!box) return;
    const ai = which === 'ai';
    box.textContent = '';
    if (st.icons === undefined) { box.append(h('p', { class: 'hg-settings-muted' }, 'Loading icons...')); return; }
    if (st.icons === null) {
      box.append(h('p', { class: 'hg-settings-muted' }, "Icons appear here when the app's background part is running."));
      return;
    }
    if (!st.icons.length) { box.append(h('p', { class: 'hg-settings-muted' }, 'No icons were found.')); return; }
    const chosen = () => ai ? getUi('ui.aiIconId', AI_ICON_DEFAULT) : (st.s.appIcon || DASH_ICON_DEFAULT);
    const grid = h('div', { class: 'hg-settings-icongrid', role: 'radiogroup', 'aria-label': ai ? 'AI app icon' : 'Dashboard icon' });
    for (const ic of st.icons) {
      const sel = chosen() === ic.id;
      const b = h('button', {
        class: 'hg-settings-icon', type: 'button', role: 'radio', 'aria-checked': String(sel), title: ic.label
      },
      ic.png ? h('img', { src: ic.png, alt: '', width: '40', height: '40', loading: 'lazy', decoding: 'async' })
        : h('span', { class: 'hg-settings-icon-blank' }),
      h('span', { class: 'hg-settings-icon-label' }, String(ic.label || ic.id || '').replace(/^./, c => c.toUpperCase())));
      b.addEventListener('click', async () => {
        if (b.disabled || chosen() === ic.id) return;
        b.classList.add('hg-settings-icon-busy');
        try {
          await action('set-icon', ai ? { icon: ic.id, which: 'ai' } : { icon: ic.id }, 20000);
          if (ai) setUi('ui.aiIconId', ic.id); else save('appIcon', ic.id);
          grid.querySelectorAll('.hg-settings-icon').forEach(x => x.setAttribute('aria-checked', String(x === b)));
          toast('Icon changed to ' + ic.label + '. The desktop shortcut uses it now.');
        } catch (e) {
          toast('Could not change the icon: ' + errText(e));
        } finally { b.classList.remove('hg-settings-icon-busy'); }
      });
      grid.append(b);
      st.helperBtns.push({ btn: b, why: h('span') }); // icon buttons follow online state too
    }
    box.append(grid);
    const why = h('span', { class: 'hg-settings-why', hidden: true }, OFFLINE_WHY);
    st.helperBtns.push({ btn: h('button'), why });
    box.append(why);
  }

  function secAlerts() {
    return card('Alerts', null,
      row('alertsEnabled', 'Windows notifications',
        'Pops up a Windows message if the PC gets too hot, the disk is nearly full, or a game crashes.',
        toggle('alertsEnabled', 'Windows notifications')));
  }

  function secStats() {
    st.ui.dataSize = h('span', null, dataSizeText());
    return card('Stats & data', null,
      row('historyDays', 'History kept',
        'How long temperature and usage history is kept. Older readings are tidied away.',
        segmented('historyDays', HISTORY, 'History kept'), { stack: true }),
      h('p', { class: 'hg-settings-note' }, 'Gaming sessions, records and crash reports are always kept.'),
      st.ui.dataSizeRow = h('p', { class: 'hg-settings-note', hidden: !dataSizeText() },
        'Space used by history right now: ', st.ui.dataSize));
  }
  function dataSizeText() {
    const v = pick(st.sensors, ['dataBytes', 'dataSize', 'data.sizeBytes', 'data.bytes', 'storage.bytes', 'db.bytes', 'dbBytes', 'historyBytes']);
    if (typeof v === 'string' && v.trim() && isNaN(Number(v))) return v.trim();
    return v == null ? '' : fmtBytes(v) || '';
  }

  function secWidget() {
    const tg = st.ui.widgetSwitch = toggle('widgetEnabled', 'Mini widget', async (on, btn) => {
      if (!helperOK()) { toast(OFFLINE_WHY); return false; }
      btn._busy = true; btn.disabled = true;
      try {
        await action(on ? 'widget-on' : 'widget-off', null, 15000);
        toast(on ? 'Mini widget is on.' : 'Mini widget is off.');
        return true;
      } catch (e) {
        toast('Could not switch the widget ' + (on ? 'on' : 'off') + ': ' + errText(e));
        return false;
      } finally { btn._busy = false; btn.disabled = !helperOK(); }
    });
    const why = needsHelper(tg);
    return card('Mini widget', null,
      row('widgetEnabled', 'Mini widget',
        'A small always-on-top box showing temperatures and usage while you play.',
        h('div', { class: 'hg-settings-colend' }, tg, why)));
  }

  // "Detailed sensors" row (Sensors and fans). Same trusted flow as the Home card: GET/POST /api/sensors/setup, one Windows prompt, started only by this click.
  // Pure: the answer of GET /api/sensors/setup -> what the row shows.
  function detailedState(d) {
    if (!isObj(d) || d.ok === false || d.supported === false) return { known: false, on: false, busy: false, button: null, status: d && d.supported === false ? 'Windows only' : 'Unknown' };
    const busy = !!d.busy;
    const on = !!d.taskInstalled;                  // our collector task is installed: that is the part Undo removes
    const works = !!d.sensorsAvailable;
    if (busy) return { known: true, on, busy, button: null, status: 'Working...', note: safeText(d.message, '') };
    if (on) return { known: true, on, busy, button: 'undo', status: 'On', note: 'Undo removes the sensor reader and its Windows task.' };
    if (works) return { known: true, on: true, busy, button: null, status: 'On', note: 'Your sensors already work without it, so there is nothing to undo.' };
    return { known: true, on: false, busy, button: 'on', status: 'Off', note: d.state === 'declined' ? 'Nothing was changed.' : '' };
  }
  function secDetailedSensors() {
    const status = h('span', { class: 'hg-settings-stat-val', role: 'status', 'aria-live': 'polite' }, 'Checking...');
    const note = h('div', { class: 'hg-settings-out', role: 'status', hidden: true });
    const btn = actionButton('Turn on', () => run('install'), true);
    btn.hidden = true;
    const why = needsHelper(btn);
    let timer = 0, alive = true;
    function paint(d) {
      if (!alive || !st || st.destroyed) return;
      const v = detailedState(d);
      status.textContent = v.status;
      btn.hidden = !v.button;
      if (v.button) { btn.textContent = v.button === 'undo' ? 'Undo' : 'Turn on'; btn._label = null; btn._mode = v.button === 'undo' ? 'remove' : 'install'; }
      const msg = (d && d.state && d.message && d.state !== 'idle') ? d.message : (v.note || '');
      note.textContent = msg; note.hidden = !msg;
      btn._busy = v.busy; btn.disabled = v.busy || !helperOK();
      if (v.busy) { clearTimeout(timer); timer = setTimeout(refresh, 1500); }
    }
    async function refresh() {
      try { paint(await call('get', '/api/sensors/setup', null, 6000)); } catch { if (alive) { status.textContent = 'Unknown'; btn.hidden = true; } }
    }
    async function run(kind) {
      const action = btn._mode || kind;
      btn._busy = true; btn.disabled = true;
      try { paint(await call('post', '/api/sensors/setup', { action }, 15000)); }
      catch (e) { note.textContent = 'Could not start that: ' + errText(e); note.hidden = false; btn._busy = false; btn.disabled = !helperOK(); }
    }
    st.ui.detailedStop = () => { alive = false; clearTimeout(timer); };
    refresh();
    return card('Detailed sensors', null,
      row('detailedSensors', 'Detailed sensors',
        'CPU temperature, fan speeds and power. Needs a one-time Windows permission prompt. Turn it off any time with Undo.',
        h('div', { class: 'hg-settings-colend' }, h('div', { class: 'hg-settings-stat' }, status), btn, why)),
      note);
  }

  function secDashboard() {
    const btn = actionButton('Reset layout', () => {
      try { st.ctx.settings.set('dashboardLayout', null); } catch { /* ignore */ }
      toast('Dashboard layout reset. Open the Dashboard to see the original layout.');
    });
    btn.classList.add('hg-settings-btn-danger');
    return card('Dashboard', null,
      row('dashboardLayout', 'Reset layout',
        'Puts the dashboard cards back where Hari first placed them. Nothing else changes.', btn));
  }

  function secWallpaper() {
    const btn = actionButton('Fit wallpaper to my screen', async b => {
      setBusy(b, true, 'Fitting...');
      try { await action('fit-wallpaper', null, 30000); toast('Wallpaper fitted to your screen.'); }
      catch (e) { toast('Could not fit the wallpaper: ' + errText(e)); }
      finally { setBusy(b, false); }
    });
    const why = needsHelper(btn);
    return card('Wallpaper', null,
      row('fitWallpaper', 'Fit wallpaper',
        'Resizes the games wallpaper so it fills your screen without stretching. Useful after changing screens.',
        h('div', { class: 'hg-settings-colend' }, btn, why)));
  }

  function secPhone() {
    const HELP = 'iPhone and PC on the same home Wi-Fi. Click Connect your phone, scan the code with the iPhone Camera app, ' +
      'tap the banner to open it in Safari, then Share > Add to Home Screen. Not working? The PC network must be Private ' +
      '(Settings > Network & internet > Ethernet or Wi-Fi > Private) and the PC must be on. It never works on public Wi-Fi.';
    const pair = h('div', { id: 'hg-settings-pair', class: 'hg-settings-out', 'aria-live': 'polite' });
    const say = (cls, text) => { pair.textContent = ''; pair.append(h('p', { class: cls }, text)); };
    const msgOf = (r, fallback) => safeText(isObj(r) ? pick(r, ['message', 'msg', 'detail']) : r, fallback);

    const connect = actionButton('Connect your phone', async b => {
      setBusy(b, true, 'Opening...');
      try {
        const r = await action('pair-phone', null, 20000);
        say('hg-settings-good', msgOf(r, 'A window with a code opened on this PC. Scan it with your iPhone Camera app, tap the banner, then in Safari choose Share > Add to Home Screen.'));
      } catch (e) { say('hg-settings-badtext', 'Could not start pairing: ' + errText(e)); }
      finally { setBusy(b, false); }
    }, true);
    const whyC = needsHelper(connect);

    const forget = actionButton('Forget all phones', () => {
      forget.hidden = true; confirmBox.hidden = false; yes.focus();
    });
    const yes = actionButton('Yes, forget them', async b => {
      setBusy(b, true, 'Forgetting...');
      try {
        const r = await action('forget-phones', null, 15000);
        say('hg-settings-good', msgOf(r, 'All phones were forgotten. Connect again to use one.'));
      } catch (e) { say('hg-settings-badtext', 'Could not forget phones: ' + errText(e)); }
      finally { setBusy(b, false); closeConfirm(); }
    });
    const no = actionButton('Cancel', () => closeConfirm());
    forget.classList.add('hg-settings-btn-danger');
    yes.classList.add('hg-settings-btn-danger', 'hg-settings-btn-dangerfill');
    const closeConfirm = () => { confirmBox.hidden = true; forget.hidden = false; };
    const confirmBox = h('div', { class: 'hg-settings-confirm', hidden: true, role: 'alertdialog', 'aria-label': 'Forget all phones?' },
      h('p', { class: 'hg-settings-confirm-q' }, 'Forget all phones? Each phone will need to scan a new code to connect again.'),
      h('div', { class: 'hg-settings-inline' }, yes, no));
    const whyF = needsHelper(forget);
    needsHelper(yes).remove();

    const netOut = h('p', { class: 'hg-settings-muted', hidden: true });
    const net = actionButton('Open network type setting', async b => {
      setBusy(b, true, 'Opening...');
      try { await call('post', '/api/launch', { id: 'settings-network' }, 10000); netOut.hidden = true; }
      catch { netOut.textContent = 'Open it yourself: Settings > Network & internet > your network > Private.'; netOut.hidden = false; }
      finally { setBusy(b, false); }
    });
    const whyN = needsHelper(net);

    const sec = card('Phone', 'See your PC stats on your phone.',
      row('phone', 'Connect your phone', HELP,
        h('div', null,
          h('div', { class: 'hg-settings-inline' }, connect, forget, net),
          whyC,
          confirmBox, netOut, pair), { stack: true }));
    whyF.remove(); whyN.remove(); // one offline note is enough for this row
    // Extra info: home network only, no account, no internet.
    const nameEl = sec.querySelector('.hg-settings-name');
    if (nameEl) {
      const extra = 'Works only on your home network. No account, no sign-in and no internet: the phone talks straight to this PC over your Wi-Fi.';
      nameEl.lastChild.replaceWith(infoBtn('phone', extra));
      nameEl.append(h('span', { class: 'hg-settings-tag' }, 'Home Wi-Fi only'));
    }
    if (!PHONE_ENABLED) sec.hidden = true;
    return sec;
  }

  function secRepair() {
    st.ui.statusList = h('div', { class: 'hg-settings-status' });
    st.ui.repairOut = h('div', { class: 'hg-settings-out' });
    const repair = actionButton('Repair app', async b => {
      setBusy(b, true, 'Repairing...');
      st.ui.repairOut.textContent = '';
      st.ui.repairOut.append(h('p', { class: 'hg-settings-muted' }, 'Checking and fixing. This can take a minute.'));
      try {
        const r = await action('repair', null, 120000);
        st.ui.repairOut.textContent = '';
        st.ui.repairOut.append(h('p', { class: 'hg-settings-good' }, 'Repair finished.'), reportView(r, 'Everything was already fine.'));
        loadStatus();
      } catch (e) {
        st.ui.repairOut.textContent = '';
        st.ui.repairOut.append(h('p', { class: 'hg-settings-badtext' }, 'Repair could not finish: ' + errText(e)));
      } finally { setBusy(b, false); }
    }, true);
    const whyR = needsHelper(repair);
    const self = actionButton('Run self-test', async b => {
      setBusy(b, true, 'Testing...');
      st.ui.repairOut.textContent = '';
      try {
        const r = await action('selftest', null, 120000);
        st.ui.repairOut.append(h('p', { class: 'hg-settings-good' }, 'Self-test finished.'), reportView(r, 'All checks passed.'));
      } catch (e) {
        st.ui.repairOut.append(h('p', { class: 'hg-settings-badtext' }, 'Self-test could not run: ' + errText(e)));
      } finally { setBusy(b, false); }
    });
    const whyS = needsHelper(self);
    st.ui.selfRow = row('selftest', 'Self-test', 'Runs a quick check of every part and lists the results. Changes nothing.',
      h('div', { class: 'hg-settings-colend' }, self, whyS));
    st.ui.selfRow.hidden = !hasSelftest();
    renderStatus();
    return card('Repair & health', null,
      row('status', 'Component status', 'Shows whether each part of the app is working.', st.ui.statusList, { stack: true }),
      row('repair', 'Repair app',
        "Fixes common problems: restarts the app's background part and sensors, and restores the shortcut and settings files. Your history is kept.",
        h('div', { class: 'hg-settings-colend' }, repair, whyR)),
      st.ui.selfRow,
      st.ui.repairOut);
  }
  function hasSelftest() {
    const acts = pick(st.status, ['actions', 'capabilities', 'features']);
    if (Array.isArray(acts)) return acts.includes('selftest');
    if (isObj(acts)) return !!acts.selftest;
    return pick(st.status, ['selftest']) === true;
  }
  function renderStatus() {
    const box = st.ui && st.ui.statusList;
    if (!box) return;
    box.textContent = '';
    const items = [];
    const helper = helperOK();
    items.push(['App background part', helper ? 'ok' : 'bad', helper ? (st.helper ? 'Running' : 'Checking...') : 'Not running']);

    // Sensors: freshness from /api/sensors, falling back to /api/status
    let sensors;
    const ts = toMs(pick(st.sensors, ['ts', 'time', 'timestamp', 'updated', 'updatedAt', 'lastUpdate']));
    if (!helper) sensors = ['muted', 'Unknown'];
    else if (ts) {
      const age = Date.now() - ts;
      sensors = age < 30000 ? ['ok', 'Live, ' + Math.max(0, Math.round(age / 1000)) + ' s ago']
        : age < 300000 ? ['warn', 'Slow, ' + Math.round(age / 60000) + ' min ago']
          : ['bad', 'No recent readings'];
    } else {
      const s = pick(st.status, ['sensors', 'components.sensors']);
      sensors = s === undefined ? ['muted', st.sensors === undefined ? 'Checking...' : 'No readings yet'] : truthy(s) ? ['ok', 'Working'] : ['bad', 'Not working'];
    }
    items.push(['Sensors', sensors[0], sensors[1]]);

    const comp = isObj(st.comp) ? st.comp : null;
    const cw = comp && comp.widget;
    if (isObj(cw)) {
      const installed = cw.installed !== false && cw.ok !== false;
      items.push(['Mini widget', cw.running ? 'ok' : installed ? 'muted' : 'warn', cw.running ? 'Running' : installed ? 'Off' : 'Missing']);
    } else {
      const w = pick(st.status, ['widget', 'components.widget', 'widgetRunning']);
      const pend = helper && st.comp === undefined;
      items.push(['Mini widget', w === undefined ? 'muted' : truthy(w) ? 'ok' : 'muted',
        w === undefined ? (pend ? 'Checking...' : helper ? 'Not reported' : 'Unknown') : truthy(w) ? 'Running' : 'Off']);
    }

    const cg = comp && (comp.gameMode || comp.gamemode);
    if (isObj(cg) || typeof cg === 'boolean') {
      const okG = typeof cg === 'boolean' ? cg : cg.ok !== false && cg.present !== false;
      items.push(['Game Mode', okG ? 'ok' : 'warn', okG ? 'Ready' : 'Missing']);
    } else {
      const g = pick(st.status, ['gameMode', 'gamemode', 'components.gameMode', 'gameModePresent']);
      const pend = helper && st.comp === undefined;
      items.push(['Game Mode', g === undefined ? 'muted' : truthy(g) ? 'ok' : 'warn',
        g === undefined ? (pend ? 'Checking...' : helper ? 'Not reported' : 'Unknown') : truthy(g) ? 'Ready' : 'Missing']);
    }
    if (comp) {
      const extra = [['benchmark', 'Benchmark tool'], ['sensorsTask', 'Sensor recorder'], ['shortcut', 'Desktop shortcut']];
      for (const [k, label] of extra) {
        const c = comp[k];
        if (!isObj(c)) continue;
        items.push([label, c.ok === false ? 'warn' : 'ok', c.ok === false ? 'Needs repair' : (c.state ? String(c.state).slice(0, 24) : 'OK')]);
      }
    }

    for (const [name, tone, text] of items) {
      box.append(h('div', { class: 'hg-settings-stat' },
        h('span', { class: 'hg-settings-dot hg-settings-dot-' + tone }),
        h('span', { class: 'hg-settings-stat-name' }, name),
        h('span', { class: 'hg-settings-stat-val' }, text)));
    }
    if (st.ui.selfRow) st.ui.selfRow.hidden = !hasSelftest();
  }

  function secAbout() {
    st.ui.version = h('span', null);
    st.ui.build = h('span', null);
    renderAbout();
    return card('About', null,
      h('p', { class: 'hg-settings-about' },
        "PC Manager runs fully offline and contains no AI. It only shows your PC's info and opens your apps when you click."),
      h('dl', { class: 'hg-settings-dl' },
        h('dt', null, 'Version'), h('dd', null, st.ui.version),
        h('dt', null, 'Build date'), h('dd', null, st.ui.build)),
      // visible on the card itself: the footer About link lives in a hidden view, so this is the working way to the Licenses window
      h('p', { class: 'hg-settings-about' },
        h('button', { class: 'hg-settings-btn', type: 'button', 'data-testid': 'about-licenses', onclick: () => { try { if (window.pcm && typeof window.pcm.licenses === 'function') window.pcm.licenses(); else if (window.pcm && typeof window.pcm.about === 'function') window.pcm.about(); } catch { /* ignore */ } } }, 'Licenses'),
        ' ', h('button', { class: 'hg-settings-btn', type: 'button', 'data-testid': 'about-card', onclick: () => { try { if (window.pcmAbout) window.pcmAbout.open(); } catch { /* ignore */ } } }, 'About PC Manager')),
      h('p', { class: 'hg-settings-sign' }, 'Built for {{OWNER_NAME_JS}} by Hari, Nov 2026'));
  }
  function renderAbout() {
    if (!st.ui.version) return;
    const v = pick(st.status, ['version', 'appVersion', 'app.version']);
    const b = pick(st.status, ['buildDate', 'built', 'build.date']);
    // Fallback: the date this page was built, stamped in by build-gift-page.py.
    const pageBuilt = typeof window.HG_BUILD_DATE === 'string' ? window.HG_BUILD_DATE : '';
    const pageVer = typeof window.HG_BUILD_VERSION === 'string' ? window.HG_BUILD_VERSION : '';
    st.ui.version.textContent = safeText(v, pageVer || (st.status === undefined ? 'Checking...' : 'Not reported'));
    const bd = (typeof b === 'string' || typeof b === 'number') ? fmtDate(b) : '';
    st.ui.build.textContent = bd || (pageBuilt ? (fmtDate(pageBuilt) || pageBuilt) : (st.status === undefined ? 'Checking...' : 'Not reported'));
  }

  /* ---------- loading ---------- */
  async function loadSettings() {
    try {
      const mine = st;
      const r = await call('get', '/api/settings');
      if (st !== mine || st.destroyed) return;
      const srv = isObj(r) && isObj(r.settings) ? r.settings : r;
      if (!isObj(srv)) return;
      if (isObj(srv.alerts) && typeof srv.alerts.enabled === 'boolean' && typeof srv.alertsEnabled !== 'boolean') srv.alertsEnabled = srv.alerts.enabled;
      const srvStamp = Number(srv[STAMP_KEY]) || 0;
      let changed = false;
      for (const k of KEYS) {
        if (!(k in srv) || (st.changed && st.changed[k])) continue; // the helper wins, except keys changed here and not sent yet
        if (k === 'theme' && srv[k] !== 'light' && srv[k] !== 'dark') continue; // "auto" never overrides the chosen theme
        if (k === 'theme' && srv[k] !== 'light' && srv[k] !== 'dark') continue; // 'auto' or missing: keep this PC's theme
        const v = clean(k, srv[k]);
        if (v !== st.s[k]) { st.s[k] = v; changed = true; try { st.ctx.settings.set(k, v); } catch { /* ignore */ } }
      }
      if (srvStamp) { st.stamp = srvStamp; try { st.ctx.settings.set(STAMP_KEY, srvStamp); } catch { /* ignore */ } }
      if (changed) { applyLook(); rebuild(); }
    } catch {
      // A 400 or missing settings file is not "offline": keep the local copy and let /api/status decide.
      await probe();
      if (st && !helperOK()) setSaveNote('local');
    }
  }
  async function loadIcons() {
    const mine = st;
    try {
      const r = await call('get', '/api/icons');
      if (st !== mine || st.destroyed) return; // the view was closed while this was loading
      const list = Array.isArray(r) ? r : isObj(r) && Array.isArray(r.icons) ? r.icons : [];
      st.icons = list.filter(isObj).filter(i => i.id != null).map(i => ({
        id: String(i.id),
        label: safeText(i.label != null ? i.label : i.name, String(i.id)),
        current: i.current === true,
        png: typeof i.png === 'string' && i.png.startsWith('data:image/') ? i.png : null
      }));
    } catch { if (st !== mine || st.destroyed) return; st.icons = null; }
    if (st.icons) { const c = st.icons.find(i => i.current); if (c && !(st.changed && st.changed.appIcon)) st.s.appIcon = c.id; }
    renderIcons();
  }
  async function loadStatus() {
    const [s, sn, cp] = await Promise.allSettled([call('get', '/api/status'), call('get', '/api/sensors'), call('get', '/api/components')]);
    if (!st || st.destroyed) return;
    st.status = s.status === 'fulfilled' && isObj(s.value) ? s.value : null;
    st.sensors = sn.status === 'fulfilled' && isObj(sn.value) ? sn.value : null;
    st.comp = cp.status === 'fulfilled' && isObj(cp.value) ? (isObj(cp.value.components) ? cp.value.components : cp.value) : (cp.status === 'rejected' ? null : st.comp);
    setHelper(s.status === 'fulfilled'); // only /api/status decides online
    renderStatus();
    renderAbout();
    if (st.ui.dataSize) { const t = dataSizeText(); st.ui.dataSize.textContent = t; st.ui.dataSizeRow.hidden = !t; }
    // Keep the widget switch honest if the widget state is known.
    const w = pick(st.status, ['widget', 'components.widget', 'widgetRunning']);
    if (w !== undefined && truthy(w) !== st.s.widgetEnabled && st.ui.root) {
      st.s.widgetEnabled = truthy(w);
      try { st.ctx.settings.set('widgetEnabled', st.s.widgetEnabled); } catch { /* ignore */ }
      const sw = st.ui.widgetSwitch;
      if (sw) sw.setAttribute('aria-checked', String(st.s.widgetEnabled));
    }
  }
  async function tick() {
    if (!st || st.destroyed) return;
    if (!helperOK()) {
      // Quietly check whether the helper came back; if so, sync anything saved while offline.
      await probe();
      if (!st || st.destroyed || !helperOK()) return;
      if (st.dirty) push();
      if (st.icons === null) loadIcons();
      loadStatus();
    } else {
      syncOnline();
      if (helperOK()) loadStatus();
    }
  }

  /* ---------- topics and pages ---------- */
  // Every topic shows as a tab at the top. Only the chosen topic's settings show below, split into pages
  // (Previous / Next) when they do not fit, so nothing ever scrolls. Paging maths lives in settings-pages.js.
  const PG = () => window.HGSettingsPages;
  const ICONS = {
    names: '<path d="M4 20l4-1 11-11a2.1 2.1 0 0 0-3-3L5 16l-1 4z"/><path d="M14 7l3 3"/>',
    greeting: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14c1 1.5 2.2 2 3.5 2s2.5-.5 3.5-2"/><path d="M9 9.5h.01M15 9.5h.01"/>',
    text: '<path d="M4 19l5-13 5 13"/><path d="M6 14.5h6"/><path d="M16 11h4M18 11v8"/>',
    colour: '<path d="M12 3a9 9 0 1 0 0 18c1.2 0 1.8-.8 1.8-1.7 0-1.2-1-1.5-1-2.6 0-.9.7-1.7 1.7-1.7H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z"/><path d="M7.5 11h.01M10 7.5h.01M14.5 7.5h.01"/>',
    home: '<path d="M4 11l8-7 8 7"/><path d="M6 10v10h12V10"/><path d="M10 20v-5h4v5"/>',
    nav: '<path d="M4 7h16M4 12h16M4 17h10"/>',
    charts: '<path d="M4 20V5"/><path d="M4 20h16"/><path d="M7 15l4-4 3 3 5-6"/>',
    fans: '<circle cx="12" cy="12" r="1.8"/><path d="M12 10.2C12 6 10 4 8 4.5c-1.8.5-1.5 3 .6 4.3z"/><path d="M13.8 12c4.2 0 6.2 2 5.7 4-.5 1.8-3 1.5-4.3-.6z"/><path d="M12 13.8c0 4.2-2 6.2-4 5.7-1.8-.5-1.5-3 .6-4.3z"/>',
    fun: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M18 16l.7 1.8 1.8.7-1.8.7L18 21l-.7-1.8-1.8-.7 1.8-.7z"/>',
    alerts: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
    data: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
    desktop: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/>',
    life: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
    ai: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
    weekly: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
    voice: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
    startup: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 9h17"/>',
    phone: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
    warranty: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/>',
    backup: '<path d="M12 4v11"/><path d="M8 11l4 4 4-4"/><path d="M5 19h14"/>',
    repair: '<path d="M14.5 6.5a4 4 0 0 0-5 5L4 17l3 3 5.5-5.5a4 4 0 0 0 5-5l-2.5 2.5-2.5-.5-.5-2.5z"/>',
    about: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'
  };
  function iconSvg(id) {
    const wrap = h('span', { class: 'hg-settings-tabicon', 'aria-hidden': 'true' });
    wrap.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[id] || ICONS.about) + '</svg>';
    return wrap;
  }
  // [id, tab label, blocks]. A block is a card (or the live preview); missing blocks are skipped, so a topic
  // that has nothing to show is left out and nothing is invented.
  function topicDefs(own, cz) {
    return [
      ['names', 'Names and icons', [own.names]],
      ['greeting', 'Greeting', [cz.greeting, own.welcome]],
      ['text', 'Text and spacing', [cz.text]],
      ['colour', 'Colour', [cz.preview, cz.colour, own.look]],
      ['home', 'Home page', [cz.home, own.dashboard]],
      ['nav', 'Sidebar menu', [cz.nav, own.layouts]],
      ['charts', 'Charts and units', [cz.charts]],
      ['fans', 'Fan names', [cz.fans, own.detailed]],
      ['fun', 'Fun extras', [cz.fun]],
      ['alerts', 'Alerts', [cz.alerts, own.alerts]],
      ['data', 'Stats and data', [own.stats, own.share]],
      ['desktop', 'Desktop', [own.widget, own.wallpaper]],
      ['life', 'Life tracking', [cz.lifetrack]],
      ['ai', 'Local AI', [cz.aichat]],
      ['weekly', 'Week note', [cz.weekly]],
      ['voice', 'Voice and orb', [cz.voice]],
      ['startup', 'App and startup', [cz.appid, own.appearance]],
      ['phone', 'Phone', [own.phone]],
      ['warranty', 'Warranty', [cz.warranty]],
      ['backup', 'Backup', [cz.backup]],
      ['repair', 'Repair', [own.repair]],
      ['about', 'About', [own.about]]
    ].map(([id, label, blocks]) => ({ id, label, blocks: blocks.filter(b => b && !b.hidden).map(splitBlock) }))
      .filter(t => t.blocks.length);
  }
  // The 22 topics above are the source of truth (every setting must sit in one of them). The left list shows them grouped into 6 sections;
  // a section's pages are its topics' blocks in order. Topics missing from SECTIONS would still show, in "About", so nothing is ever lost.
  const SECTIONS = [
    ['look', 'Look and feel', 'colour', ['names', 'greeting', 'text', 'colour', 'home', 'nav', 'charts', 'fun', 'desktop', 'voice', 'startup']],
    ['notify', 'Notifications', 'alerts', ['alerts']],
    ['sensors', 'Sensors and fans', 'fans', ['fans', 'data']],
    ['life', 'Life and AI', 'life', ['life', 'ai', 'weekly', 'phone']],
    ['care', 'Backup and repair', 'backup', ['warranty', 'backup', 'repair']],
    ['about', 'About', 'about', ['about']]
  ];
  function groupTopics(topics) {
    const used = new Set();
    const out = SECTIONS.map(([id, label, icon, ids]) => {
      const blocks = [];
      for (const tid of ids) { const t = topics.find(x => x.id === tid); if (t) { used.add(tid); blocks.push(...t.blocks); } }
      return { id, label, icon, blocks };
    });
    const last = out[out.length - 1];
    for (const t of topics) if (!used.has(t.id)) last.blocks.push(...t.blocks);
    return out.filter(t => t.blocks.length);
  }
  // Split a card into pieces that can sit on different pages: the title and first row stay together,
  // then one piece per row. Empty or hidden trailing bits stay glued to the piece before them.
  const HEAD_RE = /(^|\s)(hg-cz-cardhead|hg-settings-h2|hg-settings-sub)(\s|$)/;
  // Remember each split: once the pieces move into page frames the original card is emptied, so it must not be split twice.
  const splitCache = new WeakMap();
  function splitBlock(el) {
    if (!splitCache.has(el)) splitCache.set(el, splitOnce(el));
    return splitCache.get(el);
  }
  function splitOnce(el) {
    if (!el.classList.contains('hg-settings-card')) return { el, atom: true, parts: [[el]] };
    const kids = Array.from(el.children);
    let i = 0;
    const head = [];
    while (i < kids.length && HEAD_RE.test(kids[i].className || '')) head.push(kids[i++]);
    const parts = [];
    for (; i < kids.length; i++) {
      const k = kids[i];
      const glue = parts.length && (k.hidden || /(^|\s)hg-settings-out(\s|$)/.test(k.className || ''));
      if (glue) parts[parts.length - 1].push(k); else parts.push([k]);
    }
    if (!parts.length) parts.push([]);
    parts[0] = head.concat(parts[0]);
    const h2 = head.find(n => n.tagName === 'H2') || (head.length && head[0].querySelector && head[0].querySelector('h2'));
    return { el, atom: false, parts, title: h2 ? h2.textContent : '' };
  }

  function stripIds(root) {
    if (root.removeAttribute) root.removeAttribute('id');
    if (root.querySelectorAll) root.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
    return root;
  }
  const cloneForMeasure = n => stripIds(n.cloneNode(true));

  // Build the topic list from the freshly built own cards and the customize cards, then show it.
  function setTopics(keepId) {
    const own = st.own || {}, cz = st.cz || {};
    const pg = st.pg;
    pg.topics = groupTopics(topicDefs(own, cz));
    const want = keepId || pg.activeId || (pg.topics[0] && pg.topics[0].id);
    pg.activeId = pg.topics.some(t => t.id === want) ? want : (pg.topics[0] && pg.topics[0].id);
    buildTabs();
    layout(pg.activeId !== st.pg.shownId, true);
    pg.shownId = pg.activeId;
  }
  function buildTabs() {
    const pg = st.pg, list = st.ui.tabs;
    list.textContent = '';
    pg.topics.forEach(t => {
      const on = t.id === pg.activeId;
      const b = h('button', {
        class: 'hg-settings-tab', type: 'button', role: 'tab', id: 'hg-settings-tab-' + t.id,
        'aria-selected': String(on), 'aria-controls': 'hg-settings-panel', tabindex: on ? '0' : '-1', 'data-topic': t.id,
        onclick: () => selectTopic(t.id)
      }, iconSvg(t.icon || t.id), h('span', { class: 'hg-settings-tablabel' }, t.label));
      list.append(b);
    });
  }
  function selectTopic(id, focus) {
    const pg = st.pg;
    if (!pg.topics.some(t => t.id === id)) return;
    const changed = id !== pg.activeId;
    pg.activeId = id;
    if (changed) { pg.page = 0; pg.anchor = null; }
    st.ui.tabs.querySelectorAll('.hg-settings-tab').forEach(b => {
      const on = b.getAttribute('data-topic') === id;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    layout(changed);
    pg.shownId = id;
  }
  const activeTopic = () => st.pg.topics.find(t => t.id === st.pg.activeId);

  // Turn a topic into measurable units. Returns the flat unit list (blocks in order).
  function makeUnits(topic) {
    const units = [];
    topic.blocks.forEach((b, bi) => b.parts.forEach((nodes, pi) => units.push({ block: bi, card: bi, first: pi === 0, nodes, atom: b.atom, h: 0, chrome: 0, cont: 0 })));
    return units;
  }
  // Measure every unit with throw-away copies in a hidden box of the real page width, so live controls,
  // focus and typing are never disturbed.
  function measure(topic, units) {
    const box = st.ui.measure, page = st.ui.page;
    box.textContent = '';
    const z = ZOOMS[st.level || 0] || 1; // the squeeze levels zoom the page and the measuring box alike
    box.style.width = (page.getBoundingClientRect().width / z) + 'px';
    const cs = getComputedStyle(page);
    const gap = (parseFloat(cs.rowGap) || 0) * z;
    const shellFor = b => { const s = document.createElement('section'); s.className = b.el.className; box.append(s); return s; };
    const chromeOf = new Map(), contOf = new Map();
    topic.blocks.forEach((b, bi) => {
      if (b.atom) { chromeOf.set(bi, 0); contOf.set(bi, 0); return; }
      const e = shellFor(b), c = e.offsetHeight;
      e.append(h('h2', { class: 'hg-settings-h2 hg-settings-cont' }, 'x'));
      chromeOf.set(bi, c); contOf.set(bi, Math.max(0, e.offsetHeight - c));
      e.remove();
    });
    units.forEach(u => {
      const b = topic.blocks[u.block];
      if (b.atom) {
        const w = document.createElement('div'); box.append(w);
        w.append(cloneForMeasure(b.el));
        u.h = w.getBoundingClientRect().height; u.chrome = 0; u.cont = 0;
        return;
      }
      const s = shellFor(b);
      u.nodes.forEach(n => s.append(cloneForMeasure(n)));
      u.chrome = chromeOf.get(u.block); u.cont = contOf.get(u.block);
      u.h = Math.max(0, s.getBoundingClientRect().height - u.chrome);
    });
    box.textContent = '';
    return gap;
  }
  // Re-measure and re-split the active topic. Keeps the reader on the same piece when the sizes change.
  // Squeeze levels (class on the root, page zoom): normal, tight spacing, then smaller and smaller pages.
  const SQUEEZE = ['', '', 'hg-settings-z90', 'hg-settings-z80', 'hg-settings-z70'];
  const ZOOMS = [1, 1, 0.9, 0.8, 0.7];
  function layout(reset, force) {
    if (!st || st.destroyed || !st.pg.topics.length || !visible()) return;
    const pg = st.pg, topic = activeTopic();
    if (!topic) return;
    const P = PG();
    const units = makeUnits(topic);
    let level = 0, gap, pages, avail, over = false;
    // Something too tall for the panel gets squeezed step by step: tighter spacing, then a smaller page, until it fits.
    for (; level < SQUEEZE.length; level++) {
      st.ui.root.classList.toggle('hg-settings-tight', level >= 1);
      SQUEEZE.forEach((c, i) => { if (c) st.ui.root.classList.toggle(c, i === level); });
      st.level = level;
      avail = panelRoom();
      gap = measure(topic, units);
      pages = P.paginate(units, avail, gap);
      over = P.overflows(units, pages, avail, gap);
      if (!over) break;
    }
    if (level >= SQUEEZE.length) level = SQUEEZE.length - 1;
    st.spill = over; // a piece still taller than the panel is clipped, never scrolled (the tests keep real pieces small enough)
    const sig = JSON.stringify(pages) + '|' + topic.id + '|' + level;
    let page = pg.page;
    if (reset) page = 0;
    else if (pg.anchor != null) page = P.pageOfUnit(pages, pg.anchor);
    page = P.clampPage(page, pages.length);
    const same = !force && sig === pg.sig && st.ui.page.firstChild;
    pg.units = units; pg.pages = pages; pg.page = page; pg.sig = sig;
    if (!same) showPage(); else syncPager();
  }
  // Height the settings panel has for one page, worked out from the window so it holds in every mode.
  function panelRoom() {
    const u = st.ui;
    return Math.floor(st.rootH - (u.root.offsetHeight - u.panel.offsetHeight)) - 4;
  }
  function showPage() {
    const pg = st.pg, topic = activeTopic(), page = st.ui.page;
    const ae = document.activeElement;
    page.textContent = '';
    const idxs = pg.pages[pg.page] || [];
    pg.anchor = idxs.length ? idxs[0] : null;
    let run = null;
    for (const i of idxs) {
      const u = pg.units[i], b = topic.blocks[u.block];
      if (b.atom) { page.append(b.el); run = null; continue; }
      if (!run || run.block !== u.block) {
        const shell = document.createElement('section');
        shell.className = b.el.className;
        const dz = b.el.getAttribute('data-cz'); if (dz) shell.setAttribute('data-cz', dz);
        if (!u.first && b.title) shell.append(h('h2', { class: 'hg-settings-h2 hg-settings-cont' }, b.title + ' (continued)'));
        page.append(shell);
        run = { block: u.block, shell };
      }
      run.shell.append(...u.nodes);
    }
    const panel = st.ui.panel;
    panel.setAttribute('aria-labelledby', 'hg-settings-tab-' + topic.id);
    if (ae && ae !== document.body && page.contains(ae)) { try { ae.focus({ preventScroll: true }); } catch { /* ignore */ } }
    if (st.ui.pageObs) st.ui.pageObs.takeRecords();
    syncOnline();
    syncPager();
  }
  function syncPager() {
    const pg = st.pg, P = PG(), n = pg.pages.length || 1, p = pg.page;
    const u = st.ui;
    u.pager.classList.toggle('hg-settings-single', n < 2);
    u.prev.disabled = !P.canPrev(p);
    u.next.disabled = !P.canNext(p, n);
    u.pageLabel.textContent = P.label(p, n);
    u.dots.textContent = '';
    for (let i = 0; i < n && n > 1 && n <= 8; i++) { // past 8 pages the dots would crowd; the label says where you are
      u.dots.append(h('button', {
        class: 'hg-settings-dot-btn', type: 'button', tabindex: '-1', 'aria-label': 'Go to page ' + (i + 1) + ' of ' + n,
        'aria-current': i === p ? 'page' : null, onclick: () => goPage(i)
      }));
    }
  }
  function goPage(p) {
    const pg = st.pg, P = PG();
    const np = P.clampPage(p, pg.pages.length);
    if (np === pg.page && st.ui.page.firstChild) return;
    pg.page = np; showPage();
    focusFirst(); // the old page's controls are gone (and Previous/Next may have just switched off): keep keyboard focus useful
  }
  // Controls a person can really reach: not disabled, not hidden, not taken out of the tab order, actually laid out.
  const FOCUSABLE = 'button,input:not([type="hidden"]),select,textarea,a[href],[tabindex]:not([tabindex="-1"])';
  function firstControl(scope) {
    return Array.from(scope.querySelectorAll(FOCUSABLE)).find(e =>
      !e.disabled && e.tabIndex >= 0 && !e.closest('[hidden],[inert]') && e.getClientRects().length > 0 &&
      getComputedStyle(e).visibility !== 'hidden') || null;
  }
  function focusFirst() {
    const c = firstControl(st.ui.page);
    if (c) { try { c.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }
  const flip = dir => goPage(PG().step(st.pg.page, st.pg.pages.length, dir));
  function moveTopic(dir, focus) {
    const pg = st.pg, P = PG();
    const i = pg.topics.findIndex(t => t.id === pg.activeId);
    const j = P.stepTopic(i, pg.topics.length, dir);
    if (pg.topics[j]) selectTopic(pg.topics[j].id, focus);
  }
  let relayoutTimer = 0;
  function scheduleLayout() {
    if (!st || st.destroyed) return;
    clearTimeout(relayoutTimer);
    const mine = st;
    relayoutTimer = setTimeout(() => { if (st === mine && !st.destroyed) { fit(); layout(false); } }, 120);
  }
  // Give the settings box the exact height left under it, and freeze the page behind it.
  // The shell keeps this view mounted while you visit other pages, so only freeze the page while it is showing.
  const visible = () => !!(st && st.ui.root && st.ui.root.getClientRects().length);
  // Height the page keeps under the view in normal flow: later siblings plus bottom padding, borders and margins up to the body.
  function roomBelow(root) {
    let sum = 0;
    const px = v => parseFloat(v) || 0;
    for (let e = root; e && e !== document.body && e.parentElement; e = e.parentElement) {
      const p = e.parentElement, pcs = getComputedStyle(p);
      sum += px(getComputedStyle(e).marginBottom);
      if (pcs.display === 'block' || pcs.display === 'flow-root') {
        for (let n = e.nextElementSibling; n; n = n.nextElementSibling) {
          const cs = getComputedStyle(n);
          if (cs.display === 'none' || cs.position === 'fixed' || cs.position === 'absolute') continue;
          sum += n.offsetHeight + px(cs.marginTop) + px(cs.marginBottom);
        }
      }
      sum += px(pcs.paddingBottom) + px(pcs.borderBottomWidth);
    }
    return Math.ceil(sum);
  }
  function fit() {
    const root = st.ui.root;
    // freeze first: the lock class also trims the shell's bottom padding, which roomBelow() must not count
    document.documentElement.classList.toggle('hg-settings-lock', visible());
    if (!visible()) { applyFrame(); return; }
    if (window.scrollY) window.scrollTo(0, 0);
    const top = root.getBoundingClientRect().top;
    let zoom = 1; // the "text size" setting zooms the page body
    try { zoom = parseFloat(getComputedStyle(document.body).zoom) || 1; } catch { /* ignore */ }
    // whatever the page keeps under the view (its footer, bottom padding) also has to stay on screen
    const below = roomBelow(root);
    st.rootH = Math.max(340, Math.floor((window.innerHeight - top - 16) / zoom) - below);
    applyFrame();
  }
  function applyFrame() {
    const root = st.ui.root, ok = visible(); // always frozen and fitted while showing: no scrolling anywhere
    root.style.height = ok ? st.rootH + 'px' : '';
    document.documentElement.classList.toggle('hg-settings-lock', ok);
  }
  function onKey(e) {
    if (!st || st.destroyed || e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
    if (!visible()) return; // the view stays mounted while you visit other pages: keys there are not ours
    const t = e.target;
    if (t !== document.body && !(t && st.ui.root.contains(t))) return;
    const field = t && t.closest ? !!t.closest('input[type="text"],input[type="search"],input[type="number"],input[type="url"],input:not([type]),textarea,select,[contenteditable=""],[contenteditable="true"],[role="radio"],[role="slider"]') : false;
    const inTabs = t && t.closest ? !!t.closest('[role="tablist"]') : false;
    const dirty = field && !!t && /^(input|textarea)$/i.test(t.tagName) && t.type !== 'checkbox' && t.type !== 'radio' && t.type !== 'range' && typeof t.value === 'string' && t.value !== t.defaultValue;
    const act = PG().keyAction(e.key, { field, inTabs, dirty });
    if (!act) return;
    e.preventDefault();
    if (act === 'prev') flip(-1);
    else if (act === 'next') flip(1);
    else if (act === 'topicPrev' || act === 'topicNext') moveTopic(act === 'topicNext' ? 1 : -1, inTabs);
    else if (act === 'first' || act === 'last') { const ts = st.pg.topics; if (ts.length) selectTopic((act === 'first' ? ts[0] : ts[ts.length - 1]).id, true); }
    else if (act === 'blur') { if (t.blur) t.blur(); }
    else if (act === 'close') {
      const open = st.ui.page.querySelector('.hg-settings-confirm:not([hidden])'); // an open question is answered first
      if (open) { const no = open.querySelector('button:last-child'); if (no) no.click(); }
      else closeView();
    }
  }
  // Leave Settings for the page you came from (Home when you opened it directly), and give that page its scrolling back.
  function closeView() {
    document.documentElement.classList.remove('hg-settings-lock');
    const to = cameFrom && cameFrom !== '#settings' ? cameFrom : '#home';
    if (st.ctx && typeof st.ctx.navigate === 'function') st.ctx.navigate(to.slice(1)); else location.hash = to;
  }
  let cameFrom = '';
  window.addEventListener('hashchange', ev => {
    const hash = u => { try { return new URL(u).hash; } catch { return ''; } };
    const was = hash(ev.oldURL), now = hash(ev.newURL);
    if (was && was !== '#settings' && now === '#settings') cameFrom = was;
  });

  /* ---------- render / destroy ---------- */
  // Build every card fresh (as before), then hand them to the topic pager.
  function rebuild() {
    if (!st || st.destroyed) return;
    st.helperBtns = [];
    const own = secPersonalize();
    own.alerts = secAlerts(); own.stats = secStats(); own.widget = secWidget(); own.dashboard = secDashboard();
    own.detailed = secDetailedSensors(); own.wallpaper = secWallpaper(); own.phone = secPhone(); own.repair = secRepair(); own.about = secAbout();
    own.layouts = extra.layouts; own.appearance = extra.appearance; own.share = extra.share; // handed over by adoptCard
    st.own = own;
    st.cz = {};
    if (window.HGCustomize && typeof window.HGCustomize.render === 'function') {
      try { window.HGCustomize.render(st.ui.src, st.ctx); adoptCustom(); } catch (e) { if (window.console) console.error('[customize]', e); }
    }
    setTopics();
  }
  // Pick the cards out of what customize.js drew. It redraws itself (resets, edits), so this runs again then.
  function adoptCustom() {
    const wrap = st.ui.src.querySelector('.hg-cz');
    if (!wrap || wrap === st.czWrap) return false;
    st.czWrap = wrap;
    const cz = {};
    Array.from(wrap.children).forEach(k => {
      const g = k.getAttribute && k.getAttribute('data-cz');
      if (g) cz[g] = k;
      else if (k.classList.contains('hg-cz-preview')) cz.preview = k;
    });
    st.cz = cz;
    if (st.ui.srcObs) st.ui.srcObs.takeRecords();
    return true;
  }

  function render(container, ctx) {
    destroy();
    const local = readLocal(ctx || {});
    st = {
      ctx: ctx || {}, container, s: local.s, stamp: local.stamp, helper: null, dirty: false,
      icons: undefined, status: undefined, sensors: undefined, nameDraft: null, aiNameDraft: null,
      helperBtns: [], ui: {}, destroyed: false, own: {}, cz: {}, czWrap: null,
      pg: { topics: [], activeId: null, page: 0, pages: [], units: [], anchor: null, sig: '' }
    };
    applyLook();
    const saveNote = h('span', { class: 'hg-settings-savenote', hidden: true, role: 'status', 'aria-live': 'polite' });
    const banner = h('div', { class: 'hg-settings-banner', hidden: true, role: 'note' },
      "The app's background part is not running, so buttons that change Windows are off for now. ",
      'Changes are still saved on this PC.');
    const tabs = h('div', { class: 'hg-settings-tabs', role: 'tablist', 'aria-label': 'Settings topics' });
    const page = h('div', { class: 'hg-settings-body hg-settings-page' });
    const panel = h('div', { class: 'hg-settings-panel', id: 'hg-settings-panel', role: 'tabpanel' }, page);
    const prev = h('button', { class: 'hg-settings-btn hg-settings-pgbtn', type: 'button', onclick: () => flip(-1) }, 'Previous');
    const next = h('button', { class: 'hg-settings-btn hg-settings-pgbtn', type: 'button', onclick: () => flip(1) }, 'Next');
    const dots = h('div', { class: 'hg-settings-dots' });
    const pageLabel = h('span', { class: 'hg-settings-pagelabel', 'aria-live': 'polite', 'aria-atomic': 'true' });
    const pager = h('nav', { class: 'hg-settings-pager', 'aria-label': 'Settings pages' }, prev, h('div', { class: 'hg-settings-pgmid' }, dots, pageLabel, saveNote), next);
    const measureBox = h('div', { class: 'hg-settings-measure', 'aria-hidden': 'true' });
    const src = h('div', { class: 'hg-settings-src', hidden: true });
    const root = h('div', { class: 'hg-settings' },
      h('h1', { class: 'hg-settings-sr' }, 'Settings'),
      banner, tabs, panel, pager, measureBox, src);
    st.ui = { root, page, panel, tabs, pager, prev, next, dots, pageLabel, measure: measureBox, src, saveNote, banner };
    container.textContent = '';
    container.append(root);
    fit();
    // customize.js redraws itself on resets and edits: pick up the new cards and show them again
    if (typeof MutationObserver === 'function') {
      st.ui.srcObs = new MutationObserver(() => { if (st && !st.destroyed && adoptCustom()) setTopics(); });
      st.ui.srcObs.observe(src, { childList: true });
      // content that grows or shrinks on its own (status, icons, messages): re-split if the pages change
      st.ui.pageObs = new MutationObserver(scheduleLayout);
      st.ui.pageObs.observe(page, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
    }
    if (typeof ResizeObserver === 'function') {
      st.ui.resObs = new ResizeObserver(scheduleLayout);
      st.ui.resObs.observe(panel);
    }
    st.onResize = () => scheduleLayout();
    window.addEventListener('resize', st.onResize);
    window.addEventListener('hashchange', st.onResize);
    st.onKey = onKey;
    document.addEventListener('keydown', st.onKey);
    rebuild();
    loadSettings();
    loadIcons();
    loadStatus();
    st.timer = setInterval(tick, 15000);
    if (typeof st.ctx.onStatus === 'function') {
      try {
        const mine = st, wasOk = { v: helperOK() };
        const off2 = st.ctx.onStatus(() => {
          if (st !== mine || st.destroyed) return;
          const now = helperOK();
          syncOnline();
          if (now && !wasOk.v) { if (st.dirty) push(); if (st.icons === null) loadIcons(); loadStatus(); }
          wasOk.v = now;
        });
        if (typeof off2 === 'function') st.off2 = off2;
      } catch { /* ignore */ }
    }
    if (shellLive()) {
      try {
        const off = st.ctx.settings.onChange((a, b) => {
          const key = isObj(a) ? a.key : a, value = isObj(a) ? a.value : b;
          external(key, value);
        });
        if (typeof off === 'function') st.off = off;
      } catch { /* ignore */ }
    } else {
      // Fallback without onChange: follow the theme attribute the shell's toggle sets.
      st.obs = new MutationObserver(() => {
        external('theme', document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
      });
      st.obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }
  }

  // A setting changed somewhere else (for example the shell's theme button). Mirror it here.
  function external(key, value) {
    if (!st || st.destroyed || !KEYS.includes(key)) return;
    const v = clean(key, value);
    if (v === st.s[key]) return;
    st.s[key] = v;
    st.stamp = Date.now();
    applyLook();
    // theme and accent are shown by "Make it yours", which updates itself; a full rebuild would steal focus
    if (!(window.HGCustomize && (key === 'theme' || key === 'accent'))) rebuild();
    st.dirty = true; clearTimeout(st.pushTimer); st.pushTimer = setTimeout(push, 250);
  }

  function destroy() {
    if (!st) return;
    st.destroyed = true;
    if (st.ui && st.ui.detailedStop) st.ui.detailedStop();
    clearInterval(st.timer);
    clearTimeout(st.noteTimer);
    clearTimeout(relayoutTimer);
    if (st.obs) st.obs.disconnect();
    for (const k of ['srcObs', 'pageObs', 'resObs']) { const o = st.ui && st.ui[k]; if (o) o.disconnect(); }
    if (st.onResize) { window.removeEventListener('resize', st.onResize); window.removeEventListener('hashchange', st.onResize); }
    if (st.onKey) document.removeEventListener('keydown', st.onKey);
    document.documentElement.classList.remove('hg-settings-lock');
    if (st.off) { try { st.off(); } catch { /* ignore */ } }
    clearTimeout(st.pushTimer);
    if (st.off2) { try { st.off2(); } catch { /* ignore */ } }
    if (st.dirty && helperOK()) { const body = payload(); call('post', '/api/settings', body).catch(() => {}); }
    if (st.ui.root && st.ui.root.parentNode) st.ui.root.remove();
    st = null;
  }

  window.HGViews = window.HGViews || {};
  window.HGViews.settings = {
    title: 'Settings',
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
    render,
    destroy,
    _detailedState: detailedState,
    // The shell hands over its own "Layouts" card so it shows inside the Sidebar menu topic.
    adoptCard(el, slot) {
      slot = slot || 'layouts';
      if (!el || extra[slot] === el && st && st.own && st.own[slot] === el) return;
      extra[slot] = el;
      try { el.style.marginTop = ''; } catch { /* ignore */ }
      if (st && !st.destroyed) { st.own[slot] = el; setTopics(); }
    }
  };
})();
