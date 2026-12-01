// Built by Hari - MIT License
'use strict';
// One-click actions on Windows. Fixed ids only (the request carries an id, never a command).
// Game Mode and the health check are the existing PowerShell scripts, run as short-lived child processes.
const fs = require('fs');
const net = require('net');
const dns = require('dns');
const path = require('path');
const { execFile, spawn } = require('child_process');
const paths = require('./paths');
const apps = require('./apps');

const WIN = process.env.WINDIR || 'C:/Windows';
const sys = (f) => path.join(WIN, 'System32', f);
const PS5 = sys('WindowsPowerShell/v1.0/powershell.exe');

const openUri = (u) => spawnDetached(apps.explorer, [u]);
function spawnDetached(file, args) { const c = spawn(file, args, { detached: true, stdio: 'ignore' }); c.on('error', () => {}); c.unref(); }

const OPEN = {
  'open-reliability': [() => spawnDetached(sys('perfmon.exe'), ['/rel']), 'Reliability Monitor'],
  'open-eventviewer': [() => spawnDetached(sys('eventvwr.msc'), []), 'Event Viewer'],
  'open-devmgr': [() => spawnDetached(sys('devmgmt.msc'), []), 'Device Manager'],
  'open-diskcleanup': [() => spawnDetached(sys('cleanmgr.exe'), []), 'Disk Cleanup'],
  'open-storage': [() => openUri('ms-settings:storagesense'), 'Storage settings'],
  'open-update': [() => openUri('ms-settings:windowsupdate'), 'Windows Update'],
  'open-display': [() => openUri('ms-settings:display'), 'Display settings'],
  'open-sound': [() => openUri('ms-settings:sound'), 'Sound settings'],
  'open-background': [() => openUri('ms-settings:personalization-background'), 'Background settings'],
};

function capture(file, args, ms) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: ms, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => resolve({ out: String(out || ''), exit: err ? (err.code || 1) : 0, timedOut: !!(err && err.killed) }));
  });
}
const lastJson = (txt) => { const l = txt.split(/\r?\n/).filter((x) => x.trim().startsWith('{')).pop(); try { return l ? JSON.parse(l) : null; } catch { return null; } };

async function gameModeEngage() {
  const ps1 = path.join(paths.gameModeDir(), 'GameMode.ps1');
  if (!fs.existsSync(ps1)) return { ok: false, message: 'Game Mode is not installed.' };
  const r = await capture(PS5, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Engage'], 90000);
  if (r.timedOut) return { ok: false, message: 'Game Mode took too long.' };
  const j = lastJson(r.out);
  if (r.exit === 2 || (j && j.needsSetup)) return { ok: false, needsSetup: true, message: 'Open Game Mode on the PC once to choose which apps to keep.' };
  if (!j) return { ok: false, message: 'Game Mode did not report back.' };
  const bits = [];
  if (j.closed) bits.push(`closed ${[].concat(j.closed).length} app(s)`);
  if (j.vramFreedMB) bits.push(`freed ${j.vramFreedMB} MB graphics memory`);
  if (j.ramFreedMB) bits.push(`freed ${j.ramFreedMB} MB RAM`);
  return { ok: !!j.ok, message: bits.length ? 'Game Mode on: ' + bits.join(', ') + '.' : 'Game Mode on.', result: j };
}

async function testInternet() {
  const net443 = await new Promise((resolve) => {
    const s = net.connect({ host: '1.1.1.1', port: 443 }); const d = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(3000, () => d(false)); s.once('connect', () => d(true)); s.once('error', () => d(false));
  });
  const dnsOk = await new Promise((resolve) => dns.lookup('www.microsoft.com', (e) => resolve(!e)));
  const message = net443 && dnsOk ? 'Internet works.' : net443 ? 'Connected, but website names are not resolving. Try "Flush DNS".' : 'No internet connection. Check the cable/Wi-Fi and restart the router if it stays down.';
  return { ok: true, internet: net443, dns: dnsOk, message };
}

// null = not a platform action (caller falls through to "not available in this build")
async function runAction(id) {
  if (OPEN[id]) { OPEN[id][0](); return { ok: true, message: `Opening ${OPEN[id][1]}...` }; }
  switch (id) {
    case 'game-mode': {
      const vbs = path.join(paths.gameModeDir(), 'Game Mode.vbs');
      if (!fs.existsSync(vbs)) return { ok: false, message: 'Game Mode is not installed.' };
      spawnDetached(sys('wscript.exe'), [vbs]);
      return { ok: true, message: 'Opening Game Mode...' };
    }
    case 'game-mode-engage': return gameModeEngage();
    case 'flush-dns': await capture(sys('ipconfig.exe'), ['/flushdns'], 10000); return { ok: true, message: 'DNS cache cleared. Websites will look up fresh addresses.' };
    case 'test-internet': return testInternet();
    default: return null;
  }
}

function availability() {
  const a = {};
  for (const k of Object.keys(OPEN)) a[k] = true;
  Object.assign(a, { 'flush-dns': true, 'test-internet': true, 'game-mode': fs.existsSync(path.join(paths.gameModeDir(), 'Game Mode.vbs')), 'game-mode-engage': fs.existsSync(path.join(paths.gameModeDir(), 'GameMode.ps1')) });
  return a;
}

// Existing read-only PowerShell children (health, components): run-child.ps1 prints one JSON document.
async function runChild(what, ms = 90000) {
  const script = path.join(paths.appDir(), 'run-child.ps1');
  if (!fs.existsSync(script)) return { ok: false, error: `${what}: script missing` };
  const cmd = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; & ' + "'" + script.replace(/'/g, "''") + "' -What " + what;   // UTF-8 so degree signs etc. survive
  const r = await capture(PS5, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], ms);
  if (r.timedOut) return { ok: false, error: `${what} timed out` };
  try { return JSON.parse(r.out); } catch { return { ok: false, error: `${what} failed` }; }
}

module.exports = { runAction, availability, runChild };
