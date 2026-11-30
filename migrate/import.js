// Built by Hari - MIT License
'use strict';
const { fs, path, exists, walk, sha256, stamp } = require('./util');

/** Build the copy list: [{ src, dest, group }]. dest is relative to dataDir. */
function buildCopies(det) {
  const c = [];
  const add = (group, srcBase, files, destBase) => files.forEach((f) => c.push({ group, src: path.join(srcBase, f), dest: destBase + '/' + f }));
  for (const s of det.settings) {
    if (s.kind === 'appSettings') c.push({ group: 'settings', src: s.path, dest: 'settings/legacy-app-settings.json' });
    else c.push({ group: 'settings', src: s.path, dest: 'settings/legacy-exports/' + path.basename(s.path) });
  }
  det.vault.forEach((v, i) => add('vault', v.path, walk(v.path), i === 0 ? 'vault' : 'vault/imported-' + (i + 1)));
  det.importers.forEach((v) => add('importers', v.path, v.fileList, 'importers/state'));
  det.voice.forEach((v) => add('voice', v.path, v.fileList, 'voice'));
  det.phone.forEach((v) => add('phone', v.path, v.fileList, 'phone'));
  det.telemetry.forEach((v) => add('history', v.path, v.fileList, 'history/telemetry'));
  return c;
}

/**
 * Copies settings/vault/memory/history into dataDir. Never touches or deletes the source.
 * Existing different files in dataDir are never overwritten: the old copy goes to "<name>.legacy" instead.
 * Returns { verified, copied, skipped, conflicts, errors, manifestPath }; verified = every source re-hashed equal to its copy.
 */
async function importData(det, { dataDir, dryRun = false, now = new Date() }) {
  if (!dataDir) throw new Error('dataDir is required');
  const copies = buildCopies(det);
  const res = { dryRun, verified: false, copied: 0, skipped: 0, conflicts: [], errors: [], files: [], manifestPath: null };

  if (dryRun) { res.files = copies.map((c) => ({ ...c, dest: path.join(dataDir, c.dest) })); res.copied = copies.length; return res; }

  const entries = [];
  const writeDest = (c) => {
    let dest = path.join(dataDir, c.dest);
    if (exists(dest)) {
      if (sha256(dest) === sha256(c.src)) { res.skipped++; return { ...c, dest, hash: sha256(c.src) }; }
      res.conflicts.push(dest);
      dest += '.legacy';
      if (exists(dest) && sha256(dest) === sha256(c.src)) { res.skipped++; return { ...c, dest, hash: sha256(c.src) }; }
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(c.src, dest);
    res.copied++;
    return { ...c, dest, hash: sha256(c.src) };
  };
  for (const c of copies) {
    try { entries.push(writeDest(c)); } catch (e) { res.errors.push(`${c.src}: ${e.message}`); }
  }
  if (det.localStorage) {
    try {
      const dest = path.join(dataDir, 'settings', 'legacy-localstorage.json');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const body = JSON.stringify(det.localStorage.data, null, 2);
      const same = exists(dest) && fs.readFileSync(dest, 'utf8') === body;
      if (!same) { fs.writeFileSync(dest, body); res.copied++; } else res.skipped++;
      entries.push({ group: 'settings', src: '(localStorage)', dest, hash: null, localStorage: true, body });
    } catch (e) { res.errors.push('localStorage: ' + e.message); }
  }

  // verify: re-hash both sides
  let ok = res.errors.length === 0;
  for (const e of entries) {
    try {
      if (e.localStorage) { if (fs.readFileSync(e.dest, 'utf8') !== e.body) ok = false; continue; }
      if (sha256(e.dest) !== sha256(e.src)) { ok = false; res.errors.push('verify failed: ' + e.dest); }
    } catch (err) { ok = false; res.errors.push('verify failed: ' + e.dest + ' ' + err.message); }
  }
  res.verified = ok;
  res.files = entries.map((e) => ({ group: e.group, src: e.src, dest: e.dest, hash: e.hash }));
  const mdir = path.join(dataDir, 'migration');
  fs.mkdirSync(mdir, { recursive: true });
  res.manifestPath = path.join(mdir, `manifest-${stamp(now)}.json`);
  fs.writeFileSync(res.manifestPath, JSON.stringify({ at: now.toISOString(), verified: ok, copied: res.copied, skipped: res.skipped, conflicts: res.conflicts, files: res.files }, null, 2));
  return res;
}

module.exports = { importData, buildCopies };
