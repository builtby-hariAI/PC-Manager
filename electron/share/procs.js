// Built by Hari - MIT License
'use strict';
// Top apps by CPU for the share feed. One short read-only Get-Process child at most every 10 s (cached), never a hook into any process.
// CPU % = change in processor seconds between two reads; the first read has no baseline, so cpu is null (never 0) until the second.
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const SKIP = new Set(['idle', 'system', 'registry', 'memory compression', 'secure system']);
const PS = 'ConvertTo-Json -Compress @(Get-Process -EA SilentlyContinue|ForEach-Object{@{n=$_.ProcessName;c=[double]$_.CPU;w=[double]$_.WorkingSet64}})';

// pure: rows = [{n, c (cpu seconds), w (bytes)}]; prev = { t, cpu: Map(name -> seconds) } | null; returns { top, cpuMap }
function topApps(rows, prev, nowMs, cores = 1, count = 3) {
  const by = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const n = String((r && r.n) || '').trim();
    if (!n || SKIP.has(n.toLowerCase())) continue;
    const a = by.get(n) || { name: n, cpuSec: 0, ram: 0 };
    a.cpuSec += Number.isFinite(r.c) ? r.c : 0; a.ram += Number.isFinite(r.w) ? r.w : 0;
    by.set(n, a);
  }
  const dt = prev ? (nowMs - prev.t) / 1000 : 0;
  const list = [...by.values()].map((a) => {
    let cpu = null;
    if (prev && dt >= 1 && prev.cpu.has(a.name)) cpu = Math.max(0, Math.min(100, Math.round((100 * (a.cpuSec - prev.cpu.get(a.name))) / dt / Math.max(1, cores) * 10) / 10));
    return { name: a.name.slice(0, 40), cpu, ramMB: Math.round(a.ram / 1048576) };
  });
  list.sort((x, y) => ((y.cpu == null ? -1 : y.cpu) - (x.cpu == null ? -1 : x.cpu)) || (y.ramMB - x.ramMB));
  return { top: list.slice(0, count), cpuMap: new Map([...by.values()].map((a) => [a.name, a.cpuSec])) };
}

function readRows() {
  return new Promise((resolve) => {
    execFile(path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS],
      { timeout: 8000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
        if (err) return resolve(null);
        try { const j = JSON.parse(String(out).trim()); resolve(Array.isArray(j) ? j : j ? [j] : null); } catch { resolve(null); }
      });
  });
}

function create({ read = readRows, now = Date.now, cores = os.cpus().length || 1, ttlMs = 10000 } = {}) {
  let prev = null, top = null, at = 0, p = null;
  return async function get() {
    if (top && now() - at < ttlMs) return top;
    if (p) return p;
    p = Promise.resolve(read()).then((rows) => {
      if (!rows) return top;   // keep the last good answer (or null)
      const t = now(), r = topApps(rows, prev, t, cores);
      prev = { t, cpu: r.cpuMap }; top = r.top; at = t; return top;
    }).catch(() => top).finally(() => { p = null; });
    return p;
  };
}
module.exports = { create, topApps };
