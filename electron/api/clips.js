// Built by Hari - MIT License
'use strict';
// GET /api/clips and the open-clip / reveal-clip actions. Clips are videos and screenshots in the Windows capture folders
// (Videos\Captures, Pictures\Screenshots). The page only ever sends an opaque id; this module maps it back to a path it found itself,
// and only files directly inside those folders can be opened.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const VIDEO = new Set(['.mp4', '.mkv', '.mov', '.webm', '.avi']);
const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
const MAX = 300;
const GB = 1024 ** 3;

const roots = () => process.env.PCM_CLIPS_DIR
  ? process.env.PCM_CLIPS_DIR.split(';').filter(Boolean)
  : [path.join(os.homedir(), 'Videos', 'Captures'), path.join(os.homedir(), 'Pictures', 'Screenshots')];

let known = new Map();   // id -> full path, from the last listing

function list(dirs = roots()) {
  const items = [], map = new Map();
  for (const dir of dirs) {
    let names; try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) {
      const ext = path.extname(n).toLowerCase();
      const type = VIDEO.has(ext) ? 'video' : IMAGE.has(ext) ? 'image' : null;
      if (!type) continue;
      const full = path.join(dir, n);
      let st; try { st = fs.statSync(full); } catch { continue; }
      if (!st.isFile()) continue;
      const id = crypto.createHash('sha1').update(full.toLowerCase()).digest('hex').slice(0, 12);
      map.set(id, full);
      items.push({ id, name: n, folder: path.basename(dir), type, sizeMB: Math.round(st.size / 1048576 * 10) / 10, modified: st.mtime.toISOString().slice(0, 19), _t: st.mtimeMs, _b: st.size });
    }
  }
  items.sort((a, b) => b._t - a._t);
  const top = items.slice(0, MAX);
  known = new Map(top.map((i) => [i.id, map.get(i.id)]));
  const sum = (t) => Math.round(top.filter((i) => i.type === t).reduce((s, i) => s + i._b, 0) / GB * 100) / 100;
  return { ok: true, items: top.map(({ _t, _b, ...i }) => i), totals: { videosGB: sum('video'), imagesGB: sum('image'), count: top.length } };
}

let opener = (args) => { const c = spawn(path.join(process.env.WINDIR || 'C:/Windows', 'explorer.exe'), args, { detached: true, stdio: 'ignore' }); c.on('error', () => {}); c.unref(); };
const setOpener = (f) => { opener = f; };

function act(kind, id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{12}$/.test(id)) return { ok: false, message: 'Bad clip.', code: 400 };
  if (!known.has(id)) list();
  const full = known.get(id);
  if (!full || !fs.existsSync(full)) return { ok: false, message: 'That clip is gone. Refresh the list.', code: 404 };
  if (kind === 'reveal') opener([`/select,${full}`]); else opener([full]);
  return { ok: true, message: kind === 'reveal' ? 'Showing it in Explorer...' : 'Opening the clip...' };
}

module.exports = { list, act, setOpener };
