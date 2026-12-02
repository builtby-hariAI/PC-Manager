// Built by Hari - MIT License
// First-launch migration from the old PowerShell "Hari's Gift" app. Windows only; the Electron main process calls:
//   const m = require('./migrate'); const env = m.realEnv();
//   const det = await m.detect(env); const view = m.describe(det);      // show view.text on the confirmation screen
//   const imp = await m.importData(det, { dataDir });                   // copy, verify
//   const rep = await m.retire(det, { backupDir, importResult: imp, schtasks: env.schtasks, dryRun: false });
//   m.dryRunReport(det, { dataDir, backupDir })                         // everything above, without changing anything
'use strict';
const path = require('node:path');
const { detect } = require('./detect');
const { describe } = require('./plan');
const { importData } = require('./import');
const { retire } = require('./retire');
const { readLegacyPointer } = require('./legacy-pointer');

/** Real Windows environment (only used by the app; tests inject their own). */
function realEnv() {
  const { spawn } = require('node:child_process');
  const home = process.env.USERPROFILE || require('node:os').homedir();
  const schtasks = (args) => new Promise((resolve) => {
    const p = spawn('schtasks.exe', args, { windowsHide: true });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; }); p.stderr.on('data', (d) => { stderr += d; });
    p.on('error', (e) => resolve({ code: -1, stdout, stderr: e.message }));
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
  // The USB setup's backup (legacy-import.json), validated strictly; a missing or bad pointer adds nothing. Backup folders are import-only (see detect/retire).
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const lp = readLegacyPointer({ userHome: home, localAppData });
  const legacy = lp.ok ? lp.pointer : null;
  return {
    startHereDirs: legacy ? legacy.startHereDirs : [],
    aiRoots: legacy ? legacy.aiRoots : [],
    gameModeDir: legacy && legacy.gameModeDir ? legacy.gameModeDir : undefined,
    backupDirs: legacy ? [legacy.backupDir] : [],
    userHome: home,
    desktop: path.join(home, 'Desktop'),
    downloads: path.join(home, 'Downloads'),
    startMenuPrograms: path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    programFiles: process.env.ProgramFiles || 'C:\\Program Files',
    schtasks,
  };
}

/** Full dry run: what was found, what would be kept/copied, what would be removed (and the elevated script). Changes nothing. */
async function dryRunReport(det, { dataDir, backupDir }) {
  const imp = await importData(det, { dataDir, dryRun: true });
  const ret = await retire(det, { backupDir, dryRun: true });
  const view = describe(det);
  const lines = [view.text, '', `== Would copy ${imp.copied} file(s) into ${dataDir}`, ...imp.files.map((f) => `  ${f.src} -> ${f.dest}`),
    '', `== Would run ${ret.commands.length} step(s); ${ret.uacPrompts} admin prompt(s); backups go to ${ret.backupDir}`, ...ret.commands.map((c) => `  [${c.elevated ? 'admin' : 'user '}] ${c.text}`)];
  return { found: det.found, plan: view, import: imp, retire: ret, text: lines.join('\n') };
}

module.exports = { detect, describe, importData, retire, dryRunReport, realEnv, readLegacyPointer };
