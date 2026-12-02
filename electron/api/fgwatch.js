// Built by Hari - MIT License
'use strict';
// Event-driven foreground/fullscreen detection (replaces the old "compile C# and run PowerShell every 4 s"). The helper (fgwatch/FgWatch.cs) is
// compiled ONCE with the .NET Framework compiler that ships with Windows, cached by source hash in <cacheDir>, and then runs as one small
// resident process that prints a line only when the foreground window / fullscreen state changes (SetWinEventHook + SHQueryUserNotificationState).
// It is started on the first detect() request and stopped after IDLE_MS without one, so nothing runs while nobody asks.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

// csc cannot read inside app.asar: the packaged build unpacks electron/api/fgwatch (asarUnpack in electron-builder.yml)
const SRC = path.join(__dirname, 'fgwatch', 'FgWatch.cs').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const IDLE_MS = 2 * 60 * 1000;
const csc = () => path.join(process.env.WINDIR || 'C:/Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');

/** Path of the compiled helper, compiling only when the cached copy for this exact source is missing. Returns null when it cannot be built. */
function ensureHelper(cacheDir, { exec = execFile, compiler = csc(), src = SRC } = {}) {
  return new Promise((resolve) => {
    let text; try { text = fs.readFileSync(src); } catch { return resolve(null); }
    const exe = path.join(cacheDir, 'pcm-fgwatch-' + crypto.createHash('sha256').update(text).digest('hex').slice(0, 10) + '.exe');
    if (fs.existsSync(exe)) return resolve(exe);          // compiled before: never again
    fs.mkdirSync(cacheDir, { recursive: true });
    exec(compiler, ['/nologo', '/optimize+', '/target:exe', '/platform:anycpu', '/out:' + exe, src], { windowsHide: true, timeout: 60000 }, (err) => resolve(err || !fs.existsSync(exe) ? null : exe));
  });
}

/** Parses the helper's output lines into the latest state. Pure. */
function parseLine(line) {
  try { const j = JSON.parse(line); return { name: String(j.name || ''), fullscreen: !!j.fullscreen, quns: Number(j.quns) || 0 }; } catch { return null; }
}

function createWatcher({ cacheDir, spawnFn = spawn, ensure = ensureHelper, idleMs = IDLE_MS } = {}) {
  let child = null, starting = null, fg = null, idle = null;
  const touch = () => { if (idle) clearTimeout(idle); idle = setTimeout(stop, idleMs); if (idle.unref) idle.unref(); };
  function stop() { if (idle) clearTimeout(idle); idle = null; if (child) { try { child.kill(); } catch { /* gone */ } } child = null; starting = null; fg = null; }
  async function start() {
    const exe = await ensure(cacheDir);
    if (!exe) return false;
    const c = spawnFn(exe, [], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    child = c; let buf = '';
    c.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const s = parseLine(buf.slice(0, i).trim()); buf = buf.slice(i + 1); if (s) fg = s; } });
    c.on('exit', () => { if (child === c) { child = null; starting = null; } });
    return true;
  }
  /** Latest foreground state, starting the helper on first use. null while it has not reported yet or cannot run. */
  async function current() {
    touch();
    if (!child && !starting) starting = start();
    await starting;
    if (child && !fg) await new Promise((r) => setTimeout(r, 400));   // first report is printed right at start
    return fg ? { name: fg.name, fullscreen: fg.fullscreen, quns: fg.quns } : null;
  }
  return { current, stop, running: () => !!child };
}

module.exports = { ensureHelper, parseLine, createWatcher, SRC };
