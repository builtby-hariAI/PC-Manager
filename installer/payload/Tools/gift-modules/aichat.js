/* PC Manager: "{{AI_NAME_JS}}" chat (Talk tab). 100% local: talks only to the helper on 127.0.0.1:48777, which talks
   only to Ollama on 127.0.0.1:11434 (aichat-server-snippet.ps1). Nothing leaves the PC.
   Contract: HGViews.aichat = { title, icon, render(container, ctx), destroy() }
   Shared API for the Jarvis orb and the Brain view: window.HGAIChat = { send(text, opts), on(fn), attach(path), history(), newChat(), warm() }
   Note hand-off: sessionStorage 'hg-chat-attach' = vault note path (or HGAIChat.attach(path)) adds that note as context. */
(function () {
  'use strict';
  window.HGViews = window.HGViews || {};

  const SV = p => '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  const ICON = SV('<path d="M12 3a7 7 0 0 1 7 7c0 3.1-2 5.7-4.8 6.6L12 21l-2.2-4.4A7 7 0 0 1 12 3z"/><circle cx="9.5" cy="10" r=".6" fill="currentColor"/><circle cx="14.5" cy="10" r=".6" fill="currentColor"/>');
  const I = {
    send: SV('<path d="M4 12l16-8-6 16-2.5-6.5z"/><path d="M11.5 13.5L20 4"/>'),
    stop: SV('<rect x="6" y="6" width="12" height="12" rx="2"/>'),
    plus: SV('<path d="M12 5v14M5 12h14"/>'),
    note: SV('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>'),
    copy: SV('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>'),
    chat: SV('<path d="M5 5h14v10H9l-4 4z"/>'),
    x: SV('<path d="M6 6l12 12M18 6L6 18"/>')
  };
  const SUGGEST = [
    { label: 'Explain my PC health', text: 'Explain my PC health in simple words. Anything I should fix?' },
    { label: 'Plan my week', text: 'Help me plan my week. Use my notes and what I have logged lately.' },
    { label: 'Help me with code', fill: 'Help me with this code:\n' },
    { label: 'Car idea', text: 'Give me one fun idea for my car I could try this weekend: what it does, what I need, and the risks.' },
    { label: 'Log today', fill: 'Log: ', hint: 'like "slept 7h, chest day, mood 4"' }
  ];
  const MAX_HISTORY_CHARS = 24000, PART = 1000;
  const LOG_RE = /^(log|logged|track)\b|\bslept\b|\bsleep\s*(was|:)?\s*\d|\d+(\.\d+)?\s*(h|hr|hrs|hours?)\s+(of\s+)?sleep|\b(chest|leg|legs|back|arm|arms|push|pull|shoulder|cardio)\s+day\b|\bgym\b|\bwork(ed)?\s?out\b|\bran\s+\d|\d[\d,]*\s*steps\b|\bweigh(ed|t)?\s*\d|\bmood\s*(is|was|:)?\s*\d|\benergy\s*(is|was|:)?\s*\d|\bstudied\s+\d/i;

  /* ---------------- shared conversation (lives across view mounts; the orb uses it too) ---------------- */
  const C = { msgs: [], conv: newId(), job: null, attach: null, interview: false, listeners: [], status: null };
  try { const s = JSON.parse(sessionStorage.getItem('hg-aichat') || 'null'); if (s && Array.isArray(s.msgs)) { C.msgs = s.msgs.filter(m => m && (m.role === 'user' || m.role === 'assistant')).slice(-40); C.conv = s.conv || C.conv; } } catch (e) { /* fresh */ }
  function persist() { try { sessionStorage.setItem('hg-aichat', JSON.stringify({ conv: C.conv, msgs: C.msgs.filter(m => !m.pending).slice(-40).map(m => ({ role: m.role, content: m.content, sources: m.sources, note: m.note, kind: m.kind, result: m.result, logState: m.logState === 'edit' ? 'ask' : m.logState, error: m.error, state: m.state, action: m.action, actionState: m.actionState, actionMsg: m.actionMsg })) })); } catch (e) { /* ignore */ } }
  function emit(ev) { C.listeners.slice().forEach(f => { try { f(ev); } catch (e) { /* ignore */ } }); }
  function newId() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-6); }
  const ctx0 = () => window.HGctx || null;
  function api() { const c = ctx0(); return c && c.api ? c.api : null; }
  function online() { const c = ctx0(); return !!(c && c.online); }
  /* Every call resolves (never throws) to the reply, or { ok:false, kind, message }:
     kind 'unreachable' = the app's background part is not answering (restarting), 'missing' = this feature isn't loaded,
     'offline' = page opened without the app, 'error' = a real answer that said no. */
  const UNREACH = 'The app isn\'t answering. It may be restarting, try again in a few seconds.';
  const MISSING = '{{AI_NAME_JS}} isn\'t switched on in the app yet. Close the app and open it again.';
  const OFFLINE = 'Open PC Manager from the desktop icon to chat.';
  function netErr(e) {
    const m = String((e && e.message) || e || '');
    if (/^offline$/i.test(m)) return { ok: false, kind: 'offline', message: OFFLINE };
    if (/^not found$/i.test(m)) return { ok: false, kind: 'missing', message: MISSING };
    if (!m || /abort|failed to fetch|networkerror|network error|load failed|timeout|timed out|said \d{3}|forbidden|bad request|something went wrong/i.test(m)) return { ok: false, kind: 'unreachable', message: UNREACH };
    return { ok: false, kind: 'error', message: m };
  }
  function typed(r) {
    if (!r || typeof r !== 'object') return { ok: false, kind: 'unreachable', message: UNREACH };
    if (r.ok === false && !r.kind) { const n = netErr(new Error(r.message || '')); r.kind = n.kind; if (n.kind !== 'error') r.message = n.message; }
    return r;
  }
  function post(path, body) { const a = api(); return a ? Promise.resolve().then(() => a.post(path, body)).then(typed, netErr) : Promise.resolve({ ok: false, kind: 'offline', message: OFFLINE }); }
  function get(path) { const a = api(); return a ? Promise.resolve().then(() => a.get(path)).then(typed, netErr) : Promise.resolve({ ok: false, kind: 'offline', message: OFFLINE }); }
  const clean = s => String(s == null ? '' : s).replace(/[\u2013\u2014]/g, ', ').replace(/ ,/g, ',');
  function setting(k, d) { try { const c = ctx0(); const v = c && c.settings && c.settings.get ? c.settings.get(k) : undefined; return v === undefined || v === null ? d : v; } catch (e) { return d; } }

  /* Body cap on the helper is 4 KB: small requests go straight, long histories go in 1000-char parts. */
  async function startJob(payload) {
    const json = JSON.stringify(payload);
    const bytes = (window.TextEncoder ? new TextEncoder().encode(json).length : json.length * 3);
    if (bytes < 3600) return post('/api/ai/chat', payload);
    const b = await post('/api/ai/chat', { op: 'begin' });
    if (!b || !b.ok || !b.id) return b;
    for (let i = 0, n = 0; i < json.length; i += PART, n++) {
      const r = await post('/api/ai/chat', { op: 'part', id: b.id, i: n, data: json.slice(i, i + PART) });
      if (!r || !r.ok) return r;
    }
    return post('/api/ai/chat', { op: 'end', id: b.id });
  }
  function historyFor() {
    const out = []; let total = 0;
    for (let i = C.msgs.length - 1; i >= 0; i--) {
      const m = C.msgs[i]; if (m.pending || m.kind === 'log' || m.kind === 'info' || !m.content) continue;
      const c = String(m.content).slice(0, 8000);
      if (out.length && total + c.length > MAX_HISTORY_CHARS) break;
      total += c.length; out.unshift({ role: m.role, content: c });
      if (out.length >= 20) break;
    }
    while (out.length && out[0].role !== 'user') out.shift();
    return out;
  }
  function looksLikeLog(t) { t = String(t || '').trim(); return t.length > 2 && t.length < 260 && !/\?\s*$/.test(t) && LOG_RE.test(t); }

  /* send(text, { source:'chat'|'orb', mode }) -> Promise<{ text, sources, mode, result, state }> */
  function send(text, opts) {
    opts = opts || {};
    text = String(text || '').trim(); if (!text) return Promise.resolve(null);
    if (C.job) stop();
    const mode = opts.mode || (looksLikeLog(text) ? 'log' : 'chat');
    const user = { role: 'user', content: text };
    if (C.attach && mode === 'chat') user.note = C.attach;
    C.msgs.push(user);
    const bot = { role: 'assistant', content: '', pending: true, kind: mode === 'log' ? 'log' : 'chat', state: 'starting', t0: Date.now() };
    C.msgs.push(bot); emit({ type: 'user', msg: user }); emit({ type: 'start', msg: bot }); persist();
    const payload = { mode, conv: C.conv, source: opts.source === 'orb' ? 'orb' : 'chat', messages: mode === 'log' ? [{ role: 'user', content: text }] : historyFor() };
    if (C.attach && mode === 'chat') payload.attach = C.attach;
    if (C.interview && mode === 'chat') payload.interview = true;
    /* gaming rule: every message he sends is an explicit request (the orb passes it too) */
    payload.userInitiated = opts.userInitiated !== false;
    const job = C.job = { id: null, bot, from: 0, stopped: false };
    return new Promise(resolve => {
      job.resolve = resolve;
      startJob(payload).then(r => {
        if (job.stopped) return finish(job, 'stopped');
        if (!r || !r.ok || !r.id) { bot.error = (r && r.message) || UNREACH; bot.errKind = r && r.kind; return finish(job, 'error'); }
        job.id = r.id; bot.state = r.state || 'starting'; emit({ type: 'state', msg: bot });
        poll(job);
      });
    });
  }
  const CAP_MS = 270000, SLOW_MS = 20000;
  /* poll every 150 ms while text arrives, 400 ms after 2 s quiet, 1 s after 15 s quiet */
  function pollDelay(job) { const q = Date.now() - (job.lastText || job.bot.t0 || Date.now()); return q < 2000 ? 150 : q < 15000 ? 400 : 1000; }
  function poll(job) {
    if (job.stopped || C.job !== job) return;
    const bot = job.bot;
    if (Date.now() - (bot.t0 || Date.now()) > CAP_MS) {
      if (job.id) post('/api/ai/chat', { op: 'stop', id: job.id });
      bot.error = 'That took too long. Try again?'; return finish(job, 'error');
    }
    get('/api/ai/chat/poll?id=' + encodeURIComponent(job.id) + '&from=' + job.from).then(r => {
      if (job.stopped || C.job !== job) return;
      if (!r || r.ok === false) {
        /* a blip (app restarting, busy): keep trying for a few seconds before giving up */
        if (r && r.kind === 'unreachable') {
          job.fails = (job.fails || 0) + 1; if (!job.failAt) job.failAt = Date.now();
          if (job.fails < 8 || Date.now() - job.failAt < 5000) { job.t = setTimeout(() => poll(job), Math.min(1500, 300 * job.fails)); return; }
          bot.error = 'I lost the connection for a moment. Try again.'; return finish(job, 'error');
        }
        bot.error = (r && r.state === 'gone') || (r && /gone/i.test(r.message || '')) ? 'The app restarted and lost that answer. Try again.' : ((r && r.message) || 'I lost the connection for a moment. Try again.');
        return finish(job, 'error');
      }
      job.fails = 0; job.failAt = 0;
      if (r.text) { bot.content += r.text; job.from = r.len; job.lastText = Date.now(); emit({ type: 'delta', msg: bot, text: r.text }); }
      if (!bot.content && !job.slowShown && Date.now() - (bot.t0 || 0) > SLOW_MS) { job.slowShown = true; bot.slow = true; emit({ type: 'state', msg: bot }); }
      if (r.state !== bot.state) { bot.state = r.state; emit({ type: 'state', msg: bot }); }
      if (r.state === 'done' || r.state === 'error' || r.state === 'stopped') {
        bot.sources = r.sources || []; if (r.message) bot.error = r.message; if (r.result) bot.result = r.result; if (r.stats) bot.stats = r.stats; if (r.action) bot.action = r.action; if (r.light) bot.light = true;
        return finish(job, r.state);
      }
      job.t = setTimeout(() => poll(job), pollDelay(job));
    });
  }
  function finish(job, state) {
    const bot = job.bot; bot.pending = false; bot.state = state;
    bot.content = clean(String(bot.content).replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^\s*<think>[\s\S]*$/, '')).trim();
    if (bot.kind === 'log') { bot.content = ''; if (state === 'done' && bot.result && !bot.result.empty) bot.logState = 'ask'; else if (state === 'done') { bot.kind = 'info'; bot.content = 'I couldn\'t find anything to log there. Try something like "slept 7h, chest day, mood 4".'; } else { bot.kind = 'info'; } }
    if (bot.action) runAction(bot);
    if (C.job === job) C.job = null;
    persist(); emit({ type: 'done', msg: bot });
    if (job.resolve) job.resolve({ text: bot.content, sources: bot.sources || [], mode: bot.kind, result: bot.result || null, action: bot.action || null, state, error: bot.error || null });
  }
  /* safe actions from the helper: open app/note already happened there; navigate here; Game Mode / stop AI wait for OK */
  function runAction(bot) {
    const a = bot.action || {};
    if (a.tool === 'navigate' && a.view) { setTimeout(() => { location.hash = '#' + a.view; }, 400); }
    else if (a.confirm) { bot.kind = 'action'; bot.actionState = 'ask'; }
  }
  function confirmAction(m, b) {
    const a = m.action || {}; const c = ctx0();
    if (b) { b.disabled = true; b.textContent = 'Working...'; }
    const go = c && c.action ? Promise.resolve(c.action(a.actionId)).catch(() => null) : post('/api/action', { id: a.actionId });
    go.then(r => { m.actionState = r && r.ok !== false ? 'done' : 'failed'; m.actionMsg = (r && r.message) || (m.actionState === 'done' ? 'Done.' : 'That didn\'t work.'); persist(); if (S) updateMsg(m); });
  }
  function stop() {
    const job = C.job; if (!job) return;
    job.stopped = true; clearTimeout(job.t);
    if (job.id) post('/api/ai/chat', { op: 'stop', id: job.id });
    finish(job, 'stopped');
  }
  function newChat() { stop(); C.msgs = []; C.conv = newId(); C.interview = false; persist(); emit({ type: 'reset' }); }
  function attach(path) { C.attach = path && /\.md$/i.test(path) ? String(path).replace(/\\/g, '/') : null; emit({ type: 'attach', path: C.attach }); }
  function takeHandoff() { try { const p = sessionStorage.getItem('hg-chat-attach'); if (p) { sessionStorage.removeItem('hg-chat-attach'); attach(p); } if (sessionStorage.getItem('hg-chat-interview')) { sessionStorage.removeItem('hg-chat-interview'); C.interview = true; emit({ type: 'interview' }); } } catch (e) { /* ignore */ } }

  /* No automatic wake (Hari, 30 Nov): the model warms only when he asks (Wake button, a message, an orb tap). */
  let warmAt = 0;
  function warm(force) {
    if (!force) return;
    if (!online() || setting('ai.chat.enabled', true) === false) return;
    warmAt = Date.now(); if (window.HGWarm) window.HGWarm.ai(null, !!force); else post('/api/ai/warm', force ? { userInitiated: true } : {});
  }

  /* ---------------- markdown (basics) -> safe HTML ---------------- */
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function inline(s) {
    s = esc(s);
    const codes = [];
    s = s.replace(/`([^`\n]+)`/g, (m, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
    s = s.replace(/\[\[([^\]|#\n]+)(?:[#|][^\]\n]*)?\]\]/g, (m, n) => { n = n.replace(/^\s*note name\s*:\s*/i, '').trim(); return '<span class="hg-aic-wl" data-note="' + n + '">' + n + '</span>'; });
    s = s.replace(/\[([^\]\n]+)\]\((?:[^)\s]+)\)/g, '$1');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>').replace(/(^|\W)_([^_\n]+)_(?=\W|$)/g, '$1<em>$2</em>');
    return s.replace(/\u0000(\d+)\u0000/g, (m, i) => '<code>' + codes[+i] + '</code>');
  }
  function md(src) {
    src = clean(src).replace(/\r/g, '');
    const out = []; const parts = src.split(/^```/m);
    parts.forEach((p, idx) => {
      if (idx % 2 === 1) {
        const nl = p.indexOf('\n'); const lang = (nl >= 0 ? p.slice(0, nl) : p).trim().slice(0, 20); const code = nl >= 0 ? p.slice(nl + 1).replace(/\n$/, '') : '';
        out.push('<div class="hg-aic-code"><div class="hg-aic-codebar"><span>' + esc(lang || 'code') + '</span><button type="button" class="hg-aic-copy" data-copy>' + I.copy + 'Copy</button></div><pre><code>' + esc(code) + '</code></pre></div>');
        return;
      }
      let list = null, para = [];
      const flush = () => { if (para.length) { out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; } };
      const closeList = () => { if (list) { out.push('</' + list + '>'); list = null; } };
      p.split('\n').forEach(line => {
        let m;
        if (!line.trim()) { flush(); closeList(); return; }
        if ((m = /^\s{0,3}(#{1,4})\s+(.*)$/.exec(line))) { flush(); closeList(); out.push('<h4>' + inline(m[2]) + '</h4>'); return; }
        if ((m = /^\s*[-*+]\s+(.*)$/.exec(line))) { flush(); if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; } out.push('<li>' + inline(m[1]) + '</li>'); return; }
        if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) { flush(); if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; } out.push('<li>' + inline(m[1]) + '</li>'); return; }
        if ((m = /^\s*>\s?(.*)$/.exec(line))) { flush(); closeList(); out.push('<blockquote>' + inline(m[1]) + '</blockquote>'); return; }
        closeList(); para.push(line);
      });
      flush(); closeList();
    });
    return out.join('');
  }

  /* ---------------- view ---------------- */
  let S = null;
  function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(cls, html, label) { const b = h('button', cls); b.type = 'button'; b.innerHTML = html; if (label) { b.setAttribute('aria-label', label); b.title = label; } return b; }
  function info(ctx, id, text) {
    try { if (ctx && ctx.info) { const r = ctx.info('aichat.' + id, text); if (r && r.nodeType === 1) return r; } } catch (e) { /* fallback */ }
    const b = h('button', 'hg-aic-i', 'ⓘ'); b.type = 'button'; b.title = text; b.setAttribute('aria-label', text); return b;
  }
  const LOG_LABEL = { mood: v => 'mood ' + v + '/5', energy: v => 'energy ' + v + '/5', sleep_hours: v => 'sleep ' + v + ' h', workout: v => 'workout ' + v, workout_minutes: v => 'workout ' + v + ' min', weight_lb: v => 'weight ' + v + ' lb', steps: v => v + ' steps', work_win: v => 'work win: ' + v, learned: v => 'learned: ' + v, study_minutes: v => 'study ' + v + ' min' };
  const LOG_NAME = { mood: 'Mood (1 to 5)', energy: 'Energy (1 to 5)', sleep_hours: 'Sleep (hours)', workout: 'Workout', workout_minutes: 'Workout minutes', weight_lb: 'Weight (lb)', steps: 'Steps', work_win: 'Work win', learned: 'Learned', study_minutes: 'Study minutes' };
  const NUMERIC = { mood: 1, energy: 1, sleep_hours: 1, workout_minutes: 1, weight_lb: 1, steps: 1, study_minutes: 1 };
  function logSummary(r) { const b = Object.keys(r.set || {}).map(k => (LOG_LABEL[k] ? LOG_LABEL[k](r.set[k]) : k + ' ' + r.set[k])); if (r.habitsDone && r.habitsDone.length) b.push('habits: ' + r.habitsDone.join(', ')); return b.join(', '); }

  function render(container, ctx) {
    destroy();
    takeHandoff();
    const root = h('div', 'hg-aic');
    container.appendChild(root);
    S = { root, ctx: ctx || {}, alive: true, timers: [] };

    /* Jarvis orb (if the orb module is present): big, on top, same conversation */
    if (window.HGJarvis && typeof window.HGJarvis.mount === 'function') {
      const orb = h('div', 'hg-aic-orb');
      root.appendChild(orb);
      try { window.HGJarvis.mount(orb, ctx, { size: 'large', inChat: true }); } catch (e) { orb.remove(); }
    }

    const head = h('div', 'hg-aic-head');
    const title = h('h1', 'hg-aic-title'); title.innerHTML = ICON; title.appendChild(document.createTextNode(' {{AI_NAME_JS}}'));
    const pill = h('span', 'hg-aic-pill', 'Checking...'); pill.setAttribute('role', 'status'); pill.setAttribute('aria-live', 'polite');
    const startB = btn('act hg-aic-start', 'Start', 'Start your local AI'); startB.hidden = true; startB.textContent = 'Start';
    const tools = h('div', 'hg-aic-tools');
    const meB = btn('act hg-aic-me', I.chat + '<span>Get to know me</span>', 'Interview mode: {{AI_NAME_JS}} asks you questions so it gets to know you');
    const newB = btn('act hg-aic-new', I.plus + '<span>New chat</span>', 'Start a new chat');
    tools.append(meB, newB, info(ctx, 'local', '{{AI_NAME_JS}} runs 100% on this PC with the AI program (Ollama, 127.0.0.1). No internet, no accounts, nothing leaves the PC. It reads your vault notes, today\'s log and your PC status to answer, and it remembers useful things from chats in 02 Areas\\Me\\Profile.md, which you can see, edit or forget anytime.'));
    head.append(title, pill, startB, tools);
    root.appendChild(head);

    const list = h('div', 'hg-aic-list'); list.setAttribute('role', 'log'); list.setAttribute('aria-live', 'polite'); list.setAttribute('aria-label', 'Conversation');
    root.appendChild(list);

    const comp = h('div', 'hg-aic-comp');
    const chips = h('div', 'hg-aic-ctxchips');
    const ta = h('textarea', 'hg-aic-input'); ta.rows = 1; ta.placeholder = 'Ask anything, or log your day ("slept 7h, chest day")'; ta.setAttribute('aria-label', 'Message {{AI_NAME_JS}}');
    const sendB = btn('hg-aic-send', I.send, 'Send (Enter)');
    const stopB = btn('hg-aic-stopb', I.stop, 'Stop'); stopB.hidden = true;
    const row = h('div', 'hg-aic-row'); row.append(ta, sendB, stopB);
    const foot = h('p', 'hg-aic-foot', 'Enter sends, Shift+Enter for a new line. Runs on this PC only.');
    comp.append(chips, row, foot);
    root.appendChild(comp);
    Object.assign(S, { list, ta, sendB, stopB, pill, startB, chips, meB });

    const autosize = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 220) + 'px'; };
    ta.addEventListener('input', autosize);
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); doSend(); } });
    sendB.addEventListener('click', doSend);
    stopB.addEventListener('click', () => stop());
    newB.addEventListener('click', () => { newChat(); ta.focus(); });
    meB.addEventListener('click', () => {
      C.interview = !C.interview; drawChips();
      if (C.interview) send('Interview me so you get to know me. One question at a time.', { mode: 'chat' });
    });
    startB.addEventListener('click', () => { startB.disabled = true; post('/api/ai/start', {}).then(r => { startB.disabled = false; setPill('starting'); if (r && r.message && S && S.ctx.toast) S.ctx.toast(r.message); }); warm(true); });
    list.addEventListener('click', onListClick);
    function doSend() { const t = ta.value.trim(); if (!t || C.job) return; ta.value = ''; autosize(); send(t, { source: 'chat' }); }

    S.off = sub(ev => { if (!S || !S.alive) return; if (ev.type === 'delta' || ev.type === 'state') updateMsg(ev.msg); else if (ev.type === 'attach' || ev.type === 'interview') drawChips(); else drawAll(); });
    drawAll(); drawChips();
    if (!online()) setPill('offline'); else statusLoop();
    setTimeout(() => { if (S && S.alive) ta.focus({ preventScroll: true }); }, 60);
  }
  function sub(f) { C.listeners.push(f); return () => { C.listeners = C.listeners.filter(x => x !== f); }; }

  function setPill(st, extra) {
    if (!S) return;
    const map = { ready: ['Ready', 'ok'], starting: ['Starting your AI...', 'warn'], off: ['Off', 'off'], missing: ['The AI program is not installed', 'off'], offline: ['Offline', 'off'], disabled: ['Off in Settings', 'off'], gaming: ['Paused while gaming', 'off'], noaddon: ['Not switched on yet', 'off'], away: ['The app is restarting...', 'warn'] };
    const m = map[st] || map.off;
    S.pill.textContent = m[0] + (extra ? ' ' + extra : ''); S.pill.className = 'hg-aic-pill hg-aic-pill-' + m[1];
    S.startB.hidden = !(st === 'off' || st === 'gaming');
  }
  /* every 4 s while the page shows; backs off (8, 16, 32, 60 s) while the app's background part is unreachable */
  function statusLoop() {
    if (!S || !S.alive) return;
    const mine = S;
    const next = () => { if (S !== mine || !S.alive) return; const d = Math.min(60000, 4000 * Math.pow(2, S.statusFails || 0)); S.statusT = setTimeout(statusLoop, d); };
    if (S.root.offsetParent === null || document.visibilityState !== 'visible') return next();
    checkStatus().then(next, next);
  }
  function checkStatus() {
    return get('/api/ai/status').then(r => {
      if (!S || !S.alive) return;
      if (!r || r.ok === false) {
        if (r && r.kind === 'unreachable') { S.statusFails = Math.min(4, (S.statusFails || 0) + 1); setPill('away'); return; }
        S.statusFails = 0; setPill(r && r.kind === 'missing' ? 'noaddon' : 'off'); return;
      }
      S.statusFails = 0;
      C.status = r;
      if (r.enabled === false) return setPill('disabled');
      if (r.state === 'paused') return setPill('gaming');
      setPill(r.ollama === 'ready' ? 'ready' : r.ollama);
      if (r.ollama === 'ready' && r.note) { S.pill.textContent = r.note; S.pill.className = 'hg-aic-pill hg-aic-pill-warn'; }
      if (r.ollama === 'ready' && r.modelInstalled === false) { S.pill.textContent = 'Model missing'; S.pill.title = 'Pick an installed model in Settings > Life and AI.'; }
    });
  }

  function drawChips() {
    if (!S) return; const c = S.chips; c.textContent = '';
    if (C.attach) {
      const ch = h('span', 'hg-aic-chip hg-aic-chip-note'); ch.innerHTML = I.note; ch.appendChild(document.createTextNode('Asking about ' + C.attach.split('/').pop().replace(/\.md$/i, '')));
      const x = btn('hg-aic-chipx', I.x, 'Stop using this note'); x.addEventListener('click', () => attach(null)); ch.appendChild(x); c.appendChild(ch);
    }
    if (C.interview) {
      const ch = h('span', 'hg-aic-chip hg-aic-chip-me'); ch.innerHTML = I.chat; ch.appendChild(document.createTextNode('Get to know me is on'));
      const x = btn('hg-aic-chipx', I.x, 'Turn interview mode off'); x.addEventListener('click', () => { C.interview = false; drawChips(); }); ch.appendChild(x); c.appendChild(ch);
    }
    S.meB.classList.toggle('on', C.interview); S.meB.setAttribute('aria-pressed', C.interview ? 'true' : 'false');
  }

  function drawAll() {
    if (!S) return; const list = S.list; list.textContent = '';
    if (!C.msgs.length) { list.appendChild(empty()); }
    C.msgs.forEach(m => list.appendChild(msgEl(m)));
    busy(!!C.job);
    list.style.scrollBehavior = 'auto'; list.scrollTop = list.scrollHeight; list.style.scrollBehavior = '';
  }
  function busy(on) { if (!S) return; S.sendB.hidden = on; S.stopB.hidden = !on; }
  function empty() {
    const e = h('div', 'hg-aic-empty');
    e.appendChild(h('p', 'hg-aic-hello', 'Hey ' + (String(setting('ui.greetName', '') || '').trim() || '{{OWNER_NAME_JS}}') + '. What\'s up?'));
    e.appendChild(h('p', 'hg-aic-sub', 'Ask about your PC, code, plans or your car. Or just tell me how your day went and I\'ll log it.'));
    const row = h('div', 'hg-aic-suggest');
    SUGGEST.forEach(s => {
      const b = btn('hg-aic-sg', esc(s.label)); b.textContent = s.label;
      b.addEventListener('click', () => {
        if (s.text) return send(s.text, { source: 'chat' });
        S.ta.value = s.fill; if (s.hint) S.ta.placeholder = s.hint; S.ta.focus(); S.ta.setSelectionRange(S.ta.value.length, S.ta.value.length); S.ta.dispatchEvent(new Event('input'));
      });
      row.appendChild(b);
    });
    e.appendChild(row);
    return e;
  }
  function msgEl(m) {
    const w = h('div', 'hg-aic-msg hg-aic-' + (m.role === 'user' ? 'me' : 'ai'));
    m._el = w; fill(w, m); return w;
  }
  function updateMsg(m) {
    if (!S) return;
    if (!m._el || !m._el.isConnected) return drawAll();
    const atBottom = S.list.scrollHeight - S.list.scrollTop - S.list.clientHeight < 80;
    fill(m._el, m); busy(!!C.job);
    if (atBottom || !m.pending) { S.list.style.scrollBehavior = 'auto'; S.list.scrollTop = S.list.scrollHeight; S.list.style.scrollBehavior = ''; }
  }
  function fill(w, m) {
    w.textContent = '';
    if (m.role === 'user') {
      const b = h('div', 'hg-aic-bubble'); b.textContent = m.content; w.appendChild(b);
      if (m.note) w.appendChild(h('div', 'hg-aic-meta', 'with note: ' + m.note.split('/').pop().replace(/\.md$/i, '')));
      return;
    }
    const b = h('div', 'hg-aic-bubble');
    if (m.kind === 'log' && !m.pending) { w.appendChild(logCard(m)); return; }
    if (m.kind === 'action' && !m.pending) {
      const card = h('div', 'hg-aic-log');
      card.appendChild(h('p', 'hg-aic-logq', m.actionState === 'ask' ? m.content : (m.actionState === 'cancelled' ? 'Okay, left it alone.' : (m.actionMsg || m.content))));
      if (m.actionState === 'ask') {
        const row = h('div', 'hg-aic-logrow');
        const ok = btn('act primary', 'OK'); ok.textContent = 'OK'; const no = btn('act', 'Cancel'); no.textContent = 'Cancel';
        ok.addEventListener('click', () => confirmAction(m, ok)); no.addEventListener('click', () => { m.actionState = 'cancelled'; persist(); updateMsg(m); });
        row.append(ok, no); card.appendChild(row);
      } else if (m.actionState === 'done') card.classList.add('done');
      w.appendChild(card); return;
    }
    if (m.pending && !m.content) {
      const t = h('div', 'hg-aic-typing');
      t.innerHTML = '<i></i><i></i><i></i>';
      const label = m.slow ? 'Still working, big answers can take a minute. Tap Stop to cancel.' : m.kind === 'log' ? 'Reading that...' : (m.state === 'starting' ? 'Starting your AI...' : (Date.now() - (m.t0 || 0) > 2500 ? 'Warming up...' : 'Thinking...'));
      t.appendChild(h('span', null, label)); b.appendChild(t);
    } else {
      b.innerHTML = md(String(m.content).replace(/<think>[\s\S]*?(<\/think>|$)/g, ''));
      if (m.pending) b.classList.add('hg-aic-live');
    }
    if (m.error && !m.pending) b.appendChild(h('p', 'hg-aic-err', m.error));
    if (m.state === 'stopped' && !m.pending) b.appendChild(h('p', 'hg-aic-meta', 'Stopped.'));
    w.appendChild(b);
    if (!m.pending && m.sources && m.sources.length) {
      const sr = h('div', 'hg-aic-sources'); sr.appendChild(h('span', 'hg-aic-srcl', 'From your notes'));
      m.sources.forEach(s => { const c = btn('hg-aic-src', I.note + esc(s.title), 'Open ' + s.path); c.dataset.path = s.path; sr.appendChild(c); });
      w.appendChild(sr);
    }
  }
  function logCard(m) {
    const r = m.result || { set: {} };
    const card = h('div', 'hg-aic-log');
    if (m.logState === 'saved') { card.appendChild(h('p', 'hg-aic-logq', 'Logged: ' + logSummary(r) + '.')); card.classList.add('done'); return card; }
    if (m.logState === 'cancelled') { card.appendChild(h('p', 'hg-aic-meta', 'Not logged.')); return card; }
    if (m.logState === 'setup') { card.appendChild(h('p', 'hg-aic-logq', 'Life tracking is still being set up. Nothing was saved yet.')); return card; }
    if (m.logState === 'edit') {
      card.appendChild(h('p', 'hg-aic-logq', 'Fix anything, then OK:'));
      const form = h('div', 'hg-aic-logform');
      Object.keys(LOG_NAME).forEach(k => {
        if (!(k in r.set) && !['mood', 'sleep_hours', 'workout'].includes(k)) return;
        const lab = h('label', 'hg-aic-lf'); lab.appendChild(h('span', null, LOG_NAME[k]));
        const inp = h('input'); inp.type = NUMERIC[k] ? 'number' : 'text'; inp.step = 'any'; inp.value = r.set[k] != null ? r.set[k] : ''; inp.dataset.k = k; lab.appendChild(inp); form.appendChild(lab);
      });
      card.appendChild(form);
      const row = h('div', 'hg-aic-logrow');
      const ok = btn('act primary', 'OK'); ok.textContent = 'OK';
      const cancel = btn('act', 'Cancel'); cancel.textContent = 'Cancel';
      ok.addEventListener('click', () => {
        const set = {}; form.querySelectorAll('input').forEach(i => { const v = i.value.trim(); if (v === '') return; set[i.dataset.k] = NUMERIC[i.dataset.k] ? +v : v; });
        r.set = set; saveLog(m, ok);
      });
      cancel.addEventListener('click', () => { m.logState = 'cancelled'; persist(); updateMsg(m); });
      row.append(ok, cancel); card.appendChild(row); return card;
    }
    card.appendChild(h('p', 'hg-aic-logq', 'I\'ll log' + (r.date && r.date !== today() ? ' for ' + r.date : '') + ': ' + logSummary(r) + '. OK?'));
    const row = h('div', 'hg-aic-logrow');
    const ok = btn('act primary', 'OK'); ok.textContent = 'OK';
    const ed = btn('act', 'Edit'); ed.textContent = 'Edit';
    const cancel = btn('act', 'Cancel'); cancel.textContent = 'Cancel';
    ok.addEventListener('click', () => saveLog(m, ok));
    ed.addEventListener('click', () => { m.logState = 'edit'; updateMsg(m); });
    cancel.addEventListener('click', () => { m.logState = 'cancelled'; persist(); updateMsg(m); });
    row.append(ok, ed, cancel); card.appendChild(row);
    return card;
  }
  function today() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function saveLog(m, b) {
    const r = m.result;
    if (!r) return Promise.resolve({ ok: false, message: 'Nothing to log.' });
    b.disabled = true; b.textContent = 'Saving...';
    const body = { set: r.set || {} }; if (r.date) body.date = r.date; if (r.habitsDone && r.habitsDone.length) body.habitsDone = r.habitsDone;
    return post('/api/life/log', body).then(res => {
      if (res && res.ok !== false) { m.logState = 'saved'; if (S && S.ctx.toast) S.ctx.toast('Logged to today\'s note.', 'ok'); }
      else if (!res || res.kind === 'missing') m.logState = 'setup';
      else { m.logState = 'ask'; if (S && S.ctx.toast) S.ctx.toast(res.message || 'Couldn\'t log that.', 'bad'); }
      persist(); if (S) updateMsg(m);
      return m.logState === 'saved' ? { ok: true, message: 'Logged to today\'s note.' } : { ok: false, message: m.logState === 'setup' ? 'Life tracking is still being set up.' : ((res && res.message) || 'Couldn\'t log that.') };
    });
  }
  function onListClick(e) {
    const cp = e.target.closest('[data-copy]');
    if (cp) {
      const code = cp.closest('.hg-aic-code').querySelector('code').textContent;
      const done = ok => { cp.innerHTML = I.copy + (ok ? 'Copied' : 'Press Ctrl+C'); setTimeout(() => { if (cp.isConnected) cp.innerHTML = I.copy + 'Copy'; }, 1600); };
      if (navigator.clipboard) navigator.clipboard.writeText(code).then(() => done(true), () => done(false)); else done(false);
      return;
    }
    const src = e.target.closest('.hg-aic-src');
    if (src) { openNote(src.dataset.path); return; }
    const wl = e.target.closest('.hg-aic-wl');
    if (wl) { const m = C.msgs.find(x => x._el && x._el.contains(wl)); const s = m && (m.sources || []).find(x => x.title.toLowerCase() === wl.dataset.note.toLowerCase()); if (s) openNote(s.path); else if (S.ctx.toast) S.ctx.toast('Note: ' + wl.dataset.note + ' (search it in Obsidian)'); }
  }
  function openNote(path) {
    post('/api/ai/open-note', { path }).then(r => {
      if (!S || !S.ctx.toast) return;
      if (r && r.ok) S.ctx.toast(r.message || 'Opening the note...', 'ok');
      else S.ctx.toast('It\'s in your {{AI_NAME_JS}} folder: ' + String(path).split(/[\\/]/).pop(), 'bad');
    });
  }

  function destroy() {
    if (!S) return;
    S.alive = false; (S.timers || []).forEach(t => clearInterval(t)); clearTimeout(S.statusT); if (S.off) S.off();
    try { if (window.HGJarvis && window.HGJarvis.unmount) window.HGJarvis.unmount(S.root && S.root.querySelector('.hg-aic-orb')); } catch (e) { /* ignore */ }
    if (S.root && S.root.parentNode) S.root.parentNode.removeChild(S.root);
    S = null;
  }

  window.HGViews.aichat = { title: '{{AI_NAME_JS}}', icon: ICON, render, destroy };
  window.HGAIChat = {
    send, stop, newChat, attach, warm: () => warm(true), on: sub,
    history: () => C.msgs.filter(m => !m.pending).map(m => ({ role: m.role, content: m.content, sources: m.sources || [], kind: m.kind })),
    busy: () => !!C.job, looksLikeLog,
    /* the orb's voice "yes": confirm the latest pending log */
    confirm: () => { const m = C.msgs.slice().reverse().find(x => (x.kind === 'action' && x.actionState === 'ask') || (x.kind === 'log' && x.logState === 'ask')); if (!m) return false; if (m.kind === 'action') confirmAction(m); else saveLog(m, document.createElement('button')); return true; },
    confirmLog: () => { const m = C.msgs.slice().reverse().find(x => x.kind === 'log' && x.logState === 'ask'); if (!m) return Promise.resolve({ ok: false, message: 'There is nothing waiting to be logged.' }); return saveLog(m, document.createElement('button')); }
  };
})();
