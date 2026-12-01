// Built by Hari - MIT License
'use strict';
// Small helpers shared by the endpoint modules: tolerant JSON/CSV reading, a zip reader (no dependencies),
// a TTL cache and a short read-only PowerShell runner for the few things only Windows can tell us.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFile } = require('child_process');

const readText = (f) => { try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''); } catch { return null; } };
function readJson(f) { const t = readText(f); if (t == null) return null; try { return JSON.parse(t); } catch { return null; } }

// TTL cache that shares one in-flight computation
const store = new Map();
async function cached(key, ttlMs, make) {
  const e = store.get(key);
  if (e && e.has && Date.now() - e.t < ttlMs) return e.v;
  if (e && e.p) return e.p;
  const rec = e || { has: false, t: 0, v: null, p: null };
  store.set(key, rec);
  rec.p = Promise.resolve().then(make).then((v) => { rec.v = v; rec.has = true; rec.t = Date.now(); return v; }).finally(() => { rec.p = null; });
  return rec.p;
}
const clearCache = () => store.clear();

// ---- dates (local time, same text shapes as the old server)
const p2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const isoLocal = (d) => `${ymd(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
function parseLocal(s) {
  s = String(s == null ? '' : s).trim();
  let m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d))?$/.exec(s);   // no offset: local
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ---- zip (stored + deflate only, which is what ZipFile.CreateFromDirectory writes)
function zipEntry(zipFile, entryName) {
  let buf; try { buf = fs.readFileSync(zipFile); } catch { return null; }
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) return null;
  const count = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  for (let i = 0; i < count && p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl).replace(/\\/g, '/');
    if (path.posix.basename(name) === entryName) {
      const dataStart = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
      const raw = buf.subarray(dataStart, dataStart + csize);
      try { return (method === 0 ? raw : zlib.inflateRawSync(raw)).toString('utf8').replace(/^\uFEFF/, ''); } catch { return null; }
    }
    p += 46 + nl + xl + cl;
  }
  return null;
}

// one day of 10-second telemetry rows: the day CSV, else the month archive zip
function dayCsv(histDir, day /* Date */) {
  const name = ymd(day) + '.csv';
  const t = readText(path.join(histDir, name));
  if (t != null) return t;
  return zipEntry(path.join(histDir, 'archive', `${day.getFullYear()}-${p2(day.getMonth() + 1)}.zip`), name);
}

// ---- short read-only PowerShell (5.1) command that prints JSON; null on any failure. Only used for Windows-only facts.
const PS5 = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
function psJson(script, ms = 30000) {
  return new Promise((resolve) => {
    const cmd = '$ProgressPreference="SilentlyContinue";[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script;
    execFile(PS5, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { timeout: ms, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse(String(out).trim())); } catch { resolve(null); }
    });
  });
}

module.exports = { readText, readJson, cached, clearCache, ymd, isoLocal, parseLocal, zipEntry, dayCsv, psJson, p2 };
