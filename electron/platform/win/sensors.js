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
    r = { usedGB: round1(live.ram.usedGB), totalGB: round1(live.ram.totalGB) };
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

// optional collector child (existing collector.ps1, needs PowerShell 7). Opt-in; main starts/stops it with window visibility.
let collector = null;
function startCollector() {
  if (collector && collector.exitCode === null) return { ok: true, running: true };
  const script = path.join(paths.appDir(), 'telemetry', 'collector.ps1');
  if (!fs.existsSync(script)) return { ok: false, message: 'Collector script not found.' };
  const data = paths.ownTelemetryDir();
  fs.mkdirSync(data, { recursive: true });
  try {
    collector = spawn('pwsh.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-DataDir', data], { windowsHide: true, stdio: 'ignore' });
    collector.on('error', () => { collector = null; });
    collector.on('exit', () => { collector = null; });
    return { ok: true, running: true };
  } catch { return { ok: false, message: 'PowerShell 7 (pwsh) is needed for the sensor collector.' }; }
}
function stopCollector() { if (collector) { try { collector.kill(); } catch { /* already gone */ } collector = null; } }

module.exports = { readSensors, systemStatus, readLive, startCollector, stopCollector, portOpen };
