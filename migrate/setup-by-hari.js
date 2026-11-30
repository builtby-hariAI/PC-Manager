// Built by Hari - MIT License
'use strict';
// "Set up by Hari": when Hari set up the old app for a friend, his note, before/after tables and changelog lived next to it
// (Start Here\before-after.json, Start Here\changes.json, note in app\gift-config.json "noteText"). After a verified import we turn
// those into <userData>/set-up-by-hari.json (shape: docs/ENDPOINTS.md), which the new app's "Set up by Hari" panel reads.
// Never overwrites an existing file. Reads only; the sources stay for the backup/retire step.
const { fs, path, exists } = require('./util');

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, '')); } catch { return null; } };
const OUT = 'set-up-by-hari.json';

/** Returns { written, path, parts } ; written=false when there was nothing to carry over or the file already exists. */
function write(userData, det) {
  const dest = path.join(userData, OUT);
  if (exists(dest)) return { written: false, path: dest, parts: [], reason: 'exists' };
  const out = {}; const parts = [];
  for (const sh of det.startHere || []) {
    const dirs = [sh.path, sh.appDir].filter(Boolean);
    for (const d of dirs) {
      const ba = readJson(path.join(d, 'before-after.json'));
      if (ba && !out.beforeAfter) { out.beforeAfter = Array.isArray(ba) ? { sections: ba } : ba; parts.push('beforeAfter'); }
      const ch = readJson(path.join(d, 'changes.json'));
      if (Array.isArray(ch) && !out.changes) { out.changes = ch; parts.push('changes'); }
      const cfg = readJson(path.join(d, 'gift-config.json'));
      const note = cfg && typeof cfg.noteText === 'string' ? cfg.noteText.trim() : '';
      if (note && !out.note) { out.note = note; parts.push('note'); }
    }
  }
  if (!parts.length) return { written: false, path: dest, parts, reason: 'nothing' };
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(dest, JSON.stringify(out, null, 2));
  return { written: true, path: dest, parts };
}

module.exports = { write, OUT };
