// Built by Hari - MIT License
'use strict';
// GET /api/games, GET /api/game-art/<file>, and the launch-game action.
// The list lives in <userData>/games.json, written by the existing read-only scanner (Tools/scan-games.ps1, run as a short child
// when the file is missing or older than 10 minutes). Launch uses a strict allow-list: fixed URI prefixes, or MinecraftLauncher.exe
// under Program Files / C:\Riot Games. The client sends only a list index (and the list stamp), never a path or command.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const platform = require('../platform');
const { readJson, isoLocal } = require('./common');

const gamesFile = () => path.join(platform.userData(), 'games.json');
const first = (o, names) => { for (const n of names) if (o && o[n] != null) return o[n]; return null; };
const URI_RX = /^(steam:\/\/rungameid\/|com\.epicgames\.launcher:\/\/apps\/|battlenet:\/\/|uplay:\/\/launch\/)/;

function readList(file = gamesFile()) {
  let st; try { st = fs.statSync(file); } catch { return null; }
  const j = readJson(file);
  if (j === null) return null;
  const arr = Array.isArray(j) ? j : first(j, ['games', 'items', 'list']);
  return { games: (Array.isArray(arr) ? arr : []).filter((g) => g != null), stamp: String(st.mtimeMs), modified: st.mtime };
}

let scan = null;
function scanScript() {
  const c = [path.join(platform.payload(), 'Tools', 'scan-games.ps1'), path.join(platform.devDir(), 'Developer - Hari', 'Tools', 'scan-games.ps1')];
  return c.find((p) => fs.existsSync(p)) || null;
}
function startScan(waitMs = 0) {
  const script = scanScript();
  if (!script) return Promise.resolve(false);
  if (scan) return waitMs ? Promise.race([scan, new Promise((r) => setTimeout(() => r(true), waitMs))]) : Promise.resolve(true);
  scan = new Promise((resolve) => {
    const out = gamesFile(); fs.mkdirSync(path.dirname(out), { recursive: true });
    execFile(path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script, '-Out', out], { timeout: 180000, windowsHide: true }, () => { scan = null; resolve(true); });
  });
  return waitMs ? Promise.race([scan, new Promise((r) => setTimeout(() => r(true), waitMs))]) : Promise.resolve(true);
}

function launchTarget(g) {
  let l = g.launch;
  if (!l && g.launchUri) l = { kind: 'uri', uri: g.launchUri };
  if (!l) return null;
  if (l.kind === 'uri') { const u = String(l.uri || ''); return u.length <= 512 && !/[\s"'<>|^`\x00-\x1f]/.test(u) && URI_RX.test(u) ? { file: u } : null; }
  if (l.kind === 'exe') {
    let full; try { full = path.resolve(String(l.exe || '')); } catch { return null; }
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Riot Games'].filter(Boolean).map((r) => r.replace(/[\\/]+$/, '').toLowerCase() + '\\');
    if (!roots.some((r) => full.toLowerCase().startsWith(r)) || !fs.existsSync(full)) return null;
    if (path.basename(full).toLowerCase() === 'minecraftlauncher.exe') return { file: full };
  }
  return null;
}

async function games(opts = {}) {
  const file = opts.file || gamesFile();
  const canScan = !!scanScript() && !opts.noScan;
  let refreshing = false;
  let st = null; try { st = fs.statSync(file); } catch { /* none yet */ }
  if (!st) { if (canScan) await startScan(45000); } else if (Date.now() - st.mtimeMs > 600000 && canScan) refreshing = await startScan(0);
  if (scan) refreshing = true;
  const list = readList(file);
  if (!list) {
    const message = fs.existsSync(file) ? "The games list couldn't be read. It will be rebuilt on the next scan." : canScan ? 'Still looking for games. Try again in a moment.' : 'The game scanner is not installed yet.';
    return { ok: true, available: false, scanning: refreshing, message, games: [] };
  }
  const out = list.games.map((g, i) => {
    const sz = first(g, ['sizeBytes', 'size', 'bytes']);
    const lp = first(g, ['lastPlayed', 'lastPlayedAt', 'lastPlayedUtc']);
    const d = lp != null ? new Date(lp) : null;
    const nm = first(g, ['name', 'title', 'displayName']), lc = first(g, ['launcher', 'store', 'source', 'platform']);
    return {
      index: i, name: nm == null ? '' : String(nm), launcher: lc == null ? '' : String(lc), canLaunch: !!launchTarget(g),
      sizeBytes: sz != null && Number.isFinite(Number(sz)) ? Math.trunc(Number(sz)) : null, lastPlayed: d && !Number.isNaN(+d) ? isoLocal(d) : null,
      drive: typeof g.drive === 'string' ? g.drive : null, image: typeof first(g, ['cover', 'image', 'art']) === 'string' ? first(g, ['cover', 'image', 'art']) : null,
    };
  });
  return { ok: true, available: true, scanning: refreshing, stamp: list.stamp, scannedAt: isoLocal(list.modified), count: out.length, games: out };
}

function launchGame(body, opts = {}) {
  const list = readList(opts.file || gamesFile());
  if (!list || !list.games.length) return { ok: false, message: 'No games found yet.', code: 404 };
  const v = body && body.game;
  if (!Number.isInteger(v) || v < 0 || v >= list.games.length) return { ok: false, message: 'Unknown game.', code: 400 };
  if (body.stamp && String(body.stamp) !== list.stamp) return { ok: false, message: 'The games list just changed. Refresh and try again.', code: 409 };
  const g = list.games[v], name = String(first(g, ['name', 'title', 'displayName']) || 'the game'), t = launchTarget(g);
  if (!t) return { ok: false, message: `${name} can't be started from here.` };
  if (opts.dryRun) return { ok: true, message: `Starting ${name}...`, target: t.file };
  const isUri = !path.isAbsolute(t.file);
  const c = isUri ? spawn(path.join(process.env.WINDIR || 'C:/Windows', 'explorer.exe'), [t.file], { detached: true, stdio: 'ignore' }) : spawn(t.file, [], { detached: true, stdio: 'ignore' });
  c.on('error', () => {}); c.unref();
  return { ok: true, message: `Starting ${name}...` };
}

// binary art: GET /api/game-art/<file>. Returns { status, raw, type } or { status, json }.
function gameArt(name) {
  try { name = decodeURIComponent(name); } catch { return { status: 400, json: { ok: false, message: 'bad name' } }; }
  if (!/^[\w.-]+\.(jpe?g|png|webp)$/i.test(name) || name.includes('..')) return { status: 400, json: { ok: false, message: 'bad name' } };
  const p = path.join(os.homedir(), 'Pictures', 'Wallpapers', 'game-art', name);
  let buf; try { buf = fs.readFileSync(p); } catch { return { status: 404, json: { ok: false, message: 'not found' } }; }
  return { status: 200, raw: buf, type: /\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg' };
}

// names from games.json, as one regex (longest first), so other endpoints can scrub titles. null when there are none.
function titleRegex() {
  const l = readList();
  if (!l) return null;
  const names = [...new Set(l.games.map((g) => String(first(g, ['name', 'title', 'displayName']) || '').trim()).filter((n) => n.length >= 4))].sort((a, b) => b.length - a.length);
  return names.length ? new RegExp(names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi') : null;
}

module.exports = { games, launchGame, gameArt, titleRegex, readList, launchTarget };
