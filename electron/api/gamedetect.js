// Built by Hari - MIT License
'use strict';
// Game start signal for GET /v1/game_detect (HariAI polls it to unload the AI by itself; full Game Mode still needs a click).
// A game counts as running when (1) a process from games.json matches a known game exe or install folder, or
// (2) the app in front covers a whole monitor (fullscreen) and is not the desktop, a browser or a video/chat app.
// detect() never returns a game title: { detected, reason, launcher? }. Only detectNamed() (used by the opt-in Tailscale share) adds one.
const path = require('path');
const { execFile } = require('child_process');
const games = require('./games');

const NOT_GAMES = new Set(['explorer.exe', 'shellexperiencehost.exe', 'searchhost.exe', 'applicationframehost.exe', 'lockapp.exe', 'brave.exe', 'chrome.exe', 'msedge.exe', 'firefox.exe',
  'vlc.exe', 'mpc-hc64.exe', 'mpv.exe', 'powerpnt.exe', 'teams.exe', 'zoom.exe', 'code.exe', 'electron.exe', 'pc manager.exe', 'hariai.exe', 'wmplayer.exe', 'movies & tv.exe', 'video.ui.exe']);

// Programs that START games but are not games: a launch entry such as "explorer.exe shell:AppsFolder\...!Minecraft" must never
// make explorer.exe (always running) count as a game, or every PC with that entry would look like it is gaming all the time.
const HOST_EXES = new Set(['explorer.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe', 'rundll32.exe', 'svchost.exe', 'conhost.exe', 'wscript.exe',
  'cscript.exe', 'mshta.exe', 'dllhost.exe', 'runtimebroker.exe', 'steam.exe', 'steamwebhelper.exe', 'epicgameslauncher.exe', 'eadesktop.exe',
  'origin.exe', 'battle.net.exe', 'galaxyclient.exe', 'ubisoftconnect.exe', 'upc.exe', 'xboxapp.exe', 'xboxpcapp.exe', 'gamingservices.exe',
  'minecraftlauncher.exe', 'riotclientservices.exe', 'java.exe', 'javaw.exe']);
const SYSTEM_DIR = /^[a-z]:\\(windows|program files( \(x86\))?|programdata)\\$/;

// exe names / install folders that games.json lists (fields are optional: the scanner mostly records launch URIs)
function knownGames(list) {
  const exes = new Map(), dirs = [], exeNames = new Map();
  for (const g of (list && list.games) || []) {
    const launcher = typeof g.launcher === 'string' ? g.launcher.toLowerCase() : 'game';
    const title = [g.name, g.title, g.displayName].find((x) => typeof x === 'string' && x.trim()) || null;
    const add = (x) => {
      if (typeof x !== 'string' || !/\.exe$/i.test(path.basename(x))) return;
      const n = path.basename(x).toLowerCase();
      if (HOST_EXES.has(n) || NOT_GAMES.has(n)) return;
      exes.set(n, launcher); exeNames.set(n, title);
    };
    add(g.exe); add(g.exeName); add(g.process); (Array.isArray(g.processes) ? g.processes : []).forEach(add);
    if (g.launch && g.launch.kind === 'exe') add(g.launch.exe);
    for (const k of ['installDir', 'installPath', 'path', 'dir']) {
      if (typeof g[k] !== 'string' || g[k].length <= 5) continue;
      const dir = g[k].replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase() + '\\';
      // never a drive root or a system folder itself (or the Windows folder at any depth): everything would "be" that game
      if (/^[a-z]:\\$/.test(dir) || SYSTEM_DIR.test(dir) || /^[a-z]:\\windows\\/.test(dir)) continue;
      dirs.push({ dir, launcher, title });
    }
  }
  return { exes, dirs, exeNames };
}

// pure: the part the tests drive. procs = [{name, path?}], fg = { name, fullscreen } | null
function decide({ procs = [], fg = null, list = null }) {
  const k = knownGames(list);
  for (const p of procs) {
    const n = String(p.name || '').toLowerCase();
    if (k.exes.has(n)) return { detected: true, reason: 'known-game', launcher: k.exes.get(n) };
    const pp = String(p.path || '').toLowerCase();
    if (pp) { const hit = k.dirs.find((x) => pp.startsWith(x.dir)); if (hit) return { detected: true, reason: 'known-game', launcher: hit.launcher }; }
  }
  if (fg && fg.fullscreen && !NOT_GAMES.has(String(fg.name || '').toLowerCase())) return { detected: true, reason: 'fullscreen' };
  return { detected: false, reason: null };
}

// pure: the title of the running game for the opt-in Tailscale share only (never for /v1/game_detect): the games.json title when known, else the foreground exe name. null when no game.
function nameFor({ procs = [], fg = null, list = null }) {
  const d = decide({ procs, fg, list });
  if (!d.detected) return null;
  const k = knownGames(list);
  if (d.reason === 'known-game') {
    for (const p of procs) {
      const n = String(p.name || '').toLowerCase();
      if (k.exes.has(n)) return k.exeNames.get(n) || n.replace(/\.exe$/, '');
      const pp = String(p.path || '').toLowerCase();
      const hit = pp && k.dirs.find((x) => pp.startsWith(x.dir));
      if (hit) return hit.title || n.replace(/\.exe$/, '');
    }
  }
  return String((fg && fg.name) || 'game').replace(/\.exe$/i, '') || 'game';
}

// ---- real inputs (Windows). The foreground/fullscreen part is EVENT-DRIVEN (fgwatch.js: SetWinEventHook + SHQueryUserNotificationState in a helper
// compiled once); no C# is compiled per request any more. Known games still come from a plain process list (nothing compiled), only when asked.
const fgwatch = require('./fgwatch');
let watcher = null;
function setCacheDir(dir) { watcher = fgwatch.createWatcher({ cacheDir: path.join(dir, 'bin') }); }
const PS_PROCS = 'ConvertTo-Json -Compress -Depth 3 @(Get-Process -EA SilentlyContinue|Where-Object{$_.Path}|ForEach-Object{@{name=$_.ProcessName+".exe";path=$_.Path}})';
function listProcs() {
  return new Promise((resolve) => {
    execFile(path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_PROCS],
      { timeout: 8000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
        if (err) return resolve([]);
        try { const j = JSON.parse(String(out).trim()); resolve(Array.isArray(j) ? j : j ? [j] : []); } catch { resolve([]); }
      });
  });
}
// The process list costs a PowerShell child (about a quarter of a second of CPU), so it is kept for PROC_TTL_MS and skipped
// entirely when games.json lists no exe or folder to match. The fullscreen part comes from the event-driven helper and stays fresh.
const PROC_TTL_MS = 15000;
let procCache = { t: 0, v: null, p: null };
function cachedProcs(now, list = listProcs) {
  if (procCache.v && now - procCache.t < PROC_TTL_MS) return Promise.resolve(procCache.v);
  if (procCache.p) return procCache.p;
  procCache.p = Promise.resolve(list()).then((v) => { procCache = { t: now, v, p: null }; return v; }, () => { procCache.p = null; return []; });
  return procCache.p;
}
async function realInputs({ list = null, now = Date.now() } = {}) {
  const k = knownGames(list);
  const needProcs = k.exes.size > 0 || k.dirs.length > 0;
  const [procs, fg] = await Promise.all([needProcs ? cachedProcs(now) : Promise.resolve([]), watcher ? watcher.current() : Promise.resolve(null)]);
  return { procs, fg };
}

// whole answer cached 4 s; the process list inside it at most once per PROC_TTL_MS (see cachedProcs)
let last = { t: 0, v: null, p: null, name: null };
function run({ inputs = realInputs, now = Date.now, list = games.readList(), ttlMs = 4000 } = {}) {
  if (last.v && now() - last.t < ttlMs) return Promise.resolve(last);
  if (last.p) return last.p;
  last.p = Promise.resolve(inputs({ list, now: now() })).then((i) => {
    const r = { ok: true, ...decide({ procs: i.procs, fg: i.fg, list }), checkedAt: new Date(now()).toISOString() };
    last = { t: now(), v: r, p: null, name: nameFor({ procs: i.procs, fg: i.fg, list }) };
    return last;
  }).catch(() => { last.p = null; return { v: { ok: true, detected: false, reason: null }, name: null }; });
  return last.p;
}
async function detect(o) { return (await run(o)).v; }
// same detection, plus the game title; only the opt-in Tailscale share uses this
async function detectNamed(o) { const r = await run(o); return { ...r.v, name: r.name }; }
const resetCache = () => { last = { t: 0, v: null, p: null, name: null }; procCache = { t: 0, v: null, p: null }; };

const stopWatcher = () => { if (watcher) watcher.stop(); };

// SHQueryUserNotificationState from the same helper (0 = unknown). The notifier asks only when a toast is due, so this does not keep the helper running.
async function notificationState() {
  try { const fg = watcher ? await watcher.current() : null; return fg && Number.isFinite(fg.quns) ? fg.quns : 0; } catch { return 0; }
}

module.exports = { detect, detectNamed, nameFor, decide, knownGames, resetCache, setCacheDir, stopWatcher, notificationState, NOT_GAMES, HOST_EXES, PROC_TTL_MS, cachedProcs, realInputs };
