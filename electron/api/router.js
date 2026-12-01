// Built by Hari - MIT License
'use strict';
// The page's /api/* surface, served in-process (no TCP port). See docs/ENDPOINTS.md for the full inventory.
// Ported: the routes the Home / dashboard / guides / launch pad views need. Every other known route answers
// 501 { ok:false, notPorted:true } so the page degrades instead of breaking; unknown routes answer 404.
// Route modules load on first use, not at startup (RAM): a Proxy that requires the file on first property access.
const lazy = (file) => { let m = null; return new Proxy({}, { get: (_t, k) => (m || (m = require(file)))[k] }); };
const platform = require('../platform');
const settings = require('../settings');
const telemetry = require('./telemetry');
const history = lazy('./history');
const journal = lazy('./journal');
const projects = lazy('./projects');
const updates = lazy('./updates');
const cleanup = require('./cleanup');
const storage = lazy('./storage');
const codestats = lazy('./codestats');
const energy = lazy('./energy');
const games = lazy('./games');
const report = lazy('./report');
const hariai = lazy('./hariai');
const gamemode = require('./gamemode');
const stats = require('./stats');
const username = require('./username');
const sensorSetup = lazy('./sensor-setup');
const ready = lazy('./ready');
const icons = lazy('./icons');
const clips = lazy('./clips');
const netstats = lazy('./netstats');
const bench = lazy('./bench');
const crashlog = lazy('./crashlog');
const help = lazy('./help');
const setupbyhari = lazy('./setupbyhari');
const fs = require('fs');
const path = require('path');
const createRunner = (...a) => require('../../fixes/runner').createRunner(...a);

const VERSION = require('../../package.json').version;

// nothing is left only in the legacy PowerShell server; the AI / life / brain / inbox / voice routes answer through hariai.js
const NOT_PORTED_GET = new Set();
const NOT_PORTED_POST = new Set();

// every action id the page may ask about (same list as the old Get-HGActionList); unported ones report available:false
const ACTION_IDS = ['game-mode', 'game-mode-engage', 'stop-ai', 'start-ai-chat', 'start-ai-studio', 'start-voice-studio', 'recenter-gift', 'fit-wallpaper', 'flush-dns', 'restart-explorer',
  'open-reliability', 'open-eventviewer', 'open-devmgr', 'open-storage', 'open-update', 'open-display', 'open-sound', 'open-background', 'open-diskcleanup', 'test-internet', 'benchmark',
  'widget-on', 'widget-off', 'repair', 'rename-app', 'rename-shortcut', 'set-icon', 'fan-profile', 'launch-game', 'open-clip', 'reveal-clip', 'pair-phone', 'forget-phones', 'game-mode-restore'];

// Fix catalog (fixes/): requests carry fix ids only. Preview is -WhatIf; run asks for ONE admin prompt for all admin fixes. Triggers in fixes/catalog.json
// are the real health-check ids (startup, powerplan, internet, reboot, disk-<letter>, ev-*, ...).
let fixRunner = null;
const fixes = () => {
  if (fixRunner) return fixRunner;
  const ud = platform.userData();
  fixRunner = createRunner({
    scriptDir: path.join(__dirname, '..', '..', 'fixes', 'ps').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep),   // PowerShell needs real files
    backupRoot: path.join(ud, 'fix-backups'), logFile: path.join(ud, 'logs', 'actions.log'),
    detect: async (n) => n === 'hariai-installed' && fs.existsSync(path.join(platform.devDir(), 'AI')),
  });
  return fixRunner;
};
const trustedStore = () => require('./trusted-store').defaultStore();
const setupLimit = require('./prompt-limit').createLimiter();   // admin/setup raises a UAC prompt: one attempt per 30 s, 5 per hour (security review 10, M1)
const ID_RE = /^[a-z0-9-]{1,40}$/;
const noEngine = () => ({ ok: false, message: 'Game Mode is not ready yet.', code: 503 });
const gm = () => gamemode.engine();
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

const healthCached = () => (childCache.get('health') || {}).v || null;

async function handle(method, ep, query, body) {
  if (method === 'GET') {
    switch (ep) {
      case 'ping': return { ok: true };
      case 'status': return { ok: true, version: VERSION, buildDate: null, ...(await platform.systemStatus()) };
      case 'sensors': return platform.readSensors();
      case 'sensors/setup': return sensorSetup.defaults().status();   // the home card: offer / progress / result / installed
      case 'apps': return platform.resolveApps();
      case 'actions': { const av = { ...platform.actionAvailability(), 'launch-game': !!games.readList(), ...(gm() ? { 'game-mode-engage': true, 'game-mode-restore': true } : {}), 'open-clip': true, 'reveal-clip': true }; return ACTION_IDS.map((id) => ({ id, available: !!av[id] })); }
      case 'settings': return { ok: true, settings: settings.load() };
      case 'sessions': return telemetry.sessions();
      case 'records': return telemetry.records();
      case 'crashes': { const r = telemetry.crashes(query); if (query.get('id') || r.code) return r; const ev = await crashlog.summary(); return { ...r, counts: ev.counts, events: ev.items, days: ev.days }; }
      case 'netlog': return { ok: true, nonLocal: 0, counts: {}, recentNonLocal: [] };   // the shell makes no outbound requests of its own yet
      case 'health': return child('health', 60000, 90000);
      case 'components': return child('components', 15000, 30000);
      case 'history': return history.history(query);
      case 'journal': return journal.journal();
      case 'projects': return projects.projects();
      case 'updates': return updates.updates();
      case 'cleanup': return cleanup.cleanup();
      case 'storage': return storage.storage(query);
      case 'codestats': return codestats.codestats();
      case 'energy': return energy.energy(query);
      case 'games': return games.games();
      case 'home': return stats.stats({ gameMode: gm() ? gm().status() : { ok: true, active: false }, name: username.displayName(settings.load().ui['ui.greetName']) });
      case 'gamemode': return gm() ? gm().status() : noEngine();
      case 'ready': return ready.ready();
      case 'admin/status': return { ok: true, ...trustedStore().status() };   // is the admin-owned copy of the admin scripts installed and current
      case 'fixes': return { ok: true, fixes: await fixes().list({ triggers: String(query.get('triggers') || '').split(',').filter(Boolean) }) };
      case 'icons': return icons.icons();
      case 'clips': return clips.list();
      case 'netstats': return netstats.netstats();
      case 'bench/status': return bench.status();
      case 'help': return help.info({ version: VERSION, health: healthCached() });
      case 'setupbyhari': return setupbyhari.info();
      default: break;
    }
    if (ep.startsWith('game-art/')) return games.gameArt(ep.slice(9));
    if (hariai.isHariAi(ep)) return hariai.card();
    if (NOT_PORTED_GET.has(ep)) return notPorted();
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
        if (id === 'launch-game') return games.launchGame(body);
        if (id === 'game-mode-engage') return gm() ? gm().engage({ browsers: body && body.browsers, remember: !!(body && body.remember), dryRun: !!(body && body.dryRun) }) : noEngine();
        if (id === 'game-mode-restore') return gm() ? gm().restore({ dryRun: !!(body && body.dryRun) }) : noEngine();
        if (id === 'open-clip') return clips.act('open', body && body.clip);
        if (id === 'reveal-clip') return clips.act('reveal', body && body.clip);
        return (await platform.runAction(id, body)) || notPorted();
      }
      case 'launch-project': return projects.launchProject(body && body.id);
      case 'cleanup/empty-recycle': return cleanup.emptyRecycle();
      case 'gamemode': {
        if (!gm()) return noEngine();
        if (!body || typeof body.active !== 'boolean') return { ok: false, message: 'Say active: true or false.', code: 400 };
        return gm().set(body.active, { browsers: body.browsers, remember: !!body.remember, dryRun: !!body.dryRun });
      }
      case 'ready/fix': return ready.fix(body && body.id);
      case 'sensors/setup': return sensorSetup.defaults().act(body && body.action);   // the button: install | remove | dismiss. ONE UAC prompt for install/remove, started by this click only
      case 'admin/setup': { const lim = setupLimit(); if (!lim.ok) return { ...lim, message: 'The admin setup was just asked for. Wait ' + lim.retryAfterSec + ' seconds before trying again.' }; return trustedStore().setup(); }   // ONE UAC prompt: install/refresh ProgramData\PCManager\trusted. Explicit user action only
      case 'fixes/preview': return fixes().preview(Array.isArray(body && body.ids) ? body.ids : []);
      case 'fixes/run': return fixes().run(Array.isArray(body && body.ids) ? body.ids : [], (body && body.params) || {});
      case 'fixes/undo': return fixes().undo(body && body.runId, Array.isArray(body && body.ids) ? body.ids : undefined);
      case 'help/ask': return help.ask(body, { stats: await stats.stats().catch(() => null), health: healthCached() });
      case 'setupbyhari/unlock': return setupbyhari.unlock(body);
      case 'report': {
        const [h, j] = await Promise.all([child('health', 60000, 90000), journal.journal()]);
        const r = await report.build({ health: h, journal: j });
        report.reveal(r.zip);
        return { ok: true, zip: r.zip, message: 'Report saved on your Desktop.' };
      }
      default: break;
    }
    if (hariai.isHariAi(ep)) return hariai.card();
    if (NOT_PORTED_POST.has(ep)) return notPorted();
  }
  return { ok: false, message: 'Not found', code: 404 };
}

const tokenEq = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && require('crypto').timingSafeEqual(x, y); };

// Entry point used by the protocol handler. Returns { status, json }.
async function route({ method, url, token, headerToken, bodyText }) {
  const u = new URL(url);
  const ep = u.pathname.replace(/^\/api\//, '');
  if (!token || !tokenEq(headerToken, token)) return { status: 403, json: { ok: false, message: 'Forbidden' } };
  let body = null;
  if (method === 'POST') {
    if (bodyText && bodyText.length > 6000000) return { status: 400, json: { ok: false, message: 'Bad request' } };
    try { body = bodyText ? JSON.parse(bodyText) : null; } catch { return { status: 400, json: { ok: false, message: 'Bad request' } }; }
  } else if (method !== 'GET') return { status: 405, json: { ok: false, message: 'Method not allowed' } };
  try {
    const r = await handle(method, ep, u.searchParams, body);
    if (r && r.raw) return { status: r.status, raw: r.raw, type: r.type };
    if (r && r.status && r.json) return { status: r.status, json: r.json };
    if (r && !Array.isArray(r) && typeof r === 'object' && typeof r.code === 'number') { const { code, ...rest } = r; return { status: code, json: rest }; }
    return { status: 200, json: r };
  } catch {
    return { status: 500, json: { ok: false, message: 'Something went wrong.' } };
  }
}

module.exports = { route, handle, ACTION_IDS };
