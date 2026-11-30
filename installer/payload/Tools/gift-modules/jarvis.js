/* PC Manager: the Jarvis orb. An animated circle on Home you can talk to. Everything stays on 127.0.0.1.
   Flow: push-to-talk (click the orb, click again to stop, or hold Space while it is focused)
         -> MediaRecorder (audio/webm;codecs=opus) -> POST 127.0.0.1:48779/stt (X-HG-Token = the voice-only key from /api/voice/start or /status)
         -> POST /api/ai/chat {messages, mode} (+ GET /api/ai/chat/poll?id=) with the partial answer shown live
         -> each finished sentence goes to POST :48779/tts and plays through an AnalyserNode while the rest streams in.
   Log-type messages use mode "log": "I'll log: sleep 6 h, workout chest. OK?" -> say "yes" or click OK -> POST /api/life/log.
   States: idle, listening, thinking, speaking, waking, offline. The mic is open only while listening.
   Public API:
     window.HGJarvis.mount(el, ctx) -> instance   (Home hero)      HGJarvis.unmount(el)
     window.HGJarvis.view = { title, icon, render(container, ctx), destroy() }   (HGViews-shaped, NOT auto-registered:
         registering it would add a nav page or a dashboard tile next to the hero orb)
     Dev/test (also with ?jarvisdev=1 on the URL, which shows a small dev panel and mutes audio output):
       HGJarvis.force(state|null)  HGJarvis.mock(true|false)  HGJarvis.ask(text)  HGJarvis.sttFile(blob)
       HGJarvis.setOutputMuted(bool)  HGJarvis.perf()
   Settings (ctx.settings): ai.voice.enabled (true), ai.voice.speak (true), ai.voice.voice ('' = service default),
     ai.voice.pushToTalkKey ('Space'). The wake word is paused (no UI, no /wake).
   Class prefix hg-jv-. No em or en dashes in copy. */
(function () {
  'use strict';
  var VOICE = 'http://127.0.0.1:48779';
  var voiceTok = '';   /* voice-only key from /api/voice/start or /api/voice/status (never the app's master token) */
  function keepVoiceTok(r) { if (r && r.voiceToken) voiceTok = r.voiceToken; return r; }
  var QS = String(location.search || '');
  var DEV = /[?&]jarvisdev=1(&|$)/.test(QS);
  var MOCK = /[?&]jarvismock=1(&|$)/.test(QS);
  var OUT_MUTED = DEV || ss('hg.jarvis.muteOut') === '1';
  var FORCED = null;
  var INST = [];
  var LAST_WARM_KEY = 'hg.jarvis.warmAt';
  var NAME = '{{AI_NAME_JS}}';
  var UID = 0;
  var ORB_SENDING = null;

  /* ---------------- small helpers ---------------- */
  function ss(k, v) { try { if (v === undefined) return sessionStorage.getItem(k); if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) { return null; } return null; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function sget(ctx, k, def) { try { var v = ctx && ctx.settings && ctx.settings.get(k); return v === undefined || v === null || v === '' ? def : v; } catch (e) { return def; } }
  function sset(ctx, k, v) { try { if (ctx && ctx.settings && ctx.settings.set) ctx.settings.set(k, v); } catch (e) { /* ignore */ } }
  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }
  function nodash(s) { return String(s == null ? '' : s).replace(/\s*[\u2013\u2014]\s*/g, ', '); }
  /* the short answer under the orb is plain text: note citations ([[My PC]]) are dropped (the source chips carry them),
     markdown marks (**bold**, *italic*, `code`, # headings, [text](link)) are removed */
  function unlink(s) {
    return String(s == null ? '' : s)
      .replace(/\s*\[\[[^\]\n]*\]\]/g, '')
      .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__/g, '$1$2').replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1$2')
      .replace(/`([^`\n]*)`/g, '$1').replace(/^\s{0,3}#+\s*/gm, '').replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, '$1')
      .replace(/[ \t]+([.,!?])/g, '$1');
  }
  function motionStill() {
    var m = document.documentElement.getAttribute('data-motion');
    if (m === 'off') return true; if (m === 'on') return false;
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  }
  function svgIcon(name) {
    var p = {
      mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
      stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
      spk: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
      spkoff: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
      spkvoice: '<path d="M3 9.5h3.5L11 5.5v13l-4.5-4H3z"/><path d="M14.5 9.5a3.5 3.5 0 0 1 0 5"/><rect x="18" y="8" width="3.4" height="6" rx="1.7"/><path d="M17 13.2a2.7 2.7 0 0 0 5.4 0M19.7 16v1.6"/>',
      kbd: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10"/>',
      send: '<path d="M4 12l16-8-6 16-2.5-6.5z"/>'
    }[name] || '';
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' + p + '</svg>';
  }
  function statusOf(ctx) { try { return ctx && typeof ctx.status === 'function' ? ctx.status() : null; } catch (e) { return null; } }
  function aiUp(s) { return !!(s && s.services && s.services.ollama); }
  function gameModeOn(s) {
    if (!s) return false;
    var gm = s.gameMode;
    if (gm === true || (gm && typeof gm === 'object' && (gm.active || gm.engaged || gm.on))) return true;
    if (s.fullscreen === true || (s.display && s.display.fullscreen === true) || (s.foreground && s.foreground.fullscreen === true)) return true;
    var at = +(ss('harisGift.gmAt') || 0);
    return !aiUp(s) && at > 0 && Date.now() - at < 4 * 3600e3;
  }

  /* ---------------- transport: live and mock ---------------- */
  function vfetch(path, opt, ms) {
    var ctl = 'AbortController' in window ? new AbortController() : null, t = ctl ? setTimeout(function () { ctl.abort(); }, ms || 8000) : null;
    opt = opt || {}; opt.headers = opt.headers || {}; opt.headers['X-HG-Token'] = voiceTok; opt.cache = 'no-store'; if (ctl) opt.signal = ctl.signal;
    return fetch(VOICE + path, opt).then(function (r) { if (t) clearTimeout(t); return r; }, function (e) { if (t) clearTimeout(t); throw e; });
  }
  /* window.HGWarm: one warm-up per page load for every orb (Home, Talk) and the chat page.
       HGWarm.voice(ctx, user) -> POST /api/voice/start     HGWarm.ai(ctx, user) -> POST /api/ai/warm
     Automatic calls (user falsy) fire at most once per 10 min per page; the gaming rule is checked by the callers and
     again by the app. Calls made while one is in flight share its promise. User calls (a tap) always go out,
     with userInitiated, but still share an identical in-flight user call. HGWarm.share(key, fn) dedupes any in-flight GET. */
  if (!window.HGWarm) window.HGWarm = (function () {
    var inflight = {}, lastAt = {}, EVERY = 10 * 60e3;
    function c0(ctx) { return ctx && ctx.api ? ctx : window.HGctx; }
    function share(key, fn) {
      if (inflight[key]) return inflight[key];
      var p = Promise.resolve().then(fn);
      inflight[key] = p;
      p.then(function () { inflight[key] = null; }, function () { inflight[key] = null; });
      return p;
    }
    function run(kind, ctx, user, path, body) {
      if (!user) {
        if (inflight[kind]) return inflight[kind];
        if (Date.now() - (lastAt[kind] || 0) < EVERY) return Promise.resolve({ ok: true, skipped: 'recent' });
        lastAt[kind] = Date.now();
        return share(kind, function () { return apiPost(c0(ctx), path, body); });
      }
      lastAt[kind] = Date.now();
      return share(kind + ':user', function () { return apiPost(c0(ctx), path, body); });
    }
    return {
      voice: function (ctx, user) { return run('voice', ctx, user, '/api/voice/start', user ? { userInitiated: true } : {}).then(keepVoiceTok); },
      ai: function (ctx, user) { return run('ai', ctx, user, '/api/ai/warm', user ? { manual: true, userInitiated: true } : {}); },
      share: share
    };
  })();
  /* direct call to :48779: get the voice key first if we have none, and on a 403 refresh it once and retry */
  function vcall(ctx, path, mkOpt, ms) {
    var ready = voiceTok ? Promise.resolve() : LIVE_NET.voiceStatus(ctx).catch(function () {});
    return ready.then(function () { return vfetch(path, mkOpt(), ms); }).then(function (r) {
      if (r.status !== 403) return r;
      return LIVE_NET.voiceStatus(ctx).catch(function () {}).then(function () { return vfetch(path, mkOpt(), ms); });
    });
  }
  function apiPost(ctx, path, body) {
    if (!ctx || !ctx.api || !ctx.api.post) return Promise.reject(new Error('offline'));
    return Promise.resolve(ctx.api.post(path, body || {}));
  }
  function apiGet(ctx, path) {
    if (!ctx || !ctx.api || !ctx.api.get) return Promise.reject(new Error('offline'));
    return Promise.resolve(ctx.api.get(path));
  }
  var LIVE_NET = {
    health: function (ctx) { return vcall(ctx, '/health', function () { return { method: 'GET' }; }, 2500).then(function (r) { if (!r.ok) throw new Error('voice ' + r.status); return r.json(); }); },
    /* user = true when {{OWNER_NAME_JS}} tapped or talked: lets the app start voice/model even mid-game (gaming rule).
       Both calls hand back the voice-only key (voiceToken) that :48779 accepts; the master token gets 403 there. */
    voiceStart: function (ctx, user) { return window.HGWarm.voice(ctx, user); },
    voiceStatus: function (ctx) { return apiGet(ctx, '/api/voice/status').then(keepVoiceTok); },
    stt: function (ctx, blob) {
      return vcall(ctx, '/stt', function () { return { method: 'POST', body: blob, headers: { 'Content-Type': blob.type || 'application/octet-stream' } }; }, 90000)
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || j.message || ('stt ' + r.status)); return j; }); });
    },
    tts: function (ctx, text, voice) {
      var b = { text: text }; if (voice) b.voice = voice;
      return vcall(ctx, '/tts', function () { return { method: 'POST', body: JSON.stringify(b), headers: { 'Content-Type': 'application/json' } }; }, 60000)
        .then(function (r) { if (!r.ok) throw new Error('tts ' + r.status); return r.arrayBuffer(); });
    },
    chatPost: function (ctx, body) { return apiPost(ctx, '/api/ai/chat', body); },
    chatPoll: function (ctx, id, from) { return apiGet(ctx, '/api/ai/chat/poll?id=' + encodeURIComponent(id) + '&from=' + (from || 0)); },
    chatStop: function (ctx, id) { return apiPost(ctx, '/api/ai/chat', { op: 'stop', id: id }); },
    warm: function (ctx, user) { return window.HGWarm.ai(ctx, user); },
    aiStatus: function (ctx) { return window.HGWarm.share('ai-status', function () { return apiGet(ctx, '/api/ai/status'); }); },
    lifeLog: function (ctx, body) { return apiPost(ctx, '/api/life/log', body); }
  };
  /* Mock: same shapes as the contract, so the whole flow can be exercised before the services exist. */
  var MOCK_STATE = { polls: {}, n: 0, sttText: 'How did I sleep this week?' };
  var MOCK_NET = {
    health: function () { return delay(40).then(function () { return { ok: true, stt: 'ready', tts: 'ready' }; }); },
    voiceStart: function () { return delay(60).then(function () { return { port: 48779, state: 'ready', stt: 'ready', tts: 'ready' }; }); },
    voiceStatus: function () { return delay(30).then(function () { return { port: 48779, state: 'ready', stt: 'ready', tts: 'ready' }; }); },
    stt: function (ctx, blob) { return delay(350).then(function () { return { text: MOCK_STATE.sttText, lang: 'en', seconds: Math.max(0.5, (blob && blob.size || 8000) / 16000) }; }); },
    tts: function (ctx, text) { return delay(120).then(function () { return mockWav(Math.min(4.5, 0.35 + text.length * 0.055)); }); },
    chatPost: function (ctx, body) {
      if (body && body.warm) return delay(50).then(function () { return { ok: true, state: 'ready' }; });
      var last = (body.messages || []).slice(-1)[0] || { content: '' }, id = 'm' + (++MOCK_STATE.n);
      var full = body.mode === 'log'
        ? "I'll log: sleep 6 h, workout chest. OK?"
        : 'You averaged about 6 and a half hours of sleep this week. Tuesday was the short one at 5 hours. Try getting to bed by 1 AM tonight and you should feel it tomorrow.';
      if (body.mode === 'log') full = '{"set":{"sleep_hours":6,"workout":"chest"}}';
      MOCK_STATE.polls[id] = { full: full, t0: Date.now(), mode: body.mode, q: last.content };
      return delay(80).then(function () { return { ok: true, id: id, state: 'running', mode: body.mode }; });
    },
    chatPoll: function (ctx, id, from) {
      var p = MOCK_STATE.polls[id]; if (!p) return Promise.resolve({ ok: false, state: 'gone', message: 'That answer is gone. Ask again.' });
      var n = p.stopped ? (from || 0) : Math.min(p.full.length, Math.floor((Date.now() - p.t0) / 1000 * 90)), done = p.stopped || n >= p.full.length;
      var r = { ok: true, id: id, state: p.stopped ? 'stopped' : done ? 'done' : 'running', text: p.full.slice(from || 0, n), len: n, mode: p.mode };
      if (done) { r.sources = p.mode === 'log' ? [] : ['05 Daily/2026-11-29.md', '02 Areas/Health/Habits.md']; if (p.mode === 'log') r.result = { date: new Date().toISOString().slice(0, 10), set: { sleep_hours: 6, workout: 'chest' }, habitsDone: [], summary: 'sleep 6 h, workout chest', empty: false }; }
      return delay(30).then(function () { return r; });
    },
    chatStop: function (ctx, id) { var p = MOCK_STATE.polls[id]; if (p) p.stopped = true; return Promise.resolve({ ok: true }); },
    warm: function () { return delay(50).then(function () { return { ok: true, state: 'done' }; }); },
    aiStatus: function () { return Promise.resolve({ ok: true, ollama: 'ready', warm: true, gaming: null }); },
    lifeLog: function (ctx, body) { return delay(120).then(function () { return { ok: true, date: new Date().toISOString().slice(0, 10), props: body.set || {} }; }); }
  };
  function net() { return MOCK ? MOCK_NET : LIVE_NET; }
  function mockWav(sec) {
    var rate = 16000, n = Math.floor(rate * sec), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    function str(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) { var t = i / rate, env = Math.max(0, Math.sin(t * Math.PI * 3.1)) * 0.5 + 0.1, s = Math.sin(2 * Math.PI * (140 + 30 * Math.sin(t * 5)) * t) * env * 0.4; v.setInt16(44 + i * 2, s * 32767, true); }
    return buf;
  }

  /* ---------------- shared audio engine (one AudioContext for the page) ---------------- */
  var AE = null;
  function audio() {
    if (AE) { AE.out.gain.value = OUT_MUTED ? 0 : 1; return AE; }
    var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
    try {
      var ac = new AC(), an = ac.createAnalyser(), out = ac.createGain();
      an.fftSize = 256; an.smoothingTimeConstant = 0.55; an.connect(out); out.connect(ac.destination);
      AE = { ac: ac, an: an, out: out, td: new Uint8Array(an.fftSize), fd: new Uint8Array(an.frequencyBinCount) };
      out.gain.value = OUT_MUTED ? 0 : 1;
    } catch (e) { AE = null; }
    return AE;
  }
  function levelOf(an, td) { an.getByteTimeDomainData(td); var s = 0; for (var i = 0; i < td.length; i++) { var x = (td[i] - 128) / 128; s += x * x; } return Math.min(1, Math.sqrt(s / td.length) * 4.2); }

  /* ---------------- text helpers ---------------- */
  var LOG_RE = /^(log|track|note down|add|record)\b|\b(slept|sleep (was|for)|\d+(\.\d+)?\s*(h|hrs?|hours?)\s+(of\s+)?sleep|(chest|leg|back|arm|push|pull|shoulder) day|worked out|workout|hit the gym|went to the gym|weigh(ed)?\s+\d|\d+\s*(lb|lbs|pounds)\b|\d[\d,]*\s+steps|mood (is|was|\d)|energy (is|was|\d)|studied|i learned|work win|drank (my )?water|read (for )?\d+)/i;
  var Q_RE = /\?\s*$|^(how|what|when|why|which|who|did|do|does|should|can|could|is|are|was|were|show|tell|explain|summari[sz]e)\b/i;
  function isLog(t) { t = String(t || '').trim(); return LOG_RE.test(t) && !Q_RE.test(t); }
  var YES_RE = /^\s*(yes|yeah|yep|yup|ok|okay|sure|do it|go ahead|confirm|correct|log it|sounds good)\b/i;
  var NO_RE = /^\s*(no|nope|nah|cancel|don'?t|stop|never ?mind|not now)\b/i;
  function speakable(s) {
    return String(s || '').replace(/\[\[[^\]]*\]\]/g, '').replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]*)`/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, '').replace(/^\s*[-*+]\s+/gm, '').replace(/^\s*#+\s*/gm, '').replace(/[*_>#|~]/g, '')
      .replace(/\s+/g, ' ').trim();
  }
  function pickText(r) {
    if (!r || typeof r !== 'object') return typeof r === 'string' ? r : '';
    var v = r.reply != null ? r.reply : r.text != null ? r.text : r.content != null ? r.content : (r.message && r.message.content != null) ? r.message.content : r.answer != null ? r.answer : r.partial;
    return typeof v === 'string' ? v : v && typeof v === 'object' && typeof v.content === 'string' ? v.content : '';
  }
  function sourcesOf(r) {
    var a = (r && (r.sources || r.notes || r.context)) || [];
    if (!Array.isArray(a)) return [];
    return a.map(function (x) {
      if (typeof x === 'string') return { title: x.split(/[\\/]/).pop().replace(/\.md$/i, ''), path: x };
      if (x && typeof x === 'object') { var p = x.path || x.file || x.note || ''; return { title: x.title || x.name || String(p).split(/[\\/]/).pop().replace(/\.md$/i, ''), path: p }; }
      return null;
    }).filter(function (x) { return x && x.title; }).slice(0, 5);
  }
  function logOf(r, text) {
    var p = r && (r.result || r.log || r.proposal || r.pending || r.updates || r.json);
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { p = null; } }
    if (!p && r && (r.set || r.habitsDone)) p = r;
    if (!p && text) { var m = /\{[\s\S]*\}/.exec(text); if (m) { try { p = JSON.parse(m[0]); } catch (e) { p = null; } } }
    if (!p || typeof p !== 'object') return null;
    var out = { set: {}, habitsDone: [], append: '' };
    if (p.set || p.habitsDone || p.append) { out.set = p.set && typeof p.set === 'object' ? p.set : {}; out.habitsDone = Array.isArray(p.habitsDone) ? p.habitsDone : []; out.append = typeof p.append === 'string' ? p.append : ''; if (p.date) out.date = p.date; if (typeof p.summary === 'string' && p.summary) out.summary = p.summary; }
    else { for (var k in p) if (/^[a-z_]+$/.test(k) && k !== 'ok' && k !== 'state' && k !== 'mode') out.set[k] = p[k]; }
    return Object.keys(out.set).length || out.habitsDone.length || out.append ? out : null;
  }
  function logSummary(p) {
    if (p.summary) return p.summary;
    var s = p.set || {}, parts = [], L = {
      sleep_hours: function (v) { return 'sleep ' + v + ' h'; }, mood: function (v) { return 'mood ' + v + '/5'; }, energy: function (v) { return 'energy ' + v + '/5'; },
      workout: function (v) { return 'workout ' + v; }, workout_minutes: function (v) { return 'workout ' + v + ' min'; }, weight_lb: function (v) { return 'weight ' + v + ' lb'; },
      steps: function (v) { return v + ' steps'; }, work_win: function (v) { return 'work win: ' + v; }, learned: function (v) { return 'learned: ' + v; },
      study_minutes: function (v) { return 'study ' + v + ' min'; }, gaming_minutes: function (v) { return 'gaming ' + v + ' min'; }
    };
    for (var k in s) parts.push(L[k] ? L[k](s[k]) : k.replace(/_/g, ' ') + ' ' + s[k]);
    if (p.habitsDone && p.habitsDone.length) parts.push('habits: ' + p.habitsDone.join(', ').replace(/_/g, ' '));
    if (p.append) parts.push('note: ' + p.append);
    return parts.join(', ');
  }
  function chatRoute() {
    var ids = ['aichat', 'chat', 'ai-chat'];
    for (var i = 0; i < ids.length; i++) if (document.querySelector('.nav a[href="#' + ids[i] + '"]') || document.getElementById(ids[i])) return ids[i];
    return 'aichat';
  }

  /* ---------------- shared conversation (orb on Home, orb on {{AI_NAME_JS}} > Talk, and the chat page) ----------------
     window.HGAIConv = { id(), messages(), push(role, content, from), reset(from), onChange(fn) -> off }
     sessionStorage 'hg.ai.conv' = { id, messages:[{role,content}], at }; every change fires window event 'hg:ai-conv'
     ({ detail: { from, conv } }). If aichat.js defined HGAIConv first, that one is used. */
  function makeConv() {
    var KEY = 'hg.ai.conv';
    function newId() { var a = ''; for (var i = 0; i < 16; i++) a += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]; return a; }
    function load() { var c = null; try { c = JSON.parse(ss(KEY) || 'null'); } catch (e) { c = null; } if (!c || !/^[a-z0-9]{6,32}$/.test(c.id || '') || !Array.isArray(c.messages)) c = { id: newId(), messages: [], at: Date.now() }; return c; }
    function save(c, from) { c.at = Date.now(); ss(KEY, JSON.stringify(c)); try { window.dispatchEvent(new CustomEvent('hg:ai-conv', { detail: { from: from || '', conv: c } })); } catch (e) { /* ignore */ } }
    return {
      id: function () { var c = load(); if (!ss(KEY)) ss(KEY, JSON.stringify(c)); return c.id; },
      messages: function () { return load().messages.slice(); },
      push: function (role, content, from) { var c = load(); c.messages.push({ role: role, content: String(content || '') }); if (c.messages.length > 40) c.messages = c.messages.slice(-40); save(c, from); return c; },
      reset: function (from) { var c = { id: newId(), messages: [], at: Date.now() }; save(c, from); return c; },
      onChange: function (fn) { var h = function (e) { fn(e.detail || {}); }; window.addEventListener('hg:ai-conv', h); return function () { window.removeEventListener('hg:ai-conv', h); }; }
    };
  }
  var CONV = window.HGAIConv = window.HGAIConv || makeConv();
  /* the chat route takes bodies under 4 KB: keep the newest turns that fit, trim a long last message */
  function fitBody(b) {
    var m = b.messages.slice(-12);
    function size() { b.messages = m; return JSON.stringify(b).length; }
    while (m.length > 1 && (size() > 3800 || m[0].role !== 'user')) m.shift();
    if (size() > 3800) { var last = m[m.length - 1]; m = [{ role: last.role, content: last.content.slice(0, 2600) }]; size(); }
    return b;
  }

  /* ---------------- markup ---------------- */
  function ticks() {
    var d = '', dm = '';
    for (var i = 0; i < 120; i++) {
      var a = i / 120 * Math.PI * 2, major = i % 10 === 0, r1 = major ? 91 : 93.5, r2 = 97;
      var seg = 'M' + (100 + Math.cos(a) * r1).toFixed(2) + ' ' + (100 + Math.sin(a) * r1).toFixed(2) + 'L' + (100 + Math.cos(a) * r2).toFixed(2) + ' ' + (100 + Math.sin(a) * r2).toFixed(2);
      if (major) dm += seg; else d += seg;
    }
    return '<path class="t" d="' + d + '"/><path class="t major" d="' + dm + '"/>';
  }
  var TICKS = null;
  function orbSvg() {
    /* Separate <svg> layers so every moving ring is its own compositor layer: rotating a whole element is GPU-only,
       rotating a <g> inside one SVG would repaint it every frame. Each layer box is 70.7% of the orb (viewBox cropped to
       match, content drawn with overflow: visible), so even rotated 45 degrees its box stays inside the orb: no layout overflow. */
    TICKS = TICKS || ticks();
    function L(cls, body) { return '<svg class="hg-jv-svg ' + cls + '" viewBox="29.29 29.29 141.42 141.42" aria-hidden="true" focusable="false">' + body + '</svg>'; }
    return L('hg-jv-base', '<circle class="hair" cx="100" cy="100" r="86.5"/><circle class="listen" cx="100" cy="100" r="89"/>' +
        '<circle class="arc a3" cx="100" cy="100" r="58"/><circle class="grid" cx="100" cy="100" r="47"/><path class="hair" d="M100 50v12M100 138v12M50 100h12M138 100h12"/>') +
      L('hg-jv-rot3', TICKS) +
      L('hg-jv-rot1', '<circle class="arc a1" cx="100" cy="100" r="80"/>') +
      L('hg-jv-rot2', '<circle class="arc a2" cx="100" cy="100" r="71"/>') +
      L('hg-jv-think o1', '<path class="arc" d="M100 36 A64 64 0 0 1 155.4 68"/>') +
      L('hg-jv-think o2', '<path class="arc" d="M100 164 A64 64 0 0 1 52 142" opacity=".6"/>') +
      L('hg-jv-coreg', '<defs><radialGradient id="hg-jv-core"><stop offset="0" stop-color="currentColor" stop-opacity=".55"/><stop offset=".55" stop-color="currentColor" stop-opacity=".14"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></radialGradient></defs>' +
        '<circle class="core-halo" cx="100" cy="100" r="44"/><circle class="core" cx="100" cy="100" r="17"/>' +
        '<g class="glyph mic"><rect x="96.6" y="91" width="6.8" height="11.5" rx="3.4"/><path d="M92.6 99.5a7.4 7.4 0 0 0 14.8 0M100 107v3.2"/></g>' +
        '<g class="glyph pw"><path d="M100 91.5v7.5"/><path d="M95 94.3a7.6 7.6 0 1 0 10 0"/></g>');
  }

  /* ---------------- one orb ---------------- */
  function Orb(el, ctx, opts) {
    var self = this;
    opts = opts || {};
    if (opts.inChat === undefined && el.closest && el.closest('.hg-aic')) { opts.inChat = true; if (!opts.size) opts.size = 'large'; }
    this.el = el; this.ctx = ctx || window.HGctx || {}; this.dead = false; this.opts = opts;
    this.state = 'idle'; this.gen = 0; this.pending = null; this.expanded = false;
    this.lvl = 0; this.raf = 0; this.visible = true; this.wakeAt = 0; this.rec = null; this.press = null; this.keyPress = null;
    this.sp = { q: [], playing: null, gen: 0, spokenTo: 0, chars: 0 };
    this.perf = { frames: 0, ms: 0 };
    el.classList.add('hg-jv');
    if (opts.size === 'large') el.classList.add('hg-jv-lg');
    else if (opts.size === 'small') el.classList.add('hg-jv-sm');
    else if (+opts.size > 0) el.style.setProperty('--jv-size', Math.max(120, Math.min(480, +opts.size)) + 'px');
    if (opts.inChat) el.classList.add('hg-jv-inchat');
    el.innerHTML =
      '<button class="hg-jv-orb" type="button" data-jv-orb aria-label="Talk to ' + NAME + '">' +
        '<span class="hg-jv-glow"></span>' + orbSvg() + '<canvas class="hg-jv-cv" width="10" height="10"></canvas>' +
        '<span class="hg-jv-cap" data-jv-cap aria-hidden="true"></span>' +
      '</button>' +
      '<p class="hg-jv-status" role="status" aria-live="polite"><span data-jv-status></span></p>' +
      '<div class="hg-jv-ctrls">' +
        '<button class="hg-jv-btn" type="button" data-jv-mic aria-pressed="false">' + svgIcon('mic') + '<span>Talk</span></button>' +
        '<button class="hg-jv-btn icon" type="button" data-jv-mute aria-pressed="false" aria-label="Spoken replies">' + svgIcon('spk') + '</button>' +
        '<button class="hg-jv-btn" type="button" data-jv-typebtn aria-expanded="false">' + svgIcon('kbd') + '<span>Type instead</span></button>' +
        '<i data-info="jarvis.mic" data-text="Hold to talk, or tap once to start and tap again to send. Space works the same way while the orb is selected, and Esc cancels without sending. The first time, your browser asks to use the mic: that is you saying yes, once. Your voice is turned into text on this PC and never leaves it. The mic is only on while the ring is lit."></i>' +
      '</div>' +
      '<form class="hg-jv-type" data-jv-form hidden autocomplete="off"><input type="text" data-jv-input maxlength="2000" placeholder="Ask anything, or say what to log" aria-label="Type a message to ' + NAME + '">' +
        '<button class="hg-jv-btn" type="submit">' + svgIcon('send') + '<span>Send</span></button></form>' +
      '<div class="hg-jv-ans" data-jv-ans aria-live="off" hidden>' +
        '<p class="hg-jv-q" data-jv-q></p><p class="hg-jv-a clamp" data-jv-a></p>' +
        '<div data-jv-confirm></div>' +
        '<div class="hg-jv-meta"><span data-jv-src></span><span class="sp"></span>' +
          '<button class="hg-jv-link" type="button" data-jv-more hidden>More</button>' +
          (opts.inChat ? '' : '<button class="hg-jv-link" type="button" data-jv-open>Open in chat</button>') + '</div>' +
      '</div>' +
      (DEV ? devPanel() : '');
    this.$ = function (s) { return el.querySelector(s); };
    this.orb = this.$('[data-jv-orb]'); this.cv = this.$('canvas'); this.g2 = this.cv.getContext && this.cv.getContext('2d');

    /* events */
    this.on = [];
    function bind(t, ev, f, o) { t.addEventListener(ev, f, o); self.on.push([t, ev, f, o]); }
    /* Push-to-talk, two ways on the same orb (mouse, touch and the PTT key alike):
         hold: press 250 ms or longer and talk, let go to send.   tap: tap once to start, tap again to send.
       Pointer capture keeps a drag off the orb clean; pointercancel and Esc cancel without sending and close the mic. */
    function endPress(p, cancelled) { if (!p) return; clearTimeout(p.holdT); self.pressUp(p, cancelled); }
    bind(this.orb, 'pointerdown', function (e) {
      if ((e.pointerType === 'mouse' && e.button !== 0) || self.press) return;
      e.preventDefault();
      try { self.orb.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
      try { self.orb.focus({ preventScroll: true }); } catch (x) { /* ignore */ }
      self.press = self.pressDown(e.pointerId);
    });
    bind(this.orb, 'pointerup', function (e) { var p = self.press; if (p && p.id === e.pointerId) { self.press = null; endPress(p, false); } });
    bind(this.orb, 'pointercancel', function (e) { var p = self.press; if (p && p.id === e.pointerId) { self.press = null; endPress(p, true); } });
    bind(this.orb, 'lostpointercapture', function (e) { var p = self.press; if (p && p.id === e.pointerId) { self.press = null; endPress(p, false); } });
    bind(this.orb, 'contextmenu', function (e) { e.preventDefault(); });
    /* keyboard activation that is not the PTT key (Enter, assistive tech) arrives as a click with detail 0 */
    bind(this.orb, 'click', function (e) { if (e.detail === 0 && !self.keyPress) self.toggleTalk(); });
    bind(this.orb, 'keydown', function (e) {
      if (!self.isPttKey(e)) return;
      e.preventDefault(); if (e.repeat || self.keyPress) return;
      self.keyPress = self.pressDown('key');
    });
    bind(this.orb, 'keyup', function (e) {
      if (!self.isPttKey(e)) return;
      e.preventDefault(); var p = self.keyPress; self.keyPress = null; endPress(p, false);
    });
    bind(this.orb, 'blur', function () { var p = self.keyPress; self.keyPress = null; endPress(p, false); });
    bind(document, 'keydown', function (e) { if (e.key === 'Escape' && self.state === 'listening' && self.rec) { e.preventDefault(); self.cancelListening(); } });
    bind(this.$('[data-jv-mic]'), 'click', function () { self.toggleTalk(); });
    /* speaker button cycles: only when you talk -> always -> off -> only when you talk */
    bind(this.$('[data-jv-mute]'), 'click', function () {
      var cur = self.speakMode(), next = SPEAK_MODES[(SPEAK_MODES.indexOf(cur) + 1) % SPEAK_MODES.length];
      sset(self.ctx, 'ai.voice.speakMode', next);
      sset(self.ctx, 'ai.voice.speak', next !== 'never');
      if (next === 'never') self.stopSpeech();
      self.syncCtrls();
      self.say({ afterVoice: 'I will talk back when you talk to me, and type back when you type.', always: 'I will read every answer out loud.', never: 'Okay, answers in text only.' }[next], 3000);
    });
    bind(this.$('[data-jv-typebtn]'), 'click', function () { self.toggleType(); });
    bind(this.$('[data-jv-form]'), 'submit', function (e) {
      e.preventDefault(); var inp = self.$('[data-jv-input]'), t = inp.value.trim(); if (!t) return; inp.value = '';
      self.heard(t);
    });
    bind(this.$('[data-jv-input]'), 'keydown', function (e) { if (e.key === 'Escape') { self.toggleType(false); self.orb.focus(); } });
    bind(this.$('[data-jv-more]'), 'click', function () { self.expanded = !self.expanded; self.renderAnswer(); });
    if (this.$('[data-jv-open]')) bind(this.$('[data-jv-open]'), 'click', function () { self.openChat(); });
    /* another orb or the chat page added to the shared conversation: show its latest turn here */
    this.offConv = CONV.onChange ? CONV.onChange(function (d) {
      if (self.dead || d.from === self.uid || !d.conv) return;
      var m = d.conv.messages || [], a = null, q = null;
      for (var i = m.length - 1; i >= 0; i--) { if (!a && m[i].role === 'assistant') a = m[i].content; else if (a && m[i].role === 'user') { q = m[i].content; break; } }
      if (!m.length) { self.last = null; self.renderAnswer(); return; }
      if (a && !(self.last && self.last.streaming)) { self.last = { q: q || '', a: a, sources: [] }; self.renderAnswer(); }
    }) : null;
    if (DEV) wireDev(this, bind);

    /* visibility: pause everything when off-screen or the tab is hidden */
    this.onVis = function () { self.setVisible(self.inView && !document.hidden); };
    bind(document, 'visibilitychange', this.onVis);
    this.inView = true;
    if ('IntersectionObserver' in window) {
      this.io = new IntersectionObserver(function (es) { es.forEach(function (x) { self.inView = x.isIntersecting; }); self.onVis(); }, { threshold: 0.05 });
      this.io.observe(this.orb);
    }
    /* theme, accent and motion changes */
    this.mo = new MutationObserver(function () { self.colour = null; self.applyMotion(); });
    this.mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-motion', 'style', 'class'] });
    try { this.mq = window.matchMedia('(prefers-reduced-motion: reduce)'); this.mqf = function () { self.applyMotion(); }; this.mq.addEventListener ? this.mq.addEventListener('change', this.mqf) : this.mq.addListener(this.mqf); } catch (e) { /* ignore */ }
    if ('ResizeObserver' in window) { this.ro = new ResizeObserver(function () { self.sizeCanvas(); }); this.ro.observe(this.orb); }
    this.sizeCanvas(); this.applyMotion();

    /* AI status from the shell's 3 s poll */
    if (typeof this.ctx.onStatus === 'function') { try { this.ctx.onStatus(function () { if (!self.dead) { self.refreshAvail(); self.syncWake(); } }); } catch (e) { /* ignore */ } }
    if (this.ctx.settings && typeof this.ctx.settings.onChange === 'function') { try { this.ctx.settings.onChange(function (k) { if (self.dead || !/^ai\.voice\./.test(k)) return; self.syncCtrls(); self.syncWake(); if (self.state === 'idle') self.setState('idle'); }); } catch (e) { /* ignore */ } }

    /* first paint: the last answer from this session */
    this.uid = 'orb' + (++UID);
    try { var last = JSON.parse(ss('hg.jarvis.last') || 'null'); if (last && last.a) { this.last = last; } } catch (e) { /* ignore */ }
    this.syncCtrls(); this.renderAnswer();
    /* watchdog: no state may hang (a lost poll, a dead audio element, a mic that never answered) */
    this.stateAt = Date.now();
    this.wd = setInterval(function () {
      if (self.dead) return;
      if (!self.el.isConnected) { self.destroy(); return; }
      /* the shell shows Reconnecting when the app's background part stops answering */
      var down = self.appDown();
      if (down && !self.appWasDown && (self.state === 'idle' || self.state === 'offline' || self.state === 'waking')) { self.appWasDown = true; self.setState('offline'); }
      else if (!down && self.appWasDown) { self.appWasDown = false; if (self.state === 'offline') self.setState('idle'); self.refreshAvail(); }
      var age = Date.now() - (self.stateAt || Date.now()), s = self.state;
      if (s === 'listening' && age > 65000) { self.stopListening(true); }
      else if (s === 'thinking' && age > 270000) { self.cancel(); self.setState('idle', 'That took too long. Try again?'); }
      else if (s === 'speaking' && !self.speechBusy() && !(self.last && self.last.streaming) && age > 3000) { self.setState('idle'); }
      else if (s === 'speaking' && age > 180000) { self.stopSpeech(); self.setState('idle'); }
    }, 2000);
    this.setState(this.ctx.online === false ? 'offline' : 'idle');
    this.refreshAvail();
    this.setVisible(!document.hidden);
  }
  var P = Orb.prototype;

  var SPEAK_MODES = ['afterVoice', 'always', 'never'];
  P.speakMode = function () {
    if (sget(this.ctx, 'ai.voice.enabled', true) === false || sget(this.ctx, 'ai.voice.speak', true) === false) return 'never';
    var m = sget(this.ctx, 'ai.voice.speakMode', 'afterVoice');
    return SPEAK_MODES.indexOf(m) >= 0 ? m : 'afterVoice';
  };
  P.shouldSpeak = function (viaVoice) { var m = this.speakMode(); return m === 'always' || (m === 'afterVoice' && !!viaVoice); };
  P.isPttKey = function (e) {
    var k = String(sget(this.ctx, 'ai.voice.pushToTalkKey', 'Space'));
    return e.code === k || e.key === k || (k === 'Space' && (e.code === 'Space' || e.key === ' '));
  };
  P.applyMotion = function () { this.still = motionStill(); this.el.classList.toggle('hg-jv-still', this.still); };
  P.sizeCanvas = function () {
    var r = this.orb.getBoundingClientRect(), d = Math.min(2, window.devicePixelRatio || 1), w = Math.max(10, Math.round(r.width * d));
    if (this.cv.width !== w) { this.cv.width = w; this.cv.height = w; }
  };
  P.accent = function () {
    if (!this.colour) { var c = ''; try { c = getComputedStyle(this.el).getPropertyValue('--accent').trim(); } catch (e) { /* ignore */ } this.colour = c || '#6cc4ff'; }
    return this.colour;
  };
  P.setVisible = function (v) {
    this.visible = v; this.el.classList.toggle('hg-jv-paused', !v);
    if (v) this.loop(); else this.stopLoop();   /* no automatic wake (Hari): warm only on a tap or a talk */
    this.syncWake();
  };

  /* ---------------- state + text ---------------- */
  var APP_DOWN = "The app isn't answering. It may be restarting, try again in a few seconds.";
  var STATUS = {
    idle: 'Hold the orb and talk, or tap to start',
    listening: '<b>Listening</b>, tap to send',
    thinking: 'Thinking...',
    speaking: 'Speaking. Tap the orb to cut in',
    waking: 'Waking up... first start takes a moment',
    offline: 'Tap to start ' + NAME
  };
  P.setState = function (s, text) {
    if (this.dead) return;
    var vs = FORCED || s;
    if (this.state !== s) this.stateAt = Date.now();
    this.state = s;
    if (this.el.getAttribute('data-state') !== vs) this.el.setAttribute('data-state', vs);
    var label = { idle: 'Talk to ' + NAME, listening: 'Stop and send', thinking: 'Stop', speaking: 'Cut in and talk', waking: 'Talk to ' + NAME, offline: 'Start ' + NAME }[s] || 'Talk';
    this.orb.setAttribute('aria-label', label);
    var mic = this.$('[data-jv-mic]');
    mic.setAttribute('aria-pressed', String(s === 'listening'));
    mic.innerHTML = s === 'listening' ? svgIcon('stop') + '<span>Stop and send</span>' : svgIcon('mic') + '<span>' + (s === 'offline' ? 'Start' : 'Talk') + '</span>';
    if (text !== false) this.status(text || this.defaultStatus(s));
    clearTimeout(this.staleT);
    if (text && (s === 'idle' || s === 'offline')) {
      var self = this;
      this.staleT = setTimeout(function () {
        if (self.dead || self.state !== s || self.pending) return;
        self.status(self.defaultStatus(s));
      }, s === 'idle' && /Say yes/.test(text) ? 600000 : 3200);
    }
    this.loop(); this.syncWake();
  };
  P.appDown = function () {
    var r = document.getElementById('reconnect'), l = document.getElementById('link-text');
    return !!((r && !r.hidden) || (l && /Reconnecting/i.test(l.textContent || '')));
  };
  P.defaultStatus = function (s) {
    if (s === 'offline' && this.appWasDown) return 'The app is restarting, one moment';
    if (s === 'offline' && this.ctx.online === false) return 'Open the app from the desktop icon to talk to me';
    if (s === 'idle' && sget(this.ctx, 'ai.voice.enabled', true) === false) return 'Voice is off in Settings. Type below';
    if (s === 'offline' && (this.resting() || gameModeOn(statusOf(this.ctx)))) return 'Resting while you game. Tap to wake';
    return STATUS[s] || '';
  };
  /* Gaming rule: never warm anything by itself while he games; a tap still wakes it (userInitiated) for 30 min */
  P.resting = function () { return !!this.gaming && !(this.userWokeAt && Date.now() - this.userWokeAt < 5 * 60e3); };
  P.checkGaming = function (force) {
    var self = this;
    if (this.ctx.online === false || (!force && Date.now() - (this.gamingAt || 0) < 20000)) return Promise.resolve(this.gaming);
    this.gamingAt = Date.now();
    return Promise.resolve(net().aiStatus(this.ctx)).then(function (r) {
      self.gaming = r && r.gaming ? String(r.gaming) : null;
      if (!self.dead) self.refreshAvail(true);
      return self.gaming;
    }, function () { return self.gaming; });
  };
  P.status = function (html) { var n = this.$('[data-jv-status]'); if (n.innerHTML !== html) n.innerHTML = html; };
  P.say = function (text, ms) {
    var self = this; this.status(esc(text)); clearTimeout(this.sayT);
    this.sayT = setTimeout(function () { if (!self.dead) self.status(self.defaultStatus(self.state)); }, ms || 3200);
  };
  P.syncCtrls = function () {
    var mode = this.speakMode(), m = this.$('[data-jv-mute]');
    var t = { afterVoice: 'Spoken replies: only when you talk (tap for always)', always: 'Spoken replies: always (tap for off)', never: 'Spoken replies: off (tap for only when you talk)' }[mode];
    m.setAttribute('data-mode', mode); m.setAttribute('aria-pressed', String(mode !== 'never'));
    m.innerHTML = svgIcon({ afterVoice: 'spkvoice', always: 'spk', never: 'spkoff' }[mode]);
    m.setAttribute('aria-label', t); m.title = t;
  };
  P.toggleType = function (force) {
    var f = this.$('[data-jv-form]'), b = this.$('[data-jv-typebtn]'), show = force === undefined ? f.hidden : !!force;
    f.hidden = !show; b.setAttribute('aria-expanded', String(show));
    if (show) this.$('[data-jv-input]').focus();
  };
  P.refreshAvail = function (fromCheck) {
    if (this.ctx.online === false) { if (this.state !== 'offline') this.setState('offline'); return; }
    if (!fromCheck && this.visible) this.checkGaming();
    if (this.resting()) {
      if (this.state === 'idle' || this.state === 'waking' || (this.state === 'offline' && !this.restShown)) { this.restShown = true; this.wakeAt = 0; this.setState('offline'); }
      return;
    }
    if (this.restShown && this.state === 'offline') { this.restShown = false; this.setState('offline'); }
    this.restShown = false;
    var s = statusOf(this.ctx); if (!s) return;
    if (MOCK || aiUp(s)) { if (this.state === 'offline' || this.state === 'waking') { this.wakeAt = 0; this.setState('idle', this.state === 'waking' ? "I'm up. Tap me and talk" : undefined); } }
    else if (this.state === 'idle' && !(this.wakeAt && Date.now() - this.wakeAt < 180e3)) this.setState('offline');
    else if (this.state === 'waking' && this.wakeAt && Date.now() - this.wakeAt > 180e3) { this.wakeAt = 0; this.setState('offline', 'Still asleep. Tap to try again'); }
  };

  /* ---------------- waking: only when he taps or talks (userInitiated), never by itself ---------------- */
  P.wake = function () {
    var self = this; this.wakeAt = Date.now(); this.userWokeAt = Date.now(); this.restShown = false; this.setState('waking');
    ss(LAST_WARM_KEY, String(Date.now()));
    net().voiceStart(this.ctx, true).catch(function () {});
    net().warm(this.ctx, true).then(function (r) {
      if (r && r.skipped) { self.wakeAt = 0; self.setState('offline', esc(nodash(r.message || 'Not now, a game is running'))); }
      else if (r && (r.state === 'done' || r.state === 'ready' || r.state === 'running') && self.state === 'waking') { self.wakeAt = 0; self.setState('idle', "I'm up. Tap me and talk"); }
    }, function () {});
  };

  /* ---------------- taps ---------------- */
  P.tap = function () {
    var s = this.state;
    if (FORCED) { this.status('Forced state: ' + FORCED + ' (dev)'); return; }
    if (this.ctx.online === false) { this.status(this.defaultStatus('offline')); return; }
    if (s === 'offline') return this.wake();
    if (sget(this.ctx, 'ai.voice.enabled', true) === false) { this.toggleType(true); return; }
    if (s === 'listening') return this.stopListening(true);
    if (s === 'thinking') { this.cancel(); this.setState('idle', 'Okay, stopped'); return; }
    if (s === 'speaking') { this.stopSpeech(); }
    this.startListening('tap');
  };
  /* Talk button, Enter on the orb: start in tap mode, or stop and send */
  P.toggleTalk = function () {
    if (this.state === 'listening' && this.rec) return this.stopListening(true);
    this.tap();
  };
  var HOLD_MS = 250;
  /* press start (pointer or PTT key). Returns the press record; its kind decides what the release does. */
  P.pressDown = function (id) {
    var self = this, p = { id: id, t0: now(), kind: 'tap' }, s = this.state;
    if (s === 'listening' && this.rec) { p.kind = 'stop'; return p; }      /* second tap in tap mode */
    if (FORCED || this.ctx.online === false || s === 'offline' || s === 'thinking' || sget(this.ctx, 'ai.voice.enabled', true) === false) return p;
    this.startListening('pending');                                         /* record from the first moment of a hold */
    if (this.state !== 'listening' || !this.rec) return p.kind = 'none', p;
    p.kind = 'talk'; p.rec = this.rec;
    p.holdT = setTimeout(function () { if (self.rec === p.rec && (self.press === p || self.keyPress === p)) self.setRecMode('hold'); }, HOLD_MS);
    return p;
  };
  P.pressUp = function (p, cancelled) {
    if (p.kind === 'none') return;
    if (p.kind === 'tap') { if (!cancelled) this.tap(); return; }
    if (cancelled) { if (this.rec) this.cancelListening(); return; }
    if (p.kind === 'stop') { if (this.rec) this.stopListening(true); return; }
    if (p.kind === 'talk') {
      if (!this.rec || this.rec !== p.rec) return;                           /* mic failed or already ended */
      if (now() - p.t0 >= HOLD_MS) {
        if (this.rec.mr) this.stopListening(true);
        else this.setRecMode('tap', '<b>Mic is on now</b>, tap to send');    /* released while the permission prompt was up */
      } else this.setRecMode('tap');
    }
  };
  P.setRecMode = function (mode, text) {
    if (!this.rec) return;
    this.rec.mode = mode;
    this.el.setAttribute('data-ptt', mode);
    var cap = { tap: 'tap to send', hold: 'let go to send', pending: '' }[mode] || '';
    var c = this.$('[data-jv-cap]'); if (c) c.textContent = cap;
    this.status(text || (mode === 'hold' ? '<b>Listening</b>, let go to send' : mode === 'tap' ? '<b>Listening</b>, tap to send' : '<b>Listening</b>...'));
  };
  P.cancelListening = function () {
    if (!this.rec) return;
    this.stopListening(false);
    this.setState('idle', 'Cancelled, nothing sent');
  };

  /* ---------------- mic ---------------- */
  P.startListening = function (mode) {
    var self = this;
    mode = mode === 'pending' || mode === 'hold' ? mode : 'tap';
    /* one mic at a time across every orb on the page */
    INST.forEach(function (o) { if (o !== self) { if (o.rec) o.stopListening(false); if (o.stopWake) o.stopWake(); if (o.state === 'speaking') o.stopSpeech(); } });
    if (this.stopWake) this.stopWake();
    if (this.state === 'thinking') this.cancel();
    if (this.state === 'speaking') this.stopSpeech();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) { this.say('This browser cannot use the mic here. Type instead?'); this.toggleType(true); return; }
    var myRec = this.rec = { mode: mode, chunks: [], t0: now(), stream: null, mr: null, cancelled: false };
    this.setState('listening', false); this.setRecMode(mode); /* instant feedback first */
    /* safety cutoff: 55 s (server takes up to 60 s of audio), counted from the press (covers a permission prompt left open too) */
    myRec.max = setTimeout(function () { if (self.rec === myRec && self.state === 'listening') { if (myRec.mr) self.stopListening(true); else self.cancelListening(); } }, 55000);
    this.userWokeAt = Date.now();
    net().voiceStart(this.ctx, true).catch(function () {}); /* warm the ears while you talk */
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }).then(function (stream) {
      if (self.dead || self.rec !== myRec || myRec.cancelled || self.state !== 'listening') { stopTracks(stream); return; }
      myRec.stream = stream;
      var a = audio();
      if (a) { try { a.ac.resume(); var src = a.ac.createMediaStreamSource(stream), an = a.ac.createAnalyser(); an.fftSize = 256; an.smoothingTimeConstant = 0.5; src.connect(an); myRec.src = src; myRec.an = an; myRec.td = new Uint8Array(an.fftSize); myRec.fd = new Uint8Array(an.frequencyBinCount); } catch (e) { /* visual only */ } }
      var type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', ''].filter(function (t) { return !t || (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)); })[0];
      var mr = myRec.mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32000 } : undefined);
      mr.ondataavailable = function (e) { if (e.data && e.data.size) myRec.chunks.push(e.data); };
      mr.onstop = function () {
        stopTracks(stream); try { myRec.src && myRec.src.disconnect(); } catch (e) { /* ignore */ }
        if (myRec.cancelled || self.dead) return;
        var secs = (now() - myRec.t0) / 1000, blob = new Blob(myRec.chunks, { type: (mr.mimeType || type || 'audio/webm') });
        if (secs < 0.45 || blob.size < 1200) { self.setState('idle', "That was quick, I didn't catch anything. Try again?"); return; }
        self.transcribe(blob);
      };
      mr.start(250);   /* no silence auto-stop: tap mode stays on until the next tap (or the 65 s cutoff) */
    }, function (err) {
      if (self.rec !== myRec) return;
      clearTimeout(myRec.max); self.rec = null; self.el.removeAttribute('data-ptt');
      var n = err && err.name;
      var msg = n === 'NotAllowedError' || n === 'SecurityError' ? 'The mic is blocked for this page. Allow it in the browser site settings, or type instead'
        : n === 'NotFoundError' ? 'No mic found. Plug one in, or type instead' : 'The mic did not start. Type instead?';
      self.setState('idle', esc(msg)); self.toggleType(true);
    });
  };
  function stopTracks(stream) { try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ } }
  P.stopListening = function (send) {
    var r = this.rec; if (!r) { if (this.state === 'listening') this.setState('idle'); return; }
    clearTimeout(r.max);
    if (!send) r.cancelled = true;
    if (r.mr && r.mr.state !== 'inactive') { try { r.mr.stop(); } catch (e) { /* ignore */ } }
    else { r.cancelled = true; if (r.stream) stopTracks(r.stream); }
    if (!send && r.stream) stopTracks(r.stream);   /* a cancel closes the mic right now, not when the recorder finishes */
    this.rec = null; this.el.removeAttribute('data-ptt');
    var c = this.$('[data-jv-cap]'); if (c) c.textContent = '';
    this.setState(send && r.mr ? 'thinking' : 'idle', send && r.mr ? 'Got it, turning that into text...' : undefined);
  };

  /* Wake word ("Hey {{OWNER_NAME_JS}}") is paused and the voice service has no /wake route: these stay as no-ops so callers need no checks. */
  P.syncWake = function () {};
  P.stopWake = function () {};

  /* ---------------- speech to text ---------------- */
  /* Voice readiness goes through the app (/api/voice/start, then /api/voice/status), same origin, so a sleeping
     service never fills the console with refused connections. Ready is cached for 60 s. */
  var VOICE_OK_AT = 0;
  P.ensureVoice = function (gen, which) {
    var self = this, t0 = Date.now(), k = which || 'stt', first = true;
    if (voiceTok && Date.now() - VOICE_OK_AT < 60000) return Promise.resolve(true);
    var FATAL = { blocked: 'Voice is resting while a game runs. Type instead?', missing: 'The voice parts are not installed on this PC. Type instead?', disabled: 'Voice is off in Settings. Type instead?', conflict: 'Another program is using the voice port. Type instead?' };
    function tryIt() {
      if (gen !== self.gen) return Promise.reject(new Error('cancelled'));
      var call = first ? net().voiceStart(self.ctx, true) : net().voiceStatus(self.ctx);
      first = false;
      return Promise.resolve(call).then(function (r) {
        r = r || {};
        if (r.state === 'ready' || (r[k] === 'ready' && (k === 'stt' ? true : r.stt !== 'error'))) { if (r.state === 'ready') VOICE_OK_AT = Date.now(); return true; }
        if (FATAL[r.state]) { var er = new Error(FATAL[r.state]); er.fatal = true; er.friendly = true; throw er; }
        if (r[k] === 'error') { var e2 = new Error('The voice service could not load'); e2.fatal = true; throw e2; }
        throw new Error('loading');
      }).catch(function (e) {
        if (e && e.fatal) throw e;
        if (gen !== self.gen) throw new Error('cancelled');
        var cap = k === 'tts' ? 8000 : 60000;
        if (Date.now() - t0 > cap) { var et = new Error('The voice service did not start'); et.timeout = true; throw et; }
        if (Date.now() - t0 > 1500 && k === 'stt') self.status('Warming up the voice, one sec...');
        return delay(500).then(tryIt);
      });
    }
    return tryIt();
  };
  P.transcribe = function (blob) {
    var self = this, gen = ++this.gen;
    this.setState('thinking', 'Got it, turning that into text...');
    return this.ensureVoice(gen).then(function () { return net().stt(self.ctx, blob); }).then(function (r) {
      if (gen !== self.gen) return;
      var t = String((r && r.text) || '').trim();
      if (!t) { self.setState('idle', "I didn't catch that. Try again?"); return; }
      self.heard(t, true);
    }, function (e) {
      if (gen !== self.gen) return;
      self.setState('idle', esc(e && e.friendly ? e.message : /voice service/i.test(e && e.message) ? 'My ears are not ready yet. Type instead for now?' : "Couldn't hear you, try again"));
      if (DEV && window.console) console.warn('[jarvis] stt', e);
    });
  };

  /* ---------------- conversation ---------------- */
  P.heard = function (text, viaVoice) {
    this.viaVoice = !!viaVoice;
    text = nodash(text);
    if (this.pending) {
      if (YES_RE.test(text)) return this.confirmLog(true);
      if (NO_RE.test(text)) return this.confirmLog(false);
      this.pending = null; this.renderConfirm();
    }
    this.ask(text);
  };
  P.ask = function (text) {
    if (!MOCK && window.HGAIChat && typeof HGAIChat.send === 'function') return this.askViaChat(text);
    var self = this, gen = ++this.gen, mode = isLog(text) ? 'log' : 'chat';
    this.stopSpeech(); this.sp.spokenTo = 0; this.sp.chars = 0;
    CONV.push('user', text, this.uid);
    this.last = { q: text, a: '', sources: [], streaming: true, mode: mode };
    this.expanded = false; this.renderAnswer();
    this.setState('thinking', mode === 'log' ? 'Reading that so I can log it...' : 'Thinking...');
    var speak = this.shouldSpeak(this.viaVoice); this.sp.textOnly = false;
    var body = fitBody({ messages: mode === 'log' ? [{ role: 'user', content: text }] : CONV.messages(), mode: mode, conv: CONV.id(), source: 'orb', userInitiated: true });
    var t0 = Date.now();
    function partial(txt) {
      if (gen !== self.gen || mode === 'log') return; /* log mode streams raw JSON: never shown */
      self.last.a = unlink(nodash(txt)); self.renderAnswer();
      if (speak) self.feedSpeech(nodash(txt), false);
    }
    function finish(r, acc) {
      if (gen !== self.gen) return;
      self.jobId = null;
      var txt = acc || pickText(r) || self.last.a || '';
      var proposal = mode === 'log' ? logOf(r, txt) : null;
      CONV.push('assistant', mode === 'log' ? (proposal ? "I'll log: " + logSummary(proposal) + '. OK?' : txt) : txt, self.uid);
      self.finalize(mode, txt, sourcesOf(r), proposal, speak);
    }
    function fail(e, msg) {
      if (gen !== self.gen) return;
      self.jobId = null; self.last.streaming = false; self.renderAnswer();
      var off = e && /offline/.test(e.message), net0 = !msg && (self.appDown() || (e && (e.name === 'TypeError' || e.name === 'AbortError')));
      self.setState(off ? 'offline' : 'idle', esc(off ? 'Open the app from the desktop icon to talk to me' : net0 ? APP_DOWN : nodash(msg || "Something went sideways and I couldn't answer. Try again in a sec")));
      if (window.console && !msg) console.warn('[jarvis] chat', e);
    }
    function post() {
      net().chatPost(self.ctx, body).then(function (r) {
        if (gen !== self.gen) return;
        if (!r || (r.ok === false && !r.id)) return fail(null, (r && r.message) || null);
        if (r.state === 'starting') self.status('Waking up the AI, first start takes a moment...');
        if (r.id) { self.jobId = r.id; return poll(r.id, 0, '', 0); }
        if (r.state === 'starting' && !r.id) { if (Date.now() - t0 > 180e3) return fail(null, "The AI didn't wake up. Try again in a minute"); return delay(1500).then(post); }
        finish(r, '');
      }).catch(fail);
    }
    function poll(id, from, acc, errs) {
      if (gen !== self.gen) return;
      net().chatPoll(self.ctx, id, from).then(function (r) {
        if (gen !== self.gen) return;
        if (!r || r.state === 'gone' || r.state === 'error' || (r.ok === false && r.state !== 'starting')) return fail(null, r && r.message);
        if (typeof r.len === 'number') { acc += r.text || ''; from = r.len; }       /* the real route: text is new since from */
        else if (typeof r.delta === 'string') acc += r.delta; else { var t = pickText(r); if (t) acc = t; }
        if (r.state === 'starting') self.status('Waking up the AI, first start takes a moment...');
        else if (acc && self.state === 'thinking' && !self.speechBusy()) self.status(mode === 'log' ? 'Almost there...' : 'Answering...');
        if (acc) partial(acc);
        if (r.state === 'done' || r.state === 'stopped' || r.done || r.finished) return finish(r, acc);
        if (Date.now() - t0 > 240e3) return fail(null, 'That took too long. Try again?');
        setTimeout(function () { poll(id, from, acc, 0); }, r.state === 'starting' ? 600 : 150);
      }).catch(function (e) {
        if (gen !== self.gen) return;
        if (errs < 4) setTimeout(function () { poll(id, from, acc, errs + 1); }, 600); else fail(e);
      });
    }
    post();
  };
  P.finalize = function (mode, txt, sources, proposal, speak) {
    if (mode === 'log') txt = proposal ? "I'll log: " + logSummary(proposal) + '. OK?' : "I couldn't find anything to log in that. Try something like: slept 6h, chest day.";
    var raw = nodash(String(txt || '').replace(/<think>[\s\S]*?<\/think>/g, ''));   /* speech works on the raw text (same offsets as while streaming) */
    txt = unlink(raw).trim();
    this.last.a = txt; this.last.sources = sources || []; this.last.streaming = false;
    if (!proposal) ss('hg.jarvis.last', JSON.stringify({ q: this.last.q, a: this.last.a, sources: this.last.sources }));
    if (proposal) { this.pending = proposal; this.renderConfirm(); }
    this.renderAnswer();
    if (!txt) { this.stopSpeech(); this.setState('idle', 'Hmm, no answer came back. Try again?'); return; }
    if (speak) this.feedSpeech(mode === 'log' ? (proposal ? "I'll log: " + logSummary(proposal) + '. Okay?' : "I couldn't find anything to log in that.") : raw, true);
    if (!this.speechBusy()) this.setState('idle', proposal ? 'Say yes, or tap OK' : undefined);
    else { this.status(this.state === 'speaking' ? STATUS.speaking : 'Getting my voice ready...'); if (proposal) this.afterSpeech = 'Say yes, or tap OK'; }
  };

  /* Live path when the chat page module is loaded: one engine and one conversation for the chat page and every orb.
     HGAIChat.send(text, { source:'orb', mode }) emits user/start/delta/state/done events and resolves with the result. */
  P.hookChat = function () {
    var self = this, A = window.HGAIChat;
    if (this.offChat || !A || typeof A.on !== 'function') return;
    this.offChat = A.on(function (ev) {
      if (self.dead || !ev) return;
      var mine = ev.msg && ev.msg === self.curBot, L = self.last;
      if (ev.type === 'start' && ORB_SENDING === self) { self.curBot = ev.msg; return; }
      if (ev.type === 'delta' && mine && L && L.streaming && L.mode !== 'log') {
        var t = String(ev.msg.content || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '');
        L.a = unlink(nodash(t)); self.renderAnswer();
        if (self.state === 'thinking' && !self.speechBusy()) self.status('Answering...');
        if (self.chatSpeak) self.feedSpeech(nodash(t), false);
        return;
      }
      if (ev.type === 'state' && mine && ev.msg.state === 'starting') { self.status('Waking up the AI, first start takes a moment...'); return; }
      if (ev.type === 'done' && !mine && ev.msg && ev.msg.content && !(L && L.streaming) && ev.msg.kind === 'chat') {
        var h = []; try { h = A.history(); } catch (e) { h = []; }
        var q = ''; for (var i = h.length - 1; i >= 0; i--) if (h[i].role === 'user') { q = h[i].content; break; }
        self.last = { q: q, a: nodash(ev.msg.content), sources: sourcesOf({ sources: ev.msg.sources || [] }) }; self.renderAnswer();
        return;
      }
      if (ev.type === 'reset' && !(L && L.streaming)) { self.last = null; self.pending = null; self.renderConfirm(); self.renderAnswer(); }
    });
  };
  P.askViaChat = function (text) {
    var self = this, gen = ++this.gen, A = window.HGAIChat;
    var mode = (typeof A.looksLikeLog === 'function' ? A.looksLikeLog(text) : isLog(text)) ? 'log' : 'chat';
    this.stopSpeech(); this.sp.spokenTo = 0; this.sp.chars = 0;
    this.last = { q: text, a: '', sources: [], streaming: true, mode: mode };
    this.expanded = false; this.renderAnswer();
    this.setState('thinking', mode === 'log' ? 'Reading that so I can log it...' : 'Thinking...');
    var speak = this.chatSpeak = this.shouldSpeak(this.viaVoice); this.sp.textOnly = false;
    this.hookChat();
    this.curBot = null; ORB_SENDING = this;
    var p;
    this.userWokeAt = Date.now();
    try { p = A.send(text, { source: 'orb', mode: mode, userInitiated: true }); } catch (e) { p = Promise.reject(e); }
    ORB_SENDING = null;
    Promise.resolve(p).then(function (res) {
      if (gen !== self.gen) return;
      self.curBot = null;
      if (!res) { self.last.streaming = false; self.renderAnswer(); self.setState('idle', "I didn't catch that. Try again?"); return; }
      if (res.state === 'stopped') { self.last.streaming = false; self.renderAnswer(); if (self.state === 'thinking') self.setState('idle', 'Okay, stopped'); return; }
      if (res.state === 'error') {
        self.stopSpeech(); self.last.streaming = false; if (!self.last.a) self.last.a = ''; self.renderAnswer();
        var em = String(res.error || ''); if (/helper|add-?on/i.test(em) || self.appDown()) em = APP_DOWN;
        self.setState(self.ctx.online === false ? 'offline' : 'idle', esc(nodash(em || "Something went sideways and I couldn't answer. Try again in a sec")));
        return;
      }
      var proposal = null;
      if (res.mode === 'log' && res.result && !res.result.empty) { proposal = logOf({ result: res.result }); if (proposal) proposal.viaChat = true; }
      self.finalize(res.mode === 'info' || res.mode === 'log' ? 'log' : 'chat', res.text || self.last.a, res.sources, proposal, speak);
    }, function (e) {
      if (gen !== self.gen) return;
      self.curBot = null; self.stopSpeech(); self.last.streaming = false; self.renderAnswer();
      self.setState('idle', self.appDown() ? APP_DOWN : "Something went sideways and I couldn't answer. Try again in a sec");
      if (window.console) console.warn('[jarvis] chat', e);
    });
  };

  P.cancel = function () {
    if (this.curBot && window.HGAIChat && HGAIChat.stop) { this.curBot = null; try { HGAIChat.stop(); } catch (e) { /* ignore */ } }
    if (this.jobId) { var id = this.jobId; this.jobId = null; net().chatStop(this.ctx, id).catch(function () {}); }
    this.gen++; this.stopSpeech(); if (this.rec) this.stopListening(false); if (this.last) { this.last.streaming = false; this.renderAnswer(); }
  };

  /* ---------------- answer area ---------------- */
  P.renderAnswer = function () {
    var L = this.last, box = this.$('[data-jv-ans]');
    if (!L || (!L.a && !L.q)) { box.hidden = true; return; }
    box.hidden = false;
    box.setAttribute('aria-live', L.streaming ? 'off' : 'polite');
    this.$('[data-jv-q]').textContent = L.q ? 'You: ' + L.q : '';
    var a = this.$('[data-jv-a]');
    a.innerHTML = esc(L.a || (L.streaming ? '' : '')) + (L.streaming ? '<span class="cur" aria-hidden="true"></span>' : '');
    a.classList.toggle('clamp', !this.expanded);
    a.hidden = !!(this.pending && /^I'll log/.test(L.a || ''));
    var more = this.$('[data-jv-more]');
    var long = (L.a || '').length > 170 || (L.a || '').split('\n').length > 3;
    more.hidden = !long; more.textContent = this.expanded ? 'Less' : 'More';
    more.setAttribute('aria-expanded', String(!!this.expanded));
    this.$('[data-jv-src]').innerHTML = (L.sources || []).map(function (s) { return '<span class="hg-jv-chip" title="' + esc(s.path || s.title) + '">' + esc(s.title) + '</span>'; }).join(' ');
  };
  P.renderConfirm = function () {
    var self = this, box = this.$('[data-jv-confirm]'), p = this.pending;
    box.innerHTML = '';
    if (!p) return;
    if (window.HGAIChat && typeof HGAIChat.confirmCard === 'function') {
      try { HGAIChat.confirmCard(box, p, { onConfirm: function () { self.confirmLog(true); }, onCancel: function () { self.confirmLog(false); } }); return; } catch (e) { box.innerHTML = ''; }
    }
    box.innerHTML = '<div class="hg-jv-confirm"><p>I\'ll log: <b>' + esc(logSummary(p)) + '</b>. OK?</p><div class="row">' +
      '<button class="hg-jv-btn ok" type="button" data-ok>OK, log it</button><button class="hg-jv-btn" type="button" data-no>Not now</button></div></div>';
    box.querySelector('[data-ok]').addEventListener('click', function () { self.confirmLog(true); });
    box.querySelector('[data-no]').addEventListener('click', function () { self.confirmLog(false); });
  };
  P.confirmLog = function (yes) {
    var self = this, p = this.pending; if (!p) return;
    this.pending = null; this.renderConfirm(); this.stopSpeech();
    if (!yes) { this.setState('idle', 'No worries, nothing logged'); return; }
    this.setState('thinking', 'Saving it to today...');
    if (p.viaChat && window.HGAIChat && typeof HGAIChat.confirmLog === 'function') {
      var cr = null; try { cr = HGAIChat.confirmLog(); } catch (e) { cr = false; }
      if (cr && typeof cr.then === 'function') {
        cr.then(function (r) { if (r && r.ok === false) throw new Error(r.message || 'log failed'); done(r); }).catch(function (e) { failed(e); });
        return;
      }
      if (cr) { done(null); return; }
    }
    function done(r) {
      self.last = { q: self.last && self.last.q, a: 'Logged: ' + logSummary(p) + '. Nice.', sources: [] }; self.renderAnswer();
      ss('hg.jarvis.last', JSON.stringify(self.last));
      try { window.dispatchEvent(new CustomEvent('hg:life-changed', { detail: r })); } catch (e) { /* ignore */ }
      self.setState('idle', 'Logged. Nice one');
      if (self.shouldSpeak(self.viaVoice)) self.feedSpeech('Logged. Nice one.', true);
    }
    function failed(e) {
      self.setState('idle', self.appDown() ? APP_DOWN : "Couldn't save that. Try again from the chat page");
      if (window.console) console.warn('[jarvis] log', e);
    }
    var body = { set: p.set || {} }; if (p.habitsDone && p.habitsDone.length) body.habitsDone = p.habitsDone; if (p.append) body.append = p.append; if (p.date) body.date = p.date;
    net().lifeLog(this.ctx, body).then(function (r) {
      if (r && r.ok === false) throw new Error(r.message || 'log failed');
      done(r);
    }).catch(failed);
  };
  P.openChat = function () {
    var id = chatRoute();
    try { window.dispatchEvent(new CustomEvent('hg:ai-handoff', { detail: { conv: CONV.id(), messages: CONV.messages() } })); } catch (e) { /* ignore */ }
    if (this.ctx.navigate) this.ctx.navigate(id); else location.hash = '#' + id;
  };

  /* ---------------- speaking: sentence by sentence while the answer streams ---------------- */
  P.speechBusy = function () { return !!(this.sp.playing || this.sp.q.length); };
  P.feedSpeech = function (full, final) {
    var sp = this.sp, rest = full.slice(sp.spokenTo), MAX = 1400;
    while (rest && sp.chars < MAX) {
      var re = /[.!?](?=["')\]]*(\s|$))|\n/g, m, cut = -1;
      while ((m = re.exec(rest))) { var end = m.index + 1; if (rest.slice(0, end).trim().length >= 24 || /\n/.test(m[0])) { if (end < rest.length || final) { cut = end; break; } } }
      if (cut < 0) { if (final) cut = rest.length; else break; }
      var chunk = rest.slice(0, cut); sp.spokenTo += cut; rest = rest.slice(cut);
      var say = speakable(chunk); if (say) { sp.chars += say.length; this.enqueue(say); }
    }
  };
  P.enqueue = function (text) {
    var self = this, sp = this.sp, g = sp.gen, voice = sget(this.ctx, 'ai.voice.voice', '');
    if (sp.textOnly) return;
    var item = { text: text, p: null };
    sp.q.push(item);
    function fetchIt(it) {
      if (it.p) return;
      it.p = self.ensureVoice(self.gen, 'tts').then(function () { return net().tts(self.ctx, it.text, voice); }).then(function (ab) {
        var a = audio(); if (!a) throw new Error('no audio');
        return a.ac.decodeAudioData(ab.slice ? ab.slice(0) : ab);
      });
      it.p.catch(function () { /* handled in pump */ });
    }
    sp.q.slice(0, 2).forEach(fetchIt);
    this.pumpSpeech = function () {
      if (sp.gen !== g || self.dead || sp.playing || !sp.q.length) return;
      var head = sp.q[0]; fetchIt(head); if (sp.q[1]) fetchIt(sp.q[1]);
      sp.playing = head;
      head.p.then(function (buf) {
        if (sp.gen !== g || self.dead) return;
        self.play(buf, function () { if (sp.gen !== g) return; sp.q.shift(); sp.playing = null; self.pumpSpeech(); self.speechDone(); });
      }, function (e) {
        if (sp.gen !== g) return;
        if (window.console && !(e && (e.fatal || e.timeout))) console.warn('[jarvis] tts', e);
        if (e && (e.fatal || e.timeout || /cancelled/.test(e.message || '') === false)) {
          /* voice is not there: this answer stays text only, said once, and nothing waits on it */
          sp.q = []; sp.playing = null;
          if (!sp.textOnly) { sp.textOnly = true; self.textOnlyNote = true; }
          self.speechDone();
          if (self.state === 'thinking' && !(self.last && self.last.streaming)) self.setState('idle');
          if (self.textOnlyNote) { self.textOnlyNote = false; self.say('Voice is off right now, so here it is in text.', 4500); }
          return;
        }
        sp.q.shift(); sp.playing = null; self.pumpSpeech(); self.speechDone();
      });
    };
    this.pumpSpeech();
  };
  P.play = function (buf, done) {
    var self = this, a = audio(); if (!a) return done();
    this.setState('speaking', false); if (!this.last || !this.last.streaming) this.status(STATUS.speaking);
    var finished = false; function end() { if (finished) return; finished = true; clearTimeout(self.simT); self.src = null; done(); }
    var go = function () {
      if (a.ac.state !== 'running') { /* autoplay blocked or muted test context: run the animation on a timer */ self.simUntil = now() + buf.duration * 1000; self.simT = setTimeout(end, buf.duration * 1000 + 30); return; }
      try { var src = a.ac.createBufferSource(); src.buffer = buf; src.connect(a.an); src.onended = end; self.src = src; a.out.gain.value = OUT_MUTED ? 0 : 1; src.start(); }
      catch (e) { end(); }
    };
    if (a.ac.state === 'suspended') a.ac.resume().then(go, go); else go();
  };
  P.speechDone = function () {
    if (this.speechBusy()) return;
    if (this.state === 'speaking' && !(this.last && this.last.streaming)) { var t = this.afterSpeech; this.afterSpeech = null; this.setState('idle', t); }
  };
  P.stopSpeech = function () {
    var sp = this.sp; sp.gen++; sp.q = []; sp.playing = null; clearTimeout(this.simT); this.simUntil = 0;
    if (this.src) { try { this.src.onended = null; this.src.stop(); } catch (e) { /* ignore */ } this.src = null; }
    if (this.state === 'speaking') this.setState('idle');
  };

  /* ---------------- animation loop: only while listening or speaking, and only when visible ---------------- */
  P.needsLoop = function () { var s = FORCED || this.state; return this.visible && !this.dead && (s === 'listening' || s === 'speaking' || this.lvl > 0.01); };
  P.loop = function () {
    var self = this;
    if (this.raf || !this.needsLoop()) return;
    var lastT = 0;
    function tick(t) {
      self.raf = 0;
      if (!self.needsLoop()) { self.orb.style.setProperty('--lvl', '0'); self.lvl = 0; return; }
      if (self.still && t - lastT < 90) { self.raf = requestAnimationFrame(tick); return; } /* reduced motion: about 10 updates a second, light only */
      lastT = t;
      var c0 = now(); self.frame(t); var dt = now() - c0;
      self.perf.frames++; self.perf.ms += dt;
      self.raf = requestAnimationFrame(tick);
    }
    this.raf = requestAnimationFrame(tick);
  };
  P.stopLoop = function () { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; };
  P.frame = function (t) {
    var s = FORCED || this.state, target = 0, bins = null, a = AE;
    if (s === 'listening' && this.rec && this.rec.an) { target = levelOf(this.rec.an, this.rec.td); this.rec.an.getByteFrequencyData(this.rec.fd); bins = this.rec.fd; }
    else if (s === 'speaking' && this.src && a && a.ac.state === 'running') { target = levelOf(a.an, a.td); a.an.getByteFrequencyData(a.fd); bins = a.fd; }
    else if (s === 'speaking' || s === 'listening') { /* forced, mock or timer playback: a soft synthetic voice */ var k = t / 1000; target = s === 'listening' && !FORCED ? 0.04 : 0.32 + 0.22 * Math.sin(k * 7.3) * Math.sin(k * 2.1) + 0.12 * Math.sin(k * 17); }
    target = Math.max(0, Math.min(1, target));
    this.lvl += (target - this.lvl) * (target > this.lvl ? 0.45 : 0.16);
    this.orb.style.setProperty('--lvl', this.lvl.toFixed(3));
    if (!this.still && this.g2) this.drawBars(t, bins);
  };
  P.drawBars = function (t, bins) {
    var g = this.g2, W = this.cv.width, c = W / 2, sc = W / 200, N = 64, lv = this.lvl;
    g.clearRect(0, 0, W, W);
    g.strokeStyle = this.accent(); g.lineCap = 'round'; g.lineWidth = 1.5 * sc;
    var rot = t / 9000;
    g.beginPath();
    for (var i = 0; i < N; i++) {
      var j = i < N / 2 ? i : N - 1 - i, b = bins ? (bins[2 + j * 2] || 0) / 255 : 0.5 + 0.5 * Math.sin(t / 180 + i * 0.7) * Math.sin(t / 410 + i * 0.31);
      var len = (1.2 + b * lv * 15) * sc, ang = rot + i / N * Math.PI * 2, r0 = 61 * sc;
      var cs = Math.cos(ang), sn = Math.sin(ang);
      g.moveTo(c + cs * r0, c + sn * r0); g.lineTo(c + cs * (r0 + len), c + sn * (r0 + len));
    }
    g.globalAlpha = 0.5 + lv * 0.5; g.stroke(); g.globalAlpha = 1;
  };

  P.destroy = function () {
    this.dead = true; this.gen++; clearInterval(this.wd); if (this.offConv) this.offConv(); if (this.offChat) { try { this.offChat(); } catch (e) { /* ignore */ } } if (this.stopWake) this.stopWake(); this.stopSpeech(); if (this.rec) this.stopListening(false); this.stopLoop();
    clearTimeout(this.sayT);
    this.on.forEach(function (x) { x[0].removeEventListener(x[1], x[2], x[3]); }); this.on = [];
    try { this.io && this.io.disconnect(); this.mo && this.mo.disconnect(); this.ro && this.ro.disconnect(); } catch (e) { /* ignore */ }
    try { if (this.mq) this.mq.removeEventListener ? this.mq.removeEventListener('change', this.mqf) : this.mq.removeListener(this.mqf); } catch (e) { /* ignore */ }
    var i = INST.indexOf(this); if (i >= 0) INST.splice(i, 1);
  };

  /* ---------------- dev panel (?jarvisdev=1 only) ---------------- */
  function devPanel() {
    return '<div class="hg-jv-dev" data-jv-dev><div>dev: force state ' +
      ['idle', 'listening', 'thinking', 'speaking', 'waking', 'offline'].map(function (s) { return '<button type="button" data-force="' + s + '">' + s + '</button>'; }).join('') +
      '<button type="button" data-force="">live</button></div>' +
      '<label><input type="checkbox" data-mock' + (MOCK ? ' checked' : '') + '> mock services</label>' +
      '<label><input type="checkbox" data-muteout checked disabled> audio output muted</label>' +
      '<label>STT file <input type="file" accept="audio/*" data-sttfile></label> <span data-perf></span></div>';
  }
  function wireDev(o, bind) {
    var d = o.$('[data-jv-dev]'); if (!d) return;
    bind(d, 'click', function (e) { var b = e.target.closest('[data-force]'); if (b) API.force(b.getAttribute('data-force') || null); });
    bind(d.querySelector('[data-mock]'), 'change', function (e) { API.mock(e.target.checked); });
    bind(d.querySelector('[data-sttfile]'), 'change', function (e) { var f = e.target.files && e.target.files[0]; if (f) o.transcribe(f); });
  }

  /* ---------------- public API ---------------- */
  /* opts: { size: 'normal' | 'large' | 'small' | <px>, inChat: true on the chat page (hides "Open in chat") } */
  function mount(el, ctx, opts) {
    if (!el) return null;
    for (var i = 0; i < INST.length; i++) if (INST[i].el === el) return INST[i];
    var o = new Orb(el, ctx, opts); INST.push(o); return o;
  }
  var API = {
    mount: mount,
    unmount: function (el) { INST.slice().forEach(function (o) { if (el ? o.el === el : !(o.el.closest && o.el.closest('#home'))) o.destroy(); }); },
    instances: INST,
    force: function (s) {
      FORCED = s || null;
      INST.forEach(function (o) { o.el.setAttribute('data-state', FORCED || o.state); if (FORCED) o.status(o.defaultStatus(FORCED) + (DEV ? ' (forced)' : '')); else o.setState(o.state); o.loop(); });
    },
    mock: function (on) { MOCK = on !== false; return MOCK; },
    ask: function (text) { var o = INST[0]; if (o) o.heard(String(text)); },
    sttFile: function (blob) { var o = INST[0]; if (o) return o.transcribe(blob); },
    setOutputMuted: function (m) { OUT_MUTED = m !== false; ss('hg.jarvis.muteOut', OUT_MUTED ? '1' : null); if (AE) AE.out.gain.value = OUT_MUTED ? 0 : 1; return OUT_MUTED; },
    perf: function () { return INST.map(function (o) { return { state: o.state, frames: o.perf.frames, avgFrameMs: o.perf.frames ? +(o.perf.ms / o.perf.frames).toFixed(3) : 0, looping: !!o.raf, visible: o.visible, still: o.still }; }); },
    /* test hook: pretend the app reported gaming (held for 20 s, until the next /api/ai/status check) */
    _simGaming: function (g) { INST.forEach(function (o) { o.gaming = g || null; o.gamingAt = Date.now(); o.userWokeAt = 0; o.refreshAvail(true); }); },
    _isLog: isLog, _logOf: logOf, _summary: logSummary,
    get mocked() { return MOCK; }, get outputMuted() { return OUT_MUTED; }
  };
  API.view = {
    title: NAME, icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/></svg>',
    render: function (box, ctx) { API.view._el = box; mount(box, ctx); },
    destroy: function () { if (API.view._el) API.unmount(API.view._el); API.view._el = null; }
  };
  window.HGJarvis = API;
  if (DEV) setInterval(function () { INST.forEach(function (o) { var p = o.el.querySelector('[data-perf]'); if (p) { var x = API.perf()[INST.indexOf(o)]; p.textContent = 'frames ' + x.frames + ', avg ' + x.avgFrameMs + ' ms, loop ' + (x.looping ? 'on' : 'off'); } }); }, 1000);
})();
