// Built by Hari - MIT License
'use strict';
// POST /api/report: builds the "report a problem" bundle on the Desktop: PC-Health-Report-<stamp>.zip with a text report
// (specs, health checks, last 20 system errors with the user name removed), the black-box crash files and the journal.
// Nothing is uploaded. The newest 10 reports stay on the Desktop, older ones move to <userData>/reports.
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFile } = require('child_process');
const platform = require('../platform');
const { psJson, isoLocal, p2 } = require('./common');

// ---- minimal zip writer (deflate), UTF-8 names
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function makeZip(entries /* [{name, data:Buffer}] */) {
  const parts = [], central = []; let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8'), raw = e.data, def = zlib.deflateRawSync(raw), crc = crc32(raw);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(def.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(def.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, name, def); central.push(ch, name); off += 30 + name.length + def.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}

const desktop = () => process.env.PCM_DESKTOP_DIR || path.join(os.homedir(), 'Desktop');

async function reportText({ health, events, now = new Date(), user = os.userInfo().username }) {
  const L = ['PC HEALTH REPORT - PC Manager', `Generated: ${isoLocal(now).replace('T', ' ').slice(0, 16)}   PC: ${os.hostname()}`, '', '== SPECS =='];
  const cpus = os.cpus();
  L.push(`Windows: ${os.version()} ${os.release()}`, `CPU: ${cpus[0] ? cpus[0].model.trim() : '?'} (${cpus.length} threads)`, `RAM: ${(os.totalmem() / 1024 ** 3).toFixed(1)} GB`);
  try { const s = await platform.systemStatus(); if (s.gpu) L.push(`GPU: ${s.gpu.name}, ${s.gpu.vramTotalMB} MB`); for (const d of s.drives || []) L.push(`Drive ${d.letter}: ${d.freeGB} GB free of ${d.totalGB} GB`); } catch { L.push('(specs partly unavailable)'); }
  L.push('', '== HEALTH CHECKS ==');
  const checks = health && Array.isArray(health.checks) ? health.checks : [];
  if (!checks.length) L.push('(health check not available)');
  for (const k of checks) { L.push(`[${String(k.status || '').toUpperCase()}] ${k.name}: ${k.value}`); if ((k.status === 'warn' || k.status === 'fail') && k.fix) L.push(`       fix: ${k.fix}`); }
  L.push('', '== LAST 20 CRITICAL/ERROR SYSTEM EVENTS ==');
  if (!events || !events.length) L.push('none');
  else for (const e of events) { let m = String(e.message || '').slice(0, 160); if (user) m = m.split(user).join('<user>'); L.push(`${e.time}  ${e.provider} #${e.id}  ${m}`); }
  return L.join('\r\n') + '\r\n';
}

const EVENTS_PS = '$o=@();foreach($e in @(Get-WinEvent -FilterHashtable @{LogName="System";Level=1,2} -MaxEvents 20 -EA SilentlyContinue)){$m="";try{$m=(($e.Message -split "\\r?\\n")[0]).Trim()}catch{};$o+=@{time=$e.TimeCreated.ToString("yyyy-MM-dd HH:mm");provider=$e.ProviderName;id=$e.Id;message=$m}};ConvertTo-Json -Compress -Depth 3 @($o)';

async function build({ health, journal, outDir = desktop(), now = new Date(), events, crashDirs = platform.telemetryDirs() }) {
  const ts = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}_${p2(now.getHours())}${p2(now.getMinutes())}`;
  const ev = events !== undefined ? events : await psJson(EVENTS_PS, 30000);
  const text = await reportText({ health, events: Array.isArray(ev) ? ev : ev ? [ev] : [], now });
  const entries = [{ name: `PC-Health-Report-${ts}.txt`, data: Buffer.from(text, 'utf8') }, { name: 'journal.json', data: Buffer.from(JSON.stringify(journal || {}, null, 2), 'utf8') }];
  for (const d of crashDirs) {
    const cd = path.join(d, 'crashes');
    try { for (const f of fs.readdirSync(cd)) if (/\.(json|csv)$/i.test(f)) entries.push({ name: 'crashes/' + f, data: fs.readFileSync(path.join(cd, f)) }); break; } catch { /* next folder */ }
  }
  fs.mkdirSync(outDir, { recursive: true });
  const zip = path.join(outDir, `PC-Health-Report-${ts}.zip`);
  fs.writeFileSync(zip, makeZip(entries));
  try {   // keep the newest 10 on the Desktop
    const old = fs.readdirSync(outDir).filter((n) => /^PC-Health-Report-/.test(n)).map((n) => ({ n, t: fs.statSync(path.join(outDir, n)).mtimeMs })).sort((a, b) => b.t - a.t).slice(10);
    if (old.length) { const rd = path.join(platform.userData(), 'reports'); fs.mkdirSync(rd, { recursive: true }); for (const o of old) fs.renameSync(path.join(outDir, o.n), path.join(rd, o.n)); }
  } catch { /* rotation is best effort */ }
  return { ok: true, zip };
}

function reveal(zip) { const c = execFile(path.join(process.env.WINDIR || 'C:/Windows', 'explorer.exe'), ['/select,' + zip]); c.on('error', () => {}); }

module.exports = { build, makeZip, crc32, reportText, reveal };
