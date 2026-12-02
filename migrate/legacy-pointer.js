// Built by Hari - MIT License
'use strict';
// The USB one-click setup backs the old Hari's Gift app up to <Documents>\Hari's Gift backup <date>\ before it removes it, then writes a small pointer:
//   %LOCALAPPDATA%\HariApps\legacy-import.json  { schema:1, backupDir, startHereDirs:[], aiRoots:[], gameModeDir }
// This file reads that pointer STRICTLY. The pointer is untrusted input (any program of the same user can write it), so anything odd means "ignore it":
// wrong schema, bigger than 64 KB, bad JSON, a relative / UNC / device / traversal path, a path outside backupDir, backupDir outside the user's profile,
// or a link (symlink / junction) anywhere from backupDir down. Read-only: nothing here writes, moves or deletes.
const { fs, path, isInside } = require('./util');

const MAX_BYTES = 64 * 1024;
const MAX_DIRS = 16;
const POINTER_REL = ['HariApps', 'legacy-import.json'];
const BACKUP_NAME = /^Hari's Gift backup/i;

const fail = (reason) => ({ ok: false, reason });
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return true; } };   // unreadable counts as unsafe
const isRealDir = (p) => { try { const s = fs.lstatSync(p); return s.isDirectory() && !s.isSymbolicLink(); } catch { return false; } };

/** A plain absolute local path: no NUL, no ".." segment, no UNC / device prefix, a drive letter on Windows. Returns the resolved path or null. */
function cleanAbsolute(p) {
  if (typeof p !== 'string' || !p || p.length > 1024 || p.includes('\0')) return null;
  if (p.split(/[\\/]+/).includes('..')) return null;
  if (process.platform === 'win32') { if (!/^[A-Za-z]:[\\/]/.test(p)) return null; } else if (!path.isAbsolute(p)) return null;
  return path.resolve(p);
}

/** Every component from base (exclusive) down to p (inclusive) must be a real folder, not a link. */
function noLinksBelow(base, p) {
  const rel = path.relative(base, p);
  let cur = base;
  for (const part of rel.split(path.sep)) { cur = path.join(cur, part); if (isLink(cur) || !isRealDir(cur)) return false; }
  return true;
}

function pointerFile(env = {}) {
  const local = env.localAppData || process.env.LOCALAPPDATA || path.join(env.userHome || '', 'AppData', 'Local');
  return path.join(local, ...POINTER_REL);
}

/**
 * readLegacyPointer({ userHome, localAppData?, pointerPath? }) -> { ok:true, pointer:{ backupDir, startHereDirs, aiRoots, gameModeDir } } | { ok:false, reason, missing? }
 * missing:true = there is simply no pointer (the normal case, nothing to say about it).
 */
function readLegacyPointer(env = {}) {
  const file = env.pointerPath || pointerFile(env);
  let st;
  try { st = fs.lstatSync(file); } catch { return { ok: false, reason: 'no pointer file', missing: true }; }
  if (st.isSymbolicLink() || !st.isFile()) return fail('pointer is not a plain file');
  if (st.size > MAX_BYTES) return fail('pointer file is too big');
  let raw;
  try {
    const fd = fs.openSync(file, 'r');
    try { const buf = Buffer.alloc(MAX_BYTES + 1); const n = fs.readSync(fd, buf, 0, buf.length, 0); if (n > MAX_BYTES) return fail('pointer file is too big'); raw = buf.subarray(0, n).toString('utf8'); } finally { fs.closeSync(fd); }
  } catch { return fail('pointer file could not be read'); }
  let j;
  try { j = JSON.parse(raw.replace(/^﻿/, '')); } catch { return fail('pointer is not valid JSON'); }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return fail('pointer has the wrong shape');
  if (j.schema !== 1) return fail('unsupported pointer schema');

  const home = env.userHome && path.resolve(env.userHome);
  if (!home) return fail('no user profile to check against');
  const backupDir = cleanAbsolute(j.backupDir);
  if (!backupDir) return fail('backupDir is not a plain absolute path');
  if (!isInside(home, backupDir)) return fail('backupDir is outside the user profile');
  if (!BACKUP_NAME.test(path.basename(backupDir))) return fail('backupDir is not a Hari\'s Gift backup folder');
  if (!isRealDir(backupDir)) return fail('backupDir is missing or a link');
  // the folders between the profile and the backup must not be links either (a junction there could point anywhere)
  if (!noLinksBelow(home, backupDir)) return fail('backupDir is reached through a link');

  const list = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : null);
  const sh = list(j.startHereDirs), ai = list(j.aiRoots);
  if (!sh || !ai || sh.length > MAX_DIRS || ai.length > MAX_DIRS) return fail('startHereDirs / aiRoots have the wrong shape');
  const gm = j.gameModeDir === undefined || j.gameModeDir === null || j.gameModeDir === '' ? [] : [j.gameModeDir];
  if (gm.length && typeof j.gameModeDir !== 'string') return fail('gameModeDir has the wrong shape');

  const out = { startHereDirs: [], aiRoots: [], gameModeDir: '' };
  const check = (v) => {
    const p = cleanAbsolute(v);
    if (!p || !isInside(backupDir, p)) return false;   // strictly inside backupDir; backupDir itself is not allowed
    return noLinksBelow(backupDir, p);
  };
  for (const v of sh) { if (!check(v)) return fail('a startHereDirs entry is not a real folder inside the backup'); out.startHereDirs.push(path.resolve(v)); }
  for (const v of ai) { if (!check(v)) return fail('an aiRoots entry is not a real folder inside the backup'); out.aiRoots.push(path.resolve(v)); }
  if (gm.length) { if (!check(gm[0])) return fail('gameModeDir is not a real folder inside the backup'); out.gameModeDir = path.resolve(gm[0]); }
  return { ok: true, pointer: { backupDir, ...out } };
}

module.exports = { readLegacyPointer, pointerFile, MAX_BYTES };
