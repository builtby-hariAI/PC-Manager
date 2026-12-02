// Built by Hari - MIT License
'use strict';
// Sensors on Windows.
//  1. live.json written by the existing PowerShell collector (LibreHardwareMonitor): used when it is fresh (< 5 s old).
//  2. Fallback: Node only (os module) for CPU load + RAM, nvidia-smi for the GPU. No resident helper and no timers:
//     everything is computed on request, and requests only arrive while the window is visible.
//  3. Optional: start the collector ourselves (opt-in setting, only while the window is visible).
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { execFile, spawn } = require('child_process');
const paths = require('./paths');

const FRESH_MS = 5000;
const GB = 1024 ** 3;
const round1 = (n) => Math.round(n * 10) / 10;

// clamp every percentage to 0-100 (the collector once wrote 60129542147); invalid -> null
function pct(v) { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null; }
function repair(o) {
  if (o.cpu) { o.cpu.load = pct(o.cpu.load); for (const c of o.cpu.cores || []) c.load = pct(c.load); }
  if (o.gpu) { o.gpu.load = pct(o.gpu.load); o.gpu.fanPct = pct(o.gpu.fanPct); for (const f of o.gpu.fans || []) f.pct = pct(f.pct); }
  if (o.ram) o.ram.loadPct = pct(o.ram.loadPct);
  return o;
}

let liveCache = { file: null, mtime: 0, v: null };
async function readLive() {
  for (const dir of paths.telemetryDirs()) {
    const f = path.join(dir, 'live.json');
    try {
      const st = await fs.promises.stat(f);
      const age = Date.now() - st.mtimeMs;
      if (age > FRESH_MS) continue;
      if (liveCache.file !== f || liveCache.mtime !== st.mtimeMs) {
        liveCache = { file: f, mtime: st.mtimeMs, v: repair(JSON.parse(await fs.promises.readFile(f, 'utf8'))) };
      }
      return { ...liveCache.v, ageSec: Math.round(age / 1000) };
    } catch { /* missing or mid-write: try the next folder */ }
  }
  return null;
}

// CPU load from os.cpus() deltas (no PerformanceCounter, no WMI)
let lastCpu = null, lastLoad = null;
function cpuLoad() {
  const t = os.cpus().reduce((a, c) => { const x = c.times; a.idle += x.idle; a.total += x.user + x.nice + x.sys + x.idle + x.irq; return a; }, { idle: 0, total: 0 });
  if (lastCpu && t.total > lastCpu.total) lastLoad = Math.max(0, Math.min(100, Math.round(100 * (1 - (t.idle - lastCpu.idle) / (t.total - lastCpu.total)))));
  lastCpu = t;
  return lastLoad === null ? 0 : lastLoad;
}
function ram() { const total = os.totalmem(); return { usedGB: round1((total - os.freemem()) / GB), totalGB: round1(total / GB) }; }

// small TTL cache; stale value is served while one refresh runs
const cache = new Map();
async function cached(key, ttlMs, make) {
  let rec = cache.get(key);
  if (!rec) { rec = { t: 0, v: null, p: null, has: false }; cache.set(key, rec); }
  if (rec.has && Date.now() - rec.t < ttlMs) return rec.v;
  if (!rec.p) {
    rec.p = make().then((v) => { rec.v = v; rec.has = true; }, () => { rec.has = true; }).finally(() => { rec.t = Date.now(); rec.p = null; });
  }
  if (!rec.has) await rec.p;
  return rec.v;
}

function gpuSmi() {
  return cached('gpu', 10000, () => new Promise((resolve) => {
    const smi = paths.system32('nvidia-smi.exe');
    if (!fs.existsSync(smi)) return resolve(null);
    execFile(smi, ['--query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total,driver_version', '--format=csv,noheader,nounits'],
      { timeout: 3000, windowsHide: true }, (err, out) => {
        if (err) return resolve(null);
        const f = String(out).split(/\r?\n/)[0].split(/,\s*/);
        if (f.length < 5) return resolve(null);
        const n = (s) => { const d = parseFloat(s); return Number.isFinite(d) ? Math.round(d) : null; };
        resolve({ name: f[0].trim(), tempC: n(f[1]), utilPct: n(f[2]), vramUsedMB: n(f[3]), vramTotalMB: n(f[4]), driver: (f[5] || '').trim() });
      });
  }));
}

const drives = () => cached('drives', 15000, async () => {
  const out = [];
  for (const l of ['C', 'D', 'E', 'F', 'G', 'H']) {
    try {
      const s = await fs.promises.statfs(l + ':\\');
      out.push({ letter: l, label: '', freeGB: round1(s.bavail * s.bsize / GB), totalGB: round1(s.blocks * s.bsize / GB) });
    } catch { /* no such drive */ }
  }
  return out;
});

function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(150, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}
const services = () => cached('svc', 3000, async () => ({ ollama: await portOpen(11434), comfyui: await portOpen(8188), voice: await portOpen(7861) }));

function span(sec) {
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  return d ? d + 'd ' + h + 'h ' + m + 'm' : h + 'h ' + m + 'm';
}

// same shape as the old /api/status
async function systemStatus() {
  const live = await readLive();
  let cpu, r, gpu = null, source;
  if (live) {
    cpu = { loadPct: live.cpu && live.cpu.load != null ? Math.round(live.cpu.load) : cpuLoad(), tempC: live.cpu && live.cpu.packageTemp > 0 ? Math.round(live.cpu.packageTemp) : null };
    r = live.ram && Number.isFinite(Number(live.ram.usedGB)) && Number.isFinite(Number(live.ram.totalGB)) ? { usedGB: round1(live.ram.usedGB), totalGB: round1(live.ram.totalGB) } : ram();   // a live.json without RAM readings falls back, never NaN
    if (live.gpu && live.gpu.name) {
      const g = live.gpu, rnd = (x) => (x != null ? Math.round(x) : null);
      gpu = { name: g.name, tempC: rnd(g.temp), utilPct: rnd(g.load), vramUsedMB: rnd(g.vramUsedMB), vramTotalMB: rnd(g.vramTotalMB) };
    }
    source = 'telemetry';
  } else {
    cpu = { loadPct: cpuLoad(), tempC: null }; r = ram(); gpu = await gpuSmi(); source = 'node';
  }
  const [dr, svc] = await Promise.all([drives(), services()]);
  const up = os.uptime();
  return { source, cpu, ram: r, gpu, ai: { models: [], vramUsedMB: 0, outputs: null }, drives: dr, services: svc, display: null, uptime: span(up), uptimeSec: Math.floor(up) };
}

async function readSensors() {
  const live = await readLive();
  if (live) return { ...live, available: true };
  const s = await systemStatus();
  return {
    available: false, source: 'node', message: 'Sensor collector is not running; showing basic CPU and RAM only.',
    cpu: { name: os.cpus()[0] ? os.cpus()[0].model.trim() : null, load: s.cpu.loadPct, packageTemp: null, cores: [] },
    ram: { usedGB: s.ram.usedGB, totalGB: s.ram.totalGB, availableGB: round1(s.ram.totalGB - s.ram.usedGB), loadPct: Math.round(100 * s.ram.usedGB / s.ram.totalGB) },
    gpu: s.gpu ? { name: s.gpu.name, temp: s.gpu.tempC, load: s.gpu.utilPct, vramUsedMB: s.gpu.vramUsedMB, vramTotalMB: s.gpu.vramTotalMB } : null,
    drives: [], network: null,
  };
}

// Sensor collector, on demand only: nothing starts at sign-in. While the window is visible the app starts it and
// stops it again when the window is hidden or closed.
//  1. The installed elevated task PCManager-Sensors (no logon trigger; the installer registers it for on-demand runs):
//     `schtasks /run` and `/end`, no UAC prompt because the task already runs with the user's own highest rights.
//  2. Otherwise (opt-in setting, no installer): the existing collector.ps1 as a child process under PowerShell 7, not elevated.
const TASK = 'PCManager-Sensors';
const SCHTASKS = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'schtasks.exe');
let collector = null, byTask = false, taskKnown = null, taskCheckedAt = 0;
const _deps = { execFile, execFileSync: require('child_process').execFileSync, now: Date.now };   // replaced by tests
function hasTask() {
  // "yes" is remembered; "no" is re-checked after a minute, so a task registered by an installer run while the app is open is picked up
  if (taskKnown === true || (taskKnown === false && _deps.now() - taskCheckedAt < 60000)) return taskKnown;
  taskCheckedAt = _deps.now();
  try { _deps.execFileSync(SCHTASKS, ['/query', '/tn', TASK], { stdio: 'ignore', windowsHide: true, timeout: 5000 }); taskKnown = true; } catch { taskKnown = false; }
  return taskKnown;
}
function startCollector() {
  if (byTask || (collector && collector.exitCode === null)) return { ok: true, running: true };
  if (hasTask()) {
    byTask = true;
    _deps.execFile(SCHTASKS, ['/run', '/tn', TASK], { windowsHide: true, timeout: 10000 }, (err) => { if (err) { byTask = false; taskKnown = null; } });   // a failed /run is not "running"
    return { ok: true, running: true, via: 'task' };
  }
  const script = path.join(paths.appDir(), 'telemetry', 'collector.ps1');
  if (!fs.existsSync(script)) return { ok: false, message: 'Collector script not found.' };
  const data = paths.ownTelemetryDir();
  fs.mkdirSync(data, { recursive: true });
  try {
    collector = spawn('pwsh.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-DataDir', data], { windowsHide: true, stdio: 'ignore' });
    collector.on('error', () => { collector = null; });
    collector.on('exit', () => { collector = null; });
    return { ok: true, running: true, via: 'child' };
  } catch { return { ok: false, message: 'PowerShell 7 (pwsh) is needed for the sensor collector.' }; }
}
// sync:true is used on quit: the async form returns before schtasks runs, the app exits, and the elevated task (no time limit) would keep polling the hardware.
// /end ends only the task's top process (wscript.exe running run-collector.vbs). The elevated collector under it cannot be ended by this (not elevated) app;
// it was started with -StopWithLauncher, holds a handle to that wscript.exe and exits within one tick once it is gone, and its cmd.exe parent then ends too.
function stopCollector({ sync = false } = {}) {
  if (byTask) {
    byTask = false;
    if (sync) { try { _deps.execFileSync(SCHTASKS, ['/end', '/tn', TASK], { stdio: 'ignore', windowsHide: true, timeout: 8000 }); } catch { /* not running */ } }
    else _deps.execFile(SCHTASKS, ['/end', '/tn', TASK], { windowsHide: true, timeout: 10000 }, () => {});
  }
  if (collector) { try { collector.kill(); } catch { /* already gone */ } collector = null; }
}
// At launch: a previous run that crashed or was killed may have left the on-demand task running. Nothing is meant to be running before the window is open.
function reapOrphan() {
  if (!hasTask()) return false;
  try { _deps.execFileSync(SCHTASKS, ['/end', '/tn', TASK], { stdio: 'ignore', windowsHide: true, timeout: 8000 }); return true; } catch { return false; }
}
// after an install/remove of the task: forget the cached answer so the next check asks Windows
function resetTaskCache() { taskKnown = null; taskCheckedAt = 0; byTask = false; liveCache = { file: null, mtime: 0, v: null }; }
const collectorRunning = () => byTask || !!(collector && collector.exitCode === null);

module.exports = { readSensors, systemStatus, readLive, startCollector, stopCollector, collectorRunning, hasTask, resetTaskCache, reapOrphan, portOpen, _deps };
