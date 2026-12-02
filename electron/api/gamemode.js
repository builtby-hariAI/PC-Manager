// Built by Hari - MIT License
'use strict';
// Game Mode engine. What it does (Hari's answers, plan section 11):
//   turns OFF   local AI (Ollama models unloaded through its API, HariAI voice stopped through the local-api discovery),
//               browsers (Brave, Chrome, Edge, Firefox: asked ONCE with the list, the answer is remembered),
//               Windows extras (pause Windows Update for the session, notifications off, high-performance power plan)
//   LEAVES      launchers and chat apps alone (Steam, Epic, Discord, Spotify...). Only the four browsers are ever touched: the
//               close list is a fixed allow-list, never "everything that is not on a keep list".
//   Game Mode off restores all of it (power plan, notifications, updates, AI models and voice, the browsers that were closed).
// Every outside effect goes through an injectable dependency, so the tests run with fakes (no real process is ever closed).
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const BROWSERS = [
  { id: 'brave', label: 'Brave', exe: 'brave.exe' },
  { id: 'chrome', label: 'Chrome', exe: 'chrome.exe' },
  { id: 'edge', label: 'Edge', exe: 'msedge.exe' },
  { id: 'firefox', label: 'Firefox', exe: 'firefox.exe' },
];
// launchers and chat apps stay (also documented here so nobody adds them to the close list)
const STAYS = ['steam', 'epicgameslauncher', 'battle.net', 'riotclientservices', 'ubisoftconnect', 'eadesktop', 'discord', 'spotify', 'slack', 'teams', 'whatsapp', 'telegram'];

// ---------- default (real) dependencies, only used when the app runs; tests pass fakes ----------
function httpJson(method, ep, urlPath, body, ms = 3000) {
  if (!ep) return Promise.reject(new Error('refused: Ollama host is not this PC'));
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: ep.host, port: ep.port, path: urlPath, method, timeout: ms, headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} }, (res) => {
      const ch = []; res.on('data', (c) => ch.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(ch).toString('utf8') || 'null')); } catch { resolve(null); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
const ollamaPort = () => require('./ollama-host').resolve();   // { host, port } on this PC, or null (a remote host is refused); shared with ready.js
const realOllama = {
  async ps() { try { const r = await httpJson('GET', ollamaPort(), '/api/ps'); return ((r && r.models) || []).map((m) => String(m.name || m.model)).filter(Boolean); } catch { return null; } },   // null = Ollama is not running
  async unload(model) { try { await httpJson('POST', ollamaPort(), '/api/generate', { model, keep_alive: 0 }, 8000); return true; } catch { return false; } },
  async load(model) { try { await httpJson('POST', ollamaPort(), '/api/generate', { model, keep_alive: '10m' }, 60000); return true; } catch { return false; } },
};

function kit() { try { return require('../../vendor/hari-app-kit/packages/local-api-base'); } catch { return null; } }
const realHariAi = {
  // HariAI answers on its own local API (found through the discovery file). Not running = nothing to stop.
  async voice(active) {
    const k = kit(); if (!k || !k.findApp('hariai')) return 'absent';
    try { await k.call('hariai', 'voice', { method: 'POST', body: { active }, timeout: 4000 }); return 'ok'; } catch { return 'failed'; }
  },
};

function realListProcesses() {
  return new Promise((resolve) => {
    execFile(path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'tasklist.exe'), ['/fo', 'csv', '/nh'], { timeout: 8000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve([]);
      resolve(String(out).split(/\r?\n/).map((l) => /^"([^"]+)","(\d+)"/.exec(l)).filter(Boolean).map((m) => ({ name: m[1], pid: +m[2] })));
    });
  });
}
// Graceful close (WM_CLOSE, no /F): browsers save their tabs and offer them back at the next start.
function realCloseBrowser(exe) {
  return new Promise((resolve) => execFile(path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'taskkill.exe'), ['/im', exe], { timeout: 8000, windowsHide: true }, () => resolve()));
}
function browserPath(id, env = process.env) {
  const pf = env.ProgramFiles || 'C:\\Program Files', pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', la = env.LOCALAPPDATA || '';
  const c = {
    brave: [path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), path.join(la, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')],
    chrome: [path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(la, 'Google', 'Chrome', 'Application', 'chrome.exe')],
    edge: [path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')],
    firefox: [path.join(pf, 'Mozilla Firefox', 'firefox.exe'), path.join(pf86, 'Mozilla Firefox', 'firefox.exe')],
  }[id] || [];
  return c.find((p) => fs.existsSync(p)) || null;
}
const CHROMIUM = new Set(['chrome', 'edge', 'brave']);   // keep a process alive in the background after the last window closes
function realLaunch(file, args = []) { const c = spawn(file, args, { detached: true, stdio: 'ignore' }); c.on('error', () => {}); c.unref(); }

// The PowerShell part (GameModeExtras.ps1) NEVER elevates and never writes HKLM. The one admin step (Windows Update pause/resume) is run by the app through
// gm-elevate.js: it elevates only gm-run.ps1 from the admin-owned ProgramData\PCManager\trusted folder (trusted-store.js), which runs the pinned GameModeUpdates.ps1. The values to put back live in an admin-owned
// file; gamemode-state.json (user-writable) only carries a marker that the pause was made.
function extrasFlow({ runPs, elevateUpdates, readState, writeState }) {
  return async (action, opts = {}) => {
    const { dryRun = false, allowElevate = false, skipUpdates = false, stateFile } = opts;
    const clearUpdatesMarker = () => { const s = readState(stateFile); if (s && s.updates) { delete s.updates; writeState(stateFile, s); } };
    let resumed = false;
    if (action === 'Restore' && !dryRun && allowElevate) {
      const s = readState(stateFile);
      if (s && s.updates) {
        const r = await elevateUpdates('Resume');
        if (r && r.ok) { clearUpdatesMarker(); resumed = true; }
      }
    }
    const res = await runPs(action, { dryRun, skipUpdates, stateFile });
    if (!res || !res.steps) return res;
    if (resumed) res.steps.windowsUpdate = { status: 'done', detail: 'Windows Update resumed.' };
    if (action === 'Engage' && !dryRun && allowElevate && !skipUpdates && res.steps.windowsUpdate && res.steps.windowsUpdate.status === 'needs-admin') {
      const r = await elevateUpdates('Pause');
      if (r && r.ok) {
        const s = readState(stateFile) || {}; s.updates = { adminHeld: true }; writeState(stateFile, s);
        res.steps.windowsUpdate = { status: 'done', detail: 'Windows Update paused for up to 12 hours (undone when Game Mode ends).' };
      } else res.steps.windowsUpdate = r && r.needsSetup
        ? { status: 'needs-setup', detail: 'Windows Update was not paused: the one-time admin setup is needed first (Settings, Admin setup).' }
        : r && r.rateLimited ? { status: 'skipped', detail: 'Windows Update was not changed: an admin prompt was shown a moment ago.' }
        : { status: 'declined', detail: 'Permission was not given.' };
    }
    return res;
  };
}
function realExtras(scriptDir, deps = {}) {
  const ps1 = path.join(scriptDir, 'GameModeExtras.ps1');
  const runPs = (action, { dryRun = false, skipUpdates = false, stateFile } = {}) => new Promise((resolve) => {
    if (!fs.existsSync(ps1)) return resolve({ ok: false, steps: {}, error: 'GameModeExtras.ps1 missing' });
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Action', action, '-StateFile', stateFile];
    if (dryRun) args.push('-DryRun'); if (skipUpdates) args.push('-SkipUpdates');
    execFile(path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args, { timeout: 120000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, out) => {
      const line = String(out || '').split(/\r?\n/).filter((l) => l.trim().startsWith('{')).pop();
      try { resolve(JSON.parse(line)); } catch { resolve({ ok: false, steps: {}, error: err ? 'The Windows part did not finish.' : 'No answer.' }); }
    });
  });
  return extrasFlow({
    runPs,
    elevateUpdates: deps.elevateUpdates || require('./gm-elevate').createElevator(scriptDir),
    readState: (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } },
    writeState: (f, s) => fs.writeFileSync(f, JSON.stringify(s, null, 2)),
  });
}

// ---------- the engine ----------
function create(deps = {}) {
  const d = {
    stateDir: deps.stateDir || os.tmpdir(),
    settings: deps.settings || { get: () => ({}), set: () => {} },     // get(): ui settings object, set(patch)
    ollama: deps.ollama || realOllama,
    hariai: deps.hariai || realHariAi,
    listProcesses: deps.listProcesses || realListProcesses,
    closeBrowser: deps.closeBrowser || realCloseBrowser,
    browserPath: deps.browserPath || browserPath,
    launch: deps.launch || realLaunch,
    extras: deps.extras || (() => Promise.resolve({ ok: false, steps: {}, error: 'not available' })),
    confirmBrowsers: deps.confirmBrowsers || null,   // async ({ browsers:[{id,label,count}] }) -> { close:boolean, remember:boolean } | null
    sleep: deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))),
    now: deps.now || (() => new Date()),
    log: deps.log || (() => {}),
    onChange: deps.onChange || (() => {}),
  };
  const stateFile = path.join(d.stateDir, 'gamemode-engine.json');          // what the engine changed (survives a restart)
  const extrasState = path.join(d.stateDir, 'gamemode-state.json');         // what the PowerShell part changed
  let busy = null;

  const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return null; } };
  const writeState = (s) => { fs.mkdirSync(d.stateDir, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s, null, 2)); };
  const clearState = () => { try { fs.unlinkSync(stateFile); } catch { /* none */ } };
  const ui = () => (d.settings.get() || {});
  const choice = () => { const v = ui()['ui.gm.browsers']; return v === 'close' || v === 'keep' ? v : 'ask'; };

  async function runningBrowsers() {
    const procs = await d.listProcesses();
    const out = [];
    for (const b of BROWSERS) {
      const n = procs.filter((p) => String(p.name).toLowerCase() === b.exe).length;
      if (n) out.push({ id: b.id, label: b.label, exe: b.exe, count: n });
    }
    return out;
  }

  function status() {
    const s = readState();
    return { ok: true, active: !!(s && s.active), since: s ? s.since : null, ai: s ? s.ai : null, browsers: s ? s.browsers : null, windows: s ? s.windows : null, browserChoice: choice() };
  }

  // JOURNAL: the state file is written BEFORE the first change and updated after every step (each model unloaded, each browser closed, the Windows
  // extras), so a crash or kill in the middle still leaves exactly what was changed, and Restore can undo it. "partial" = engage did not finish.
  const journal = (res, extra = {}) => writeState({ active: true, partial: true, since: res.since, ai: { models: res.ai.models, voice: res.ai.voice }, browsers: { closed: [...res.browsers.closed] }, windows: res.windows && res.windows.steps, ...extra });

  async function engage(opts = {}) {
    if (busy) return { ok: false, message: 'Game Mode is already working on it.', busy: true };
    busy = (async () => {
      const cur = readState();
      if (cur && cur.active && !opts.dryRun) return { ok: true, already: true, ...status(), message: 'Game Mode is already on.' };
      const res = { ok: true, active: !opts.dryRun, dryRun: !!opts.dryRun, since: d.now().toISOString(), ai: { models: [], voice: 'absent' }, browsers: { closed: [], kept: [], needsChoice: null }, windows: null, stays: STAYS };
      if (!opts.dryRun) journal(res);   // intent recorded before anything changes
      // 1. AI
      const loaded = await d.ollama.ps();
      if (loaded === null) res.ai.ollama = 'not-running';
      else {
        res.ai.ollama = 'running';
        for (const m of loaded) { if (opts.dryRun || await d.ollama.unload(m)) { res.ai.models.push(m); if (!opts.dryRun) journal(res); } }
      }
      if (!opts.dryRun) { res.ai.voice = await d.hariai.voice(false); journal(res); }
      else res.ai.voice = 'would-stop';
      // 2. browsers: ask once, remember
      const open = await runningBrowsers();
      let pick = opts.browsers === 'close' || opts.browsers === 'keep' ? opts.browsers : choice();
      let remember = !!opts.remember;
      if (open.length && pick === 'ask' && d.confirmBrowsers && !opts.dryRun) {
        const a = await d.confirmBrowsers({ browsers: open });
        if (a) { pick = a.close ? 'close' : 'keep'; remember = !!a.remember; }
      }
      if (open.length) {
        if (pick === 'close') {
          if (opts.dryRun) res.browsers.closed = open.map((b) => b.id);
          else {
            for (const b of open) {
              res.browsers.closed.push(b.id); journal(res);   // written before the close: a crash during it still gets the browser reopened
              await d.closeBrowser(b.exe);
            }
            await d.sleep(opts.settleMs == null ? 2500 : opts.settleMs);
            const still = new Set((await runningBrowsers()).map((b) => b.id));
            // Chrome/Edge/Brave stay alive in the background after their windows close, so "still running" does not mean "not closed": they count as closed
            // (and are reopened by Restore). Any other browser that is still up (e.g. an unsaved prompt) is left alone, never forced.
            res.browsers.closed = res.browsers.closed.filter((id) => CHROMIUM.has(id) || !still.has(id));
            res.browsers.kept = [...still].filter((id) => !CHROMIUM.has(id));
          }
        } else if (pick === 'keep') res.browsers.kept = open.map((b) => b.id);
        else res.browsers.needsChoice = open.map(({ id, label, count }) => ({ id, label, count }));   // nobody to ask (e.g. a phone request): browsers stay open
        if (remember && !opts.dryRun && (pick === 'close' || pick === 'keep')) d.settings.set({ 'ui.gm.browsers': pick });
      }
      // 2b. Windows extras
      res.windows = await d.extras('Engage', { dryRun: !!opts.dryRun, allowElevate: ui()['ui.gm.elevate'] === true, skipUpdates: ui()['ui.gm.pauseUpdates'] === false, stateFile: extrasState });
      if (!opts.dryRun) {
        writeState({ active: true, since: res.since, ai: { models: res.ai.models, voice: res.ai.voice }, browsers: { closed: res.browsers.closed }, windows: res.windows && res.windows.steps });   // final: partial flag gone
        d.log('ENGAGE done');
        d.onChange(true);
      }
      res.message = summary(res);
      return res;
    })().finally(() => { busy = null; });
    return busy;
  }

  async function restore(opts = {}) {
    if (busy) return { ok: false, message: 'Game Mode is already working on it.', busy: true };
    busy = (async () => {
      const s = readState();
      const res = { ok: true, active: false, dryRun: !!opts.dryRun, restored: { power: null, ai: [], voice: null, browsers: [] }, windows: null };
      res.windows = await d.extras('Restore', { dryRun: !!opts.dryRun, allowElevate: ui()['ui.gm.elevate'] === true, stateFile: extrasState });
      if (s && s.active) {
        // What was NOT restored stays in the state (and Game Mode stays on) so a later Restore can try again; a step the user switched off
        // (reloadAI / reopenBrowsers = false) is intentionally dropped.
        const left = { models: [], voice: false, browsers: [] };
        if (ui()['ui.gm.reloadAI'] !== false) {
          for (const m of (s.ai && s.ai.models) || []) { if (opts.dryRun || await d.ollama.load(m)) res.restored.ai.push(m); else left.models.push(m); }
          if (s.ai && s.ai.voice === 'ok') {
            res.restored.voice = opts.dryRun ? 'would-start' : await d.hariai.voice(true);
            if (!opts.dryRun && res.restored.voice !== 'ok' && res.restored.voice !== 'started' && res.restored.voice !== true) left.voice = true;
          }
        }
        if (ui()['ui.gm.reopenBrowsers'] !== false) {
          for (const id of (s.browsers && s.browsers.closed) || []) {
            const p = d.browserPath(id);
            if (!p) { left.browsers.push(id); continue; }
            try { if (!opts.dryRun) d.launch(p, CHROMIUM.has(id) ? ['--restore-last-session'] : []); res.restored.browsers.push(id); } catch { left.browsers.push(id); }
          }
        }
        const incomplete = left.models.length || left.voice || left.browsers.length;
        if (!opts.dryRun) {
          if (incomplete) {
            writeState({ ...s, active: true, partial: true, ai: { models: left.models, voice: left.voice ? s.ai.voice : 'absent' }, browsers: { closed: left.browsers } });
            res.active = true; res.incomplete = { models: left.models, voice: left.voice, browsers: left.browsers };
            d.log('RESTORE incomplete: ' + JSON.stringify(res.incomplete));
          } else { clearState(); d.log('RESTORE done'); d.onChange(false); }
        }
      }
      res.message = s && s.active ? (res.incomplete ? 'Most things are back. A few could not be restored yet: press Restore again.' : 'Game Mode off. Everything is back the way it was.') : 'Game Mode was not on.';
      return res;
    })().finally(() => { busy = null; });
    return busy;
  }

  const isActive = () => !!(readState() || {}).active;
  async function set(active, opts) { return active ? engage(opts) : restore(opts); }
  return { engage, restore, status, set, isActive };
}

function summary(r) {
  const bits = [];
  if (r.ai.models.length) bits.push(`unloaded ${r.ai.models.length} AI model${r.ai.models.length === 1 ? '' : 's'}`);
  if (r.ai.voice === 'ok') bits.push('stopped voice');
  if (r.browsers.closed.length) bits.push(`closed ${r.browsers.closed.length} browser${r.browsers.closed.length === 1 ? '' : 's'}`);
  const w = (r.windows && r.windows.steps) || {};
  if (w.power && w.power.status === 'done') bits.push('High performance on');
  if (w.notifications && w.notifications.status === 'done') bits.push('notifications off');
  if (w.windowsUpdate && w.windowsUpdate.status === 'done') bits.push('Windows Update paused');
  const pre = r.dryRun ? 'Game Mode (preview, nothing changed)' : 'Game Mode on';
  return bits.length ? `${pre}: ${bits.join(', ')}.` : `${pre}.`;
}

// ---------- the app-wide instance ----------
let instance = null;
function setEngine(e) { instance = e; }
// Real engine for the running app. confirmBrowsers is the native "close these browsers?" dialog, set by main.js.
function init({ userData, payload, settings, confirmBrowsers, log, onChange }) {
  instance = create({ stateDir: userData, settings, confirmBrowsers, log, onChange, extras: realExtras(path.join(payload, 'GameMode')) });
  return instance;
}
const engine = () => instance;

module.exports = { create, init, engine, setEngine, BROWSERS, STAYS, realExtras, extrasFlow, browserPath, summary };
