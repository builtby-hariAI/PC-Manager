// Built by Hari - MIT License
'use strict';
// The page's /api/* surface, served in-process (no TCP port). See docs/ENDPOINTS.md for the full inventory.
// Ported: the routes the Home / dashboard / guides / launch pad views need. Every other known route answers
// 501 { ok:false, notPorted:true } so the page degrades instead of breaking; unknown routes answer 404.
const platform = require('../platform');
const settings = require('../settings');
const telemetry = require('./telemetry');

const VERSION = require('../../package.json').version;

const NOT_PORTED_GET = new Set(['history', 'journal', 'projects', 'updates', 'cleanup', 'icons', 'bench/status', 'storage', 'codestats', 'energy', 'games',
  'ai/status', 'ai/memory/today', 'life/today', 'life/version', 'life/range', 'life/log', 'life/car', 'life/money', 'life/weekly/latest', 'life/imports', 'life/imports/plan',
  'brain/version', 'brain/tree', 'brain/recent', 'brain/search', 'brain/note', 'voice/status', 'inbox/list', 'inbox/folder', 'clips', 'ready']);
const NOT_PORTED_POST = new Set(['report', 'launch-project']);
const NOT_PORTED_PREFIX = ['ai/', 'life/', 'inbox/', 'brain/', 'voice/', 'vision/', 'ready/'];

// every action id the page may ask about (same list as the old Get-HGActionList); unported ones report available:false
const ACTION_IDS = ['game-mode', 'game-mode-engage', 'stop-ai', 'start-ai-chat', 'start-ai-studio', 'start-voice-studio', 'recenter-gift', 'fit-wallpaper', 'flush-dns', 'restart-explorer',
  'open-reliability', 'open-eventviewer', 'open-devmgr', 'open-storage', 'open-update', 'open-display', 'open-sound', 'open-background', 'open-diskcleanup', 'test-internet', 'benchmark',
  'widget-on', 'widget-off', 'repair', 'rename-app', 'rename-shortcut', 'set-icon', 'fan-profile', 'launch-game', 'open-clip', 'reveal-clip', 'pair-phone', 'forget-phones'];

const ID_RE = /^[a-z0-9-]{1,40}$/;
const notPorted = () => ({ ok: false, notPorted: true, message: 'This part is not in the new app yet.', code: 501 });

// health / components: the existing PowerShell checks, in a short-lived child, answered from a small in-memory cache
const childCache = new Map();
async function child(what, freshMs, timeoutMs) {
  const e = childCache.get(what);
  if (e && Date.now() - e.t < freshMs) return e.v;
  if (e && e.p) return e.v || e.p;
  const rec = e || { t: 0, v: null, p: null };
  childCache.set(what, rec);
  rec.p = platform.runChild(what, timeoutMs).then((v) => { if (v && v.ok !== false) { rec.v = v; rec.t = Date.now(); } return v; }).finally(() => { rec.p = null; });
  return rec.v || rec.p;
}

async function handle(method, ep, query, body) {
  if (method === 'GET') {
    switch (ep) {
      case 'ping': return { ok: true };
      case 'status': return { ok: true, version: VERSION, buildDate: null, ...(await platform.systemStatus()) };
      case 'sensors': return platform.readSensors();
      case 'apps': return platform.resolveApps();
      case 'actions': { const av = platform.actionAvailability(); return ACTION_IDS.map((id) => ({ id, available: !!av[id] })); }
      case 'settings': return { ok: true, settings: settings.load() };
      case 'sessions': return telemetry.sessions();
      case 'records': return telemetry.records();
      case 'crashes': return telemetry.crashes(query);
      case 'netlog': return { ok: true, nonLocal: 0, counts: {}, recentNonLocal: [] };   // the shell makes no outbound requests of its own yet
      case 'health': return child('health', 60000, 90000);
      case 'components': return child('components', 15000, 30000);
      default: break;
    }
    if (NOT_PORTED_GET.has(ep) || ep.startsWith('game-art/') || NOT_PORTED_PREFIX.some((p) => ep.startsWith(p))) return notPorted();
  } else if (method === 'POST') {
    switch (ep) {
      case 'heartbeat': return { ok: true };
      case 'settings': return settings.patch(body);
      case 'launch': {
        const id = body && body.id;
        if (typeof id !== 'string' || !ID_RE.test(id)) return { ok: false, message: 'Bad id', code: 400 };
        return platform.launch(id);
      }
      case 'action': {
        const id = body && body.id;
        if (typeof id !== 'string' || !ID_RE.test(id)) return { ok: false, message: 'Bad id', code: 400 };
        return (await platform.runAction(id, body)) || notPorted();
      }
      default: break;
    }
    if (NOT_PORTED_POST.has(ep) || ['ask', 'ai', 'ready'].includes(ep) || ep === 'askai' || NOT_PORTED_PREFIX.some((p) => ep.startsWith(p))) return notPorted();
  }
  return { ok: false, message: 'Not found', code: 404 };
}

// Entry point used by the protocol handler. Returns { status, json }.
async function route({ method, url, token, headerToken, bodyText }) {
  const u = new URL(url);
  const ep = u.pathname.replace(/^\/api\//, '');
  if (!token || headerToken !== token) return { status: 403, json: { ok: false, message: 'Forbidden' } };
  let body = null;
  if (method === 'POST') {
    if (bodyText && bodyText.length > 6000000) return { status: 400, json: { ok: false, message: 'Bad request' } };
    try { body = bodyText ? JSON.parse(bodyText) : null; } catch { return { status: 400, json: { ok: false, message: 'Bad request' } }; }
  } else if (method !== 'GET') return { status: 405, json: { ok: false, message: 'Method not allowed' } };
  try {
    const r = await handle(method, ep, u.searchParams, body);
    if (r && !Array.isArray(r) && typeof r === 'object' && typeof r.code === 'number') { const { code, ...rest } = r; return { status: code, json: rest }; }
    return { status: 200, json: r };
  } catch {
    return { status: 500, json: { ok: false, message: 'Something went wrong.' } };
  }
}

module.exports = { route, handle };
