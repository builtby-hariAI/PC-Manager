// Built by Hari - MIT License
'use strict';
const { human } = require('./util');

/** Human-readable confirmation text for the first-launch screen. */
function describe(det) {
  if (!det.found) return { found: false, title: 'No old install found', summary: 'Nothing from an older version was found on this PC.', keep: [], remove: [], text: '' };
  const keep = [];
  const n = (a, w) => (a.length ? ` (${a.length} ${w})` : '');
  if (det.settings.length || det.localStorage) keep.push('your settings and preferences');
  if (det.vault.length) keep.push(`your notes and memory (${det.vault.reduce((s, v) => s + v.files, 0)} files, ${human(det.vault.reduce((s, v) => s + v.bytes, 0))})`);
  if (det.importers.length) keep.push('your importer history');
  if (det.voice.length) keep.push('your voice settings');
  if (det.phone.length) keep.push('your phone pairing info (you may need to pair the phone again)');
  if (det.telemetry.length) keep.push('your PC history and charts');

  const remove = [];
  if (det.tasks.length) remove.push(`${det.tasks.length} old background task${det.tasks.length > 1 ? 's' : ''}${n([], '')}: ${det.tasks.join(', ')}`);
  if (det.shortcuts.length || det.startMenu.length) remove.push(`${det.shortcuts.length + det.startMenu.length} old shortcut${det.shortcuts.length + det.startMenu.length > 1 ? 's' : ''}`);
  if (det.programFiles.length) remove.push('the old program files in ' + det.programFiles.map((p) => p.path).join(', '));
  const liveHere = det.startHere.filter((p) => !p.fromBackup), liveGm = det.gameMode.filter((p) => !p.fromBackup);
  if (liveHere.length) remove.push('the old app folder: ' + liveHere.map((p) => p.appDir).join(', '));
  if (liveGm.length) remove.push('the old Game Mode scripts (Game Mode is built into the new app)');

  const needsAdmin = det.tasks.length > 0 || det.programFiles.length > 0;
  // only the backup the setup made is left (the old app is already gone): copy from it, remove nothing, leave the backup folder for the user to delete
  const backupOnly = !remove.length && [].concat(det.startHere, det.gameMode, det.vault, det.importers, det.voice, det.phone, det.telemetry, det.settings).some((x) => x.fromBackup);
  const lines = backupOnly
    ? ["We found the backup of your old Hari's Gift.", `We'll bring ${keep.length ? keep.join('; ') : 'everything you made'} over from it.`]
    : ["We found Hari's Gift.", `We'll keep ${keep.length ? keep.join('; ') : 'everything you made'}, then remove the old app.`];
  if (remove.length) { lines.push('', 'To be removed (after a backup, and only once your data is safely copied):'); remove.forEach((r) => lines.push('  - ' + r)); }
  lines.push('', backupOnly ? 'The backup folder stays exactly as it is. You can delete it yourself once you see your things in PC Manager.' : 'Your notes folder and original data files are never deleted by this step.');
  if (needsAdmin) lines.push('Windows will ask for permission once (a single admin prompt) to remove the old background tasks and program files.');
  return {
    found: true, title: "We found Hari's Gift",
    summary: lines[1], keep, remove, needsAdmin, text: lines.join('\n'),
  };
}

module.exports = { describe };
