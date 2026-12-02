// Built by Hari - MIT License
'use strict';
// First launch: find an old Hari's Gift install, show the confirmation screen, import, then retire the old app with ONE admin prompt.
// Pure orchestration over migrate/: every outside effect (window, schtasks, elevation, paths) is injected, so tests run on a tmp fixture
// and never touch this PC. State lives in userData/firstrun.json; once it says done, launches cost one small file read.
const fs = require('node:fs');
const path = require('node:path');
const migrate = require('../../migrate');
const handoff = require('./ai-handoff');
const setupByHari = require('../../migrate/setup-by-hari');

const MAX_TRIES = 3;
const stateFile = (userData) => path.join(userData, 'firstrun.json');
function readState(userData) { try { return JSON.parse(fs.readFileSync(stateFile(userData), 'utf8')); } catch { return null; } }
function writeState(userData, s) {
  fs.mkdirSync(userData, { recursive: true });
  const tmp = stateFile(userData) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, stateFile(userData));
}

// folders inside the USB setup's backup are import-only, never something to retire
const retireTargets = (det) => det.tasks.length + det.programFiles.length + det.startHere.filter((s) => !s.fromBackup).length + det.shortcuts.length + det.startMenu.length + det.gameMode.filter((s) => !s.fromBackup).length;
const hasManifest = (dir) => { try { return fs.readdirSync(path.join(dir, 'migration')).some((n) => /^manifest-/.test(n)); } catch { return false; } };

/**
 * run({ userData, env, confirm, elevate?, adminDir? (tests: a throw-away admin staging folder), now?, log? }) -> { status, ... }
 *   confirm(view) -> Promise<'migrate' | 'later'>   (the Hari Signature confirmation screen)
 * status: 'already-done' | 'nothing-found' | 'later' | 'import-failed' | 'retired' | 'retired-with-issues'
 */
async function run({ userData, env, confirm, elevate, adminDir, now = new Date(), log = () => {} }) {
  const prev = readState(userData);
  // A backup the USB setup made (env.backupDirs, from its validated pointer) that this install has not imported yet keeps the import open, even after an
  // earlier 'nothing-found'. Once imported (or found empty) its path is recorded in state.backups, so it runs once; the backup folder itself is never touched.
  const backups = (env.backupDirs || []).filter(Boolean);
  const doneBackups = (prev && prev.backups) || [];
  const pendingBackup = backups.some((b) => !doneBackups.includes(b));
  // Final only when it really finished. A failed import or a partial retire is retried on later launches (idempotent), at most MAX_TRIES times.
  const final = prev && !pendingBackup && (prev.migration === 'nothing-found' || (prev.migration === 'done' && prev.retired === true));
  if (final) return { status: 'already-done', state: prev };
  const tries = (prev && prev.attempts) || 0;
  if (tries >= MAX_TRIES) return { status: 'gave-up', state: prev };

  const dataDir = path.join(userData, 'imported');
  const handoffDir = path.join(userData, handoff.FOLDER);
  const det = await migrate.detect(env);

  if (!det.found || (retireTargets(det) === 0 && hasManifest(dataDir) && !pendingBackup)) {
    writeState(userData, { migration: 'nothing-found', at: now.toISOString(), backups: [...new Set([...doneBackups, ...backups])] });
    return { status: 'nothing-found' };
  }
  const view = migrate.describe(det);
  if ((await confirm(view)) !== 'migrate') { log('migration postponed by the user'); return { status: 'later', view }; }

  const { ai, rest } = handoff.split(det);
  const impRest = await migrate.importData(rest, { dataDir, now });
  const impAi = ai.found ? await migrate.importData(ai, { dataDir: handoffDir, now }) : { verified: true, files: [], errors: [], copied: 0 };
  const importResult = {
    verified: impRest.verified && impAi.verified, copied: impRest.copied + impAi.copied,
    errors: [...impRest.errors, ...impAi.errors], files: [...impRest.files, ...impAi.files],
  };
  if (ai.found && impAi.verified) handoff.writeMarker(handoffDir, { importResult: impAi, sources: [...ai.vault, ...ai.importers, ...ai.voice].map((x) => x.path), now });
  if (!importResult.verified) {
    writeState(userData, { migration: 'import-failed', attempts: tries + 1, at: now.toISOString(), errors: importResult.errors });
    return { status: 'import-failed', importResult };
  }

  const sbh = setupByHari.write(userData, det);   // before retire removes the old folder: Hari's note, before/after and changelog for this friend
  const backupDir = path.join(userData, 'migration-backup-' + now.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '_'));
  const rep = await migrate.retire(det, { backupDir, importResult, schtasks: env.schtasks, elevate, adminDir, dryRun: false, now });
  const status = rep.retired ? 'retired' : 'retired-with-issues';
  writeState(userData, { migration: rep.retired ? 'done' : 'partial', attempts: rep.retired ? tries : tries + 1, at: now.toISOString(), retired: rep.retired, backups: rep.retired ? [...new Set([...doneBackups, ...backups])] : doneBackups, copied: importResult.copied, backupDir, handoffDir: ai.found ? handoffDir : null, uacPrompts: rep.uacPrompts, errors: rep.errors, setUpByHari: sbh.written });
  return { status, importResult, retire: rep, backupDir, handoffDir: ai.found ? handoffDir : null };
}

module.exports = { run, readState, stateFile };
