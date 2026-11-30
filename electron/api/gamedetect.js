// Built by Hari - MIT License
'use strict';
// Game start signal for GET /v1/game_detect (HariAI polls it to unload the AI by itself; full Game Mode still needs a click).
// A game counts as running when (1) a process from games.json matches a known game exe or install folder, or
// (2) the app in front covers a whole monitor (fullscreen) and is not the desktop, a browser or a video/chat app.
// No game title leaves this module: the answer is { detected, reason, launcher? }.
const path = require('path');
const { execFile } = require('child_process');
const games = require('./games');

const NOT_GAMES = new Set(['explorer.exe', 'shellexperiencehost.exe', 'searchhost.exe', 'applicationframehost.exe', 'lockapp.exe', 'brave.exe', 'chrome.exe', 'msedge.exe', 'firefox.exe',
  'vlc.exe', 'mpc-hc64.exe', 'mpv.exe', 'powerpnt.exe', 'teams.exe', 'zoom.exe', 'code.exe', 'electron.exe', 'pc manager.exe', 'hariai.exe', 'wmplayer.exe', 'movies & tv.exe', 'video.ui.exe']);

// exe names / install folders that games.json lists (fields are optional: the scanner mostly records launch URIs)
function knownGames(list) {
  const exes = new Map(), dirs = [];
  for (const g of (list && list.games) || []) {
    const launcher = typeof g.launcher === 'string' ? g.launcher.toLowerCase() : 'game';
    const add = (x) => { if (typeof x === 'string' && /\.exe$/i.test(path.basename(x))) exes.set(path.basename(x).toLowerCase(), launcher); };
    add(g.exe); add(g.exeName); add(g.process); (Array.isArray(g.processes) ? g.processes : []).forEach(add);
    if (g.launch && g.launch.kind === 'exe') add(g.launch.exe);
    for (const k of ['installDir', 'installPath', 'path', 'dir']) if (typeof g[k] === 'string' && g[k].length > 5) dirs.push({ dir: g[k].replace(/[\\/]+$/, '').toLowerCase() + '\\', launcher });
  }
  return { exes, dirs };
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

// ---- real inputs (Windows). One short read-only PowerShell child: every process with a path, plus the foreground window.
const PS = [
  'Add-Type -TypeDefinition @"',
  'using System;using System.Runtime.InteropServices;',
  'public class FG{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern int GetWindowThreadProcessId(IntPtr h,out int p);',
  '[DllImport("user32.dll")]public static extern bool GetWindowRect(IntPtr h,out RECT r);[DllImport("user32.dll")]public static extern IntPtr MonitorFromWindow(IntPtr h,int f);',
  '[DllImport("user32.dll")]public static extern bool GetMonitorInfo(IntPtr m,ref MI i);',
  '[StructLayout(LayoutKind.Sequential)]public struct RECT{public int L,T,R,B;}[StructLayout(LayoutKind.Sequential)]public struct MI{public int cb;public RECT m;public RECT w;public int f;}}',
  '"@;',
  '$h=[FG]::GetForegroundWindow();$o=@{fg=$null;procs=@()};',
  'if($h -ne [IntPtr]::Zero){$pid2=0;[void][FG]::GetWindowThreadProcessId($h,[ref]$pid2);$r=New-Object FG+RECT;[void][FG]::GetWindowRect($h,[ref]$r);$mi=New-Object FG+MI;$mi.cb=[Runtime.InteropServices.Marshal]::SizeOf($mi);[void][FG]::GetMonitorInfo([FG]::MonitorFromWindow($h,2),[ref]$mi);',
  '$n="";try{$n=(Get-Process -Id $pid2 -EA Stop).ProcessName+".exe"}catch{};',
  '$o.fg=@{name=$n;fullscreen=($r.L -le $mi.m.L -and $r.T -le $mi.m.T -and $r.R -ge $mi.m.R -and $r.B -ge $mi.m.B)}};',
  '$o.procs=@(Get-Process -EA SilentlyContinue|Where-Object{$_.Path}|ForEach-Object{@{name=$_.ProcessName+".exe";path=$_.Path}});',
  'ConvertTo-Json -Compress -Depth 4 $o',
].join('');
function realInputs() {
  return new Promise((resolve) => {
    execFile(path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS],
      { timeout: 8000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
        if (err) return resolve({ procs: [], fg: null });
        try { const j = JSON.parse(String(out).trim()); resolve({ procs: Array.isArray(j.procs) ? j.procs : [], fg: j.fg || null }); } catch { resolve({ procs: [], fg: null }); }
      });
  });
}

// cached 4 s so a poller (HariAI every few seconds) costs at most one short child per 4 s
let last = { t: 0, v: null, p: null };
async function detect({ inputs = realInputs, now = Date.now, list = games.readList(), ttlMs = 4000 } = {}) {
  if (last.v && now() - last.t < ttlMs) return last.v;
  if (last.p) return last.p;
  last.p = Promise.resolve(inputs()).then((i) => {
    const r = { ok: true, ...decide({ procs: i.procs, fg: i.fg, list }), checkedAt: new Date(now()).toISOString() };
    last = { t: now(), v: r, p: null };
    return r;
  }).catch(() => { last.p = null; return { ok: true, detected: false, reason: null }; });
  return last.p;
}
const resetCache = () => { last = { t: 0, v: null, p: null }; };

module.exports = { detect, decide, knownGames, resetCache, NOT_GAMES };
