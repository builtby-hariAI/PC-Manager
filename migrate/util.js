// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/** All files under dir (relative paths, '/' separators). Skips symlinks. */
function walk(dir) {
  const out = [];
  const rec = (d, rel) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) rec(path.join(d, e.name), r); else if (e.isFile()) out.push(r);
    }
  };
  if (isDir(dir)) rec(dir, '');
  return out;
}
/** Streamed (64 KB chunks): a big vault or history file must not be read into memory whole. */
function sha256(p) {
  const h = crypto.createHash('sha256'); const fd = fs.openSync(p, 'r'); const buf = Buffer.allocUnsafe(65536);
  try { for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
  return h.digest('hex');
}
const sizeOf = (files, base) => files.reduce((n, f) => { try { return n + fs.statSync(path.join(base, f)).size; } catch { return n; } }, 0);
const human = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '_');

/** true when child is strictly below parent (case-insensitive on Windows, via path.relative). Lexical only: no links are followed. */
function isInside(parent, child) {
  if (!parent || !child) return false;
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return !!rel && rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel);
}
/** true when a and b are the same path or one is inside the other. */
const overlaps = (a, b) => !!a && !!b && (path.relative(path.resolve(a), path.resolve(b)) === '' || isInside(a, b) || isInside(b, a));

module.exports = { fs, path, exists, isDir, walk, sha256, sizeOf, human, stamp, isInside, overlaps };
