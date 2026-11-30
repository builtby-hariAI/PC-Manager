// Built by Hari - MIT License
'use strict';
// GET /api/storage[?refresh=1]  (port of the old storage snippet). Read-only: it lists and measures files.
// The one file it writes is <userData>/telemetry/storage-history.csv (one row per day of free space).
// Folder scans are cached 30 minutes, have a 55 s budget (partial results are flagged) and skip junctions/symlinks.
const fs = require('fs');
const os = require('os');
const path = require('path');
const platform = require('../platform');
const { readJson, ymd } = require('./common');

const set = (s) => new Set(s.split(' '));
const VID = set('.mp4 .mkv .mov .avi .webm .m4v .wmv .flv .mts .m2ts .ts'), IMG = set('.jpg .jpeg .png .gif .bmp .webp .heic .tif .tiff .raw .cr2 .nef .arw .psd .svg .ico');
const GAM = set('.pak .vpk .bundle .assets .ucas .utoc .bsa .ba2 .wad .forge .rpf .big .gcf'), MDL = set('.safetensors .gguf .ckpt .pt .pth .onnx .ggml');
const COD = set('.js .mjs .ts .tsx .jsx .py .pyc .cs .cpp .c .h .hpp .java .go .rs .json .md .html .css .ps1 .psm1 .sh .bat .cmd .vbs .xml .yml .yaml .toml .lock .ipynb .sql .rb .php .kt .swift .lua .map');
const TYPE_KEYS = ['video', 'images', 'games', 'models', 'code', 'other'];
function kind(ext, inModels, inGames) {
  if (inModels || MDL.has(ext)) return 3;
  if (VID.has(ext)) return 0;
  if (IMG.has(ext)) return 1;
  if (inGames || GAM.has(ext)) return 2;
  if (COD.has(ext)) return 4;
  return 5;
}

// walk one root; children = bytes per first-level folder; sub = bytes per child of subRoot (e.g. AI\Models)
async function walk(root, subRoot, gamesRoot, deadline, types) {
  const r = { path: root, bytes: 0, files: 0, partial: false, denied: 0, children: new Map(), sub: new Map() };
  const subNorm = subRoot ? path.resolve(subRoot).toLowerCase() : null;
  const stack = [{ p: root, l1: null, sub: null, m: false }];
  let n = 0;
  while (stack.length) {
    n++; if (Date.now() > deadline) { r.partial = true; break; }
    const it = stack.pop();
    let ents;
    try { ents = await fs.promises.readdir(it.p, { withFileTypes: true }); } catch { r.denied++; continue; }
    for (const e of ents) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(it.p, e.name);
      if (e.isDirectory()) {
        let sub = it.sub, m = it.m;
        if (subNorm) { if (sub === null && m) sub = e.name; if (!m && path.resolve(full).toLowerCase() === subNorm) m = true; }
        stack.push({ p: full, l1: it.l1 || e.name, sub, m });
      } else if (e.isFile()) {
        let len; try { len = (await fs.promises.lstat(full)).size; } catch { continue; }
        r.bytes += len; r.files++;
        const key = it.l1 || '(files here)';
        r.children.set(key, (r.children.get(key) || 0) + len);
        if (it.m) { const sk = it.sub || '(files here)'; r.sub.set(sk, (r.sub.get(sk) || 0) + len); }
        types[kind(path.extname(e.name).toLowerCase(), it.m, gamesRoot)] += len;
      }
    }
  }
  return r;
}
const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, bytes]) => ({ name, bytes }));

async function scan(targets, budgetMs = 55000) {
  const deadline = Date.now() + budgetMs, types = new Array(6).fill(0);
  const folders = []; let models = [], partial = false;
  for (const t of targets) {
    if (!fs.existsSync(t.path)) continue;
    const r = await walk(t.path, t.sub, !!t.games, deadline, types);
    if (r.partial) partial = true;
    folders.push({ drive: t.drive, name: t.name, path: t.path, bytes: r.bytes, files: r.files, partial: r.partial, denied: r.denied, children: top(r.children, 40) });
    if (t.sub) models = top(r.sub, 1e9);
  }
  return { folders, models, types: Object.fromEntries(TYPE_KEYS.map((k, i) => [k, types[i]])), partial };
}

const dataDrive = () => ['D:', 'G:'].find((d) => fs.existsSync(d + '\\AI') || fs.existsSync(d + '\\Riot Games')) || (fs.existsSync('D:\\') ? 'D:' : 'G:');
function defaultTargets() {
  const prof = os.homedir(), t = [];
  for (const n of ['Developer', 'Downloads', 'Videos', 'Pictures', 'AppData\\Local']) t.push({ drive: 'C:', name: n, path: path.join(prof, n), sub: n === 'Developer' ? path.join(prof, 'Developer', 'AI', 'Models') : null, games: false });
  t.push({ drive: 'C:', name: 'Games', path: 'C:\\Games', games: true });
  for (const n of ['Program Files', 'Program Files (x86)', 'Windows']) t.push({ drive: 'C:', name: n, path: 'C:\\' + n });
  const dd = dataDrive();
  try { for (const d of fs.readdirSync(dd + '\\', { withFileTypes: true })) if (d.isDirectory() && !d.isSymbolicLink() && !['$RECYCLE.BIN', 'System Volume Information'].includes(d.name)) t.push({ drive: dd, name: d.name, path: path.join(dd + '\\', d.name), games: true }); } catch { /* no data drive */ }
  return t;
}

async function drives(live, letters = ['C:', dataDrive()]) {
  const out = [], meta = { 'C:': ['Main Drive', ''] };
  for (const L of [...new Set(letters)]) {
    let s; try { s = await fs.promises.statfs(L + '\\'); } catch { continue; }
    const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
    const tele = live && Array.isArray(live.drives) ? live.drives.find((d) => (d.letters || []).includes(L)) : null;
    out.push({ letter: L, label: (meta[L] || ['Data', ''])[0], kind: (meta[L] || ['', ''])[1], volume: '', totalBytes: total, freeBytes: free, usedBytes: total - s.bfree * s.bsize,
      model: tele ? tele.name : null, temp: tele ? tele.temp : null, lifePct: tele ? tele.lifePct : null, sparePct: tele ? tele.availableSparePct : null, tbw: tele ? tele.tbw : null });
  }
  return out;
}

// one row per day: date,c_free_gb,c_used_gb,g_free_gb,g_used_gb
function updateHistory(file, dr, now = new Date()) {
  const today = ymd(now);
  let rows = [];
  try { rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(1).filter((l) => /^\d{4}-\d\d-\d\d,/.test(l)); } catch { /* new file */ }
  if (!rows.some((l) => l.startsWith(today + ','))) {
    const c = dr.find((d) => d.letter === 'C:') || {}, g = dr.find((d) => d.letter !== 'C:') || {};
    const gb = (v) => (v == null ? '' : String(Math.round(v / 1024 ** 3 * 100) / 100));
    const line = [today, gb(c.freeBytes), gb(c.usedBytes), gb(g.freeBytes), gb(g.usedBytes)].join(',');
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (!fs.existsSync(file)) fs.writeFileSync(file, 'date,c_free_gb,c_used_gb,g_free_gb,g_used_gb\r\n');
      fs.appendFileSync(file, line + '\r\n');
    } catch { /* read-only folder: still answer */ }
    rows.push(line);
  }
  const num = (s) => { const v = parseFloat(s); return Number.isFinite(v) ? v : null; };
  return rows.slice(-400).map((l) => { const p = l.split(','); return { date: p[0], cFreeGB: num(p[1]), cUsedGB: num(p[2]), gFreeGB: num(p[3]), gUsedGB: num(p[4]) }; });
}

let last = null, running = null;
async function storage(query, opts = {}) {
  const live = readJson(path.join(platform.ownTelemetryDir(), 'live.json')) || platform.telemetryDirs().map((d) => readJson(path.join(d, 'live.json'))).find(Boolean) || null;
  const dr = await drives(live, opts.letters);
  const history = updateHistory(path.join(platform.ownTelemetryDir(), 'storage-history.csv'), dr);
  const refresh = query.get('refresh') === '1';
  let cached = true;
  if (refresh || !last || Date.now() - last.at > 30 * 60000) {
    if (!running) running = (async () => { const t0 = Date.now(); const s = await scan((opts.targets || defaultTargets)(), opts.budgetMs); last = { at: Date.now(), ms: Date.now() - t0, scan: s }; })().finally(() => { running = null; });
    await running; cached = false;
  }
  return { ok: true, generatedAt: new Date(last.at).toISOString(), scanMs: last.ms, cached, partial: last.scan.partial, drives: dr, folders: last.scan.folders, models: last.scan.models, types: last.scan.types, history };
}
const resetStorageCache = () => { last = null; };

module.exports = { storage, scan, walk, updateHistory, resetStorageCache };
