/* PC Manager: first-launch tour and keyboard shortcuts.
   Fully offline. No AI, no network (the only call is ctx.api.post to the local helper for Game Mode).
   Contract:
     window.HGTour = { start(ctx), maybeStart(ctx) }
     window.HGShortcuts = { install(ctx, navigate(viewId)) }
   Tour targets: [data-tour="dashboard|orb|logtoday|aitabs|stats|settings"].
   Nav views for 1..9: ctx.navViews or ctx.views (array of ids or {id}), else DOM
   elements with [data-view] inside the nav, in document order. */
(() => {
  'use strict';

  const ALL_STEPS = [
    { target: 'dashboard', title: 'Your live dashboard',
      body: 'This is home. It shows how your PC is doing right now. Want it your way? Press Edit layout to move, add or hide tiles.' },
    { target: 'orb', title: 'Talk to {{AI_NAME_JS}}',
      body: 'Hold the orb and talk, or tap once to start and tap again to send. It wakes up when you tap it.' },
    { target: 'logtoday', title: 'Log today',
      body: 'Write down how your day went in a few seconds. Your log builds up over time.' },
    { target: 'aitabs', title: 'The {{AI_NAME_JS}} tabs',
      body: 'Talk, Life, Brain, Ready and Tools all live under {{AI_NAME_JS}} in the side menu.' },
    { target: 'stats', title: 'Stats and records',
      body: 'See how things changed over time, plus your best and worst records. Handy for spotting patterns.' },
    { target: 'settings', title: 'Make it yours',
      body: 'In Settings you can rename the app, pick which page it opens on, change its icon and switch the theme.' }
  ];
  /* only the steps whose target is on screen are shown (computed each time the tour starts) */
  let STEPS = ALL_STEPS.slice();

  const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  /* ---------- helpers ---------- */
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
    for (const c of kids.flat(2)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
    return el;
  }
  function getSetting(ctx, k) {
    try { return ctx && ctx.settings && typeof ctx.settings.get === 'function' ? ctx.settings.get(k) : undefined; } catch { return undefined; }
  }
  function setSetting(ctx, k, v) {
    try { if (ctx && ctx.settings && typeof ctx.settings.set === 'function') ctx.settings.set(k, v); } catch { /* ignore */ }
  }
  function visible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }
  function findTarget(name) {
    const all = document.querySelectorAll('[data-tour="' + name + '"]');
    for (const el of all) if (visible(el)) return el;
    return null;
  }
  const reduceMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

  /* ---------- tour ---------- */
  let tour = null; // { ctx, i, root, spot, card, prevFocus, onKey, onResize }

  function finish(ctx) {
    if (!tour) return;
    setSetting(ctx || tour.ctx, 'tour.done', true);
    window.removeEventListener('resize', tour.onResize);
    window.removeEventListener('scroll', tour.onResize, true);
    document.removeEventListener('keydown', tour.onKey, true);
    tour.root.remove();
    const pf = tour.prevFocus;
    tour = null;
    try { if (pf && pf.isConnected && typeof pf.focus === 'function') pf.focus(); } catch { /* ignore */ }
  }

  function place() {
    if (!tour) return;
    const { spot, card } = tour;
    const step = STEPS[tour.i];
    const el = findTarget(step.target);
    const vw = window.innerWidth, vh = window.innerHeight, pad = 8, gap = 14, m = 16;
    card.style.maxWidth = Math.min(360, vw - m * 2) + 'px';
    card.style.position = 'fixed';
    const cw = card.offsetWidth, ch = card.offsetHeight;
    // Always keep the card fully on screen: 16px from every edge (or pinned at 16 if it is too big).
    const clampX = v => Math.max(m, Math.min(v, vw - cw - m));
    const clampY = v => Math.max(m, Math.min(v, vh - ch - m));
    const put = (x, y) => { card.style.left = clampX(x) + 'px'; card.style.top = clampY(y) + 'px'; };

    const r = el ? el.getBoundingClientRect() : null;
    const usable = r && r.width >= 1 && r.height >= 1 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;
    if (!usable) {
      spot.hidden = true;
      tour.root.classList.add('hg-tour-nospot');
      put((vw - cw) / 2, (vh - ch) / 2);
      return;
    }
    tour.root.classList.remove('hg-tour-nospot');
    spot.hidden = false;
    const sx = Math.max(4, r.left - pad), sy = Math.max(4, r.top - pad);
    const sw = Math.max(1, Math.min(vw - 4, r.right + pad) - sx), sh = Math.max(1, Math.min(vh - 4, r.bottom + pad) - sy);
    Object.assign(spot.style, { left: sx + 'px', top: sy + 'px', width: sw + 'px', height: sh + 'px' });

    // Prefer below, then above, then right, then left, else centered.
    let x, y;
    if (sy + sh + gap + ch <= vh - m) { y = sy + sh + gap; x = clampX(sx + sw / 2 - cw / 2); }
    else if (sy - gap - ch >= m) { y = sy - gap - ch; x = clampX(sx + sw / 2 - cw / 2); }
    else if (sx + sw + gap + cw <= vw - m) { x = sx + sw + gap; y = clampY(sy + sh / 2 - ch / 2); }
    else if (sx - gap - cw >= m) { x = sx - gap - cw; y = clampY(sy + sh / 2 - ch / 2); }
    else { x = clampX((vw - cw) / 2); y = clampY(vh - ch - m); }
    put(x, y);
  }

  function show(i) {
    if (!tour) return;
    tour.i = Math.max(0, Math.min(STEPS.length - 1, i));
    const step = STEPS[tour.i];
    const last = tour.i === STEPS.length - 1;
    const { card } = tour;
    card.querySelector('.hg-tour-count').textContent = (tour.i + 1) + ' of ' + STEPS.length;
    card.querySelector('.hg-tour-title').textContent = step.title;
    card.querySelector('.hg-tour-body').textContent = step.body;
    const dots = card.querySelectorAll('.hg-tour-dot');
    dots.forEach((d, k) => d.classList.toggle('hg-tour-dot-on', k === tour.i));
    const back = card.querySelector('.hg-tour-back');
    back.disabled = tour.i === 0;
    const next = card.querySelector('.hg-tour-next');
    next.textContent = last ? 'Done' : 'Next';
    card.querySelector('.hg-tour-skip').hidden = last;

    const el = findTarget(step.target);
    if (el && typeof el.scrollIntoView === 'function') {
      // Instant scroll so the measurement after one frame is final.
      try { el.scrollIntoView({ block: 'center' }); } catch { try { el.scrollIntoView(); } catch { /* ignore */ } }
    }
    place(); // provisional position (centered if not measurable yet)
    const idx = tour.i;
    requestAnimationFrame(() => { if (tour && tour.i === idx) place(); });
    setTimeout(() => { if (tour && tour.i === idx) place(); }, 300); // late layout safety net
    next.focus({ preventScroll: true });
  }

  function start(ctx) {
    { const on = ALL_STEPS.filter(st => findTarget(st.target)); STEPS = on.length >= 3 ? on : ALL_STEPS.slice(); }
    if (tour) { show(0); return; }
    const count = h('div', { class: 'hg-tour-count', 'aria-hidden': 'true' });
    const title = h('h2', { class: 'hg-tour-title', id: 'hg-tour-title' });
    const body = h('p', { class: 'hg-tour-body', id: 'hg-tour-body' });
    const dots = h('div', { class: 'hg-tour-dots', 'aria-hidden': 'true' }, STEPS.map(() => h('span', { class: 'hg-tour-dot' })));
    const skip = h('button', { type: 'button', class: 'hg-tour-btn hg-tour-skip', text: 'Skip tour', onclick: () => finish(ctx) });
    const back = h('button', { type: 'button', class: 'hg-tour-btn hg-tour-back', text: 'Back', onclick: () => show(tour.i - 1) });
    const next = h('button', { type: 'button', class: 'hg-tour-btn hg-tour-primary hg-tour-next', text: 'Next',
      onclick: () => { if (tour.i >= STEPS.length - 1) finish(ctx); else show(tour.i + 1); } });
    const close = h('button', { type: 'button', class: 'hg-tour-close', 'aria-label': 'Close tour', title: 'Close (Esc)', text: '×', onclick: () => finish(ctx) });
    const card = h('div', { class: 'hg-tour-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'hg-tour-title', 'aria-describedby': 'hg-tour-body', tabindex: '-1' },
      h('div', { class: 'hg-tour-top' }, count, close),
      title, body,
      h('div', { class: 'hg-tour-foot' }, dots, h('div', { class: 'hg-tour-actions' }, skip, back, next)),
      h('div', { class: 'hg-tour-hint', text: 'Arrow keys move, Esc closes' }));
    const spot = h('div', { class: 'hg-tour-spot', 'aria-hidden': 'true' });
    const shade = h('div', { class: 'hg-tour-shade', 'aria-hidden': 'true' });
    const root = h('div', { class: 'hg-tour' }, shade, spot, card);
    if (reduceMotion()) root.classList.add('hg-tour-still');

    const onKey = e => {
      if (!tour) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(ctx); return; }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault(); e.stopPropagation();
        if (tour.i < STEPS.length - 1) show(tour.i + 1); return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault(); e.stopPropagation();
        if (tour.i > 0) show(tour.i - 1); return;
      }
      if (e.key === 'Tab') {
        const f = [...card.querySelectorAll(FOCUSABLE)].filter(x => !x.hidden && x.offsetParent !== null);
        if (!f.length) { e.preventDefault(); card.focus(); return; }
        const first = f[0], lastEl = f[f.length - 1];
        const inside = card.contains(document.activeElement);
        if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); lastEl.focus(); }
        else if (!e.shiftKey && (document.activeElement === lastEl || !inside)) { e.preventDefault(); first.focus(); }
        e.stopPropagation();
        return;
      }
      // Swallow other keys so app shortcuts do not fire under the tour.
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 && e.key !== ' ') e.stopPropagation();
    };
    const onResize = () => place();
    // Keep focus inside the card if something outside grabs it.
    root.addEventListener('mousedown', e => { if (!card.contains(e.target)) e.preventDefault(); });

    tour = { ctx, i: 0, root, spot, card, prevFocus: document.activeElement, onKey, onResize };
    document.body.append(root);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);
    show(0);
  }

  function maybeStart(ctx) {
    const done = getSetting(ctx, 'tour.done');
    if (done === true || done === 'true') return false;
    start(ctx);
    return true;
  }

  window.HGTour = { start, maybeStart, get active() { return !!tour; }, close: () => finish() };

  /* ---------- shortcuts ---------- */
  const SHORTCUTS = [
    ['1 to 9', 'Jump to a page in the side menu'],
    ['G', 'Open Game Mode'],
    ['/', 'Jump to the search box'],
    ['T', 'Switch between dark and light'],
    ['?', 'Show this list'],
    ['Esc', 'Close this list']
  ];
  let sheet = null;
  let installed = null;

  function isTyping(t) {
    if (!t || t === document.body) return false;
    if (t.isContentEditable) return true;
    const tag = t.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      const ty = (t.type || 'text').toLowerCase();
      return !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image'].includes(ty);
    }
    return !!(t.closest && t.closest('[contenteditable=""], [contenteditable="true"]'));
  }

  function navIds(ctx) {
    const src = ctx && (Array.isArray(ctx.navViews) ? ctx.navViews : Array.isArray(ctx.views) ? ctx.views : null);
    if (src) return src.map(v => (v && typeof v === 'object' ? v.id : v)).filter(Boolean).slice(0, 9);
    const els = document.querySelectorAll('nav [data-view], [data-nav] [data-view], [data-nav-view]');
    const ids = [];
    for (const el of els) {
      const id = el.getAttribute('data-view') || el.getAttribute('data-nav-view');
      if (id && !ids.includes(id)) ids.push(id);
      if (ids.length === 9) break;
    }
    return ids;
  }

  function toast(ctx, msg) { try { if (ctx && typeof ctx.toast === 'function') ctx.toast(msg); } catch { /* ignore */ } }

  function openSheet() {
    if (sheet) return;
    const prev = document.activeElement;
    const close = () => {
      if (!sheet) return;
      document.removeEventListener('keydown', sheet.onKey, true);
      sheet.root.remove(); sheet = null;
      try { if (prev && prev.isConnected) prev.focus(); } catch { /* ignore */ }
    };
    const closeBtn = h('button', { type: 'button', class: 'hg-tour-btn hg-tour-primary', text: 'Got it', onclick: close });
    const card = h('div', { class: 'hg-tour-card hg-tour-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'hg-tour-sheet-title', tabindex: '-1' },
      h('h2', { class: 'hg-tour-title', id: 'hg-tour-sheet-title', text: 'Keyboard shortcuts' }),
      h('p', { class: 'hg-tour-body', text: 'Press a key anywhere, as long as you are not typing in a box.' }),
      h('dl', { class: 'hg-tour-keys' }, SHORTCUTS.map(([k, d]) => [
        h('dt', null, k.split(' to ').map((p, n) => [n ? ' to ' : null, h('kbd', { class: 'hg-tour-kbd', text: p })])),
        h('dd', { text: d })
      ])),
      h('div', { class: 'hg-tour-actions hg-tour-actions-end' }, closeBtn));
    const root = h('div', { class: 'hg-tour hg-tour-nospot' }, h('div', { class: 'hg-tour-shade', onclick: close }), card);
    const onKey = e => {
      if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === 'Tab') { e.preventDefault(); closeBtn.focus(); }
      e.stopPropagation();
    };
    sheet = { root, onKey };
    document.body.append(root);
    document.addEventListener('keydown', onKey, true);
    card.style.left = Math.max(16, (innerWidth - card.offsetWidth) / 2) + 'px';
    card.style.top = Math.max(16, (innerHeight - card.offsetHeight) / 2) + 'px';
    closeBtn.focus();
  }

  function focusSearch() {
    const s = document.querySelector('[data-search], input[type="search"], [role="search"] input, input[name="search"], input[placeholder*="Search" i]');
    if (s && visible(s)) { s.focus(); if (typeof s.select === 'function') s.select(); return true; }
    return false;
  }

  function install(ctx, navigate) {
    if (installed) document.removeEventListener('keydown', installed);
    const handler = e => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (tour || sheet) return;
      if (isTyping(e.target) || isTyping(document.activeElement)) return;
      const k = e.key;
      if (k >= '1' && k <= '9' && k.length === 1) {
        const ids = navIds(ctx);
        const id = ids[Number(k) - 1];
        if (id && typeof navigate === 'function') { e.preventDefault(); navigate(id); }
        return;
      }
      if (k === 'g' || k === 'G') {
        e.preventDefault();
        const api = ctx && ctx.api;
        if (api && typeof api.post === 'function') {
          Promise.resolve().then(() => api.post('/api/action', { id: 'game-mode' }))
            .then(() => toast(ctx, 'Opening Game Mode'))
            .catch(() => toast(ctx, 'Could not open Game Mode. The app\'s background part may not be running.'));
        } else toast(ctx, 'Game Mode is not available right now.');
        return;
      }
      if (k === '/') { if (focusSearch()) e.preventDefault(); return; }
      if (k === '?') { e.preventDefault(); openSheet(); return; }
      if (k === 't' || k === 'T') {
        if (ctx && typeof ctx.toggleTheme === 'function') { e.preventDefault(); try { ctx.toggleTheme(); } catch { /* ignore */ } }
      }
    };
    installed = handler;
    document.addEventListener('keydown', handler);
    return { uninstall() { document.removeEventListener('keydown', handler); if (installed === handler) installed = null; } };
  }

  window.HGShortcuts = { install, showCheatSheet: openSheet, list: SHORTCUTS.slice() };
})();
