// Built by Hari - MIT License
'use strict';
const { fs, path, exists, isDir, walk, sizeOf, isInside } = require('./util');
const N = require('./names');

/**
 * env (all injected, so tests use a tmp tree and a fake schtasks):
 *   userHome, desktop, startMenuPrograms, programFiles, devDir?, startHereDirs?[], aiRoots?[], downloads?
 *   schtasks: async (args) => { code, stdout, stderr }
 *   localStorageDump?: { key: value }  keys the Electron app read from the old browser profile (optional)
 * Read-only: detect() never writes or deletes.
 */
async function listTasks(schtasks) {
  if (!schtasks) return [];
  let r; try { r = await schtasks(['/Query', '/FO', 'CSV', '/NH']); } catch { return []; }
  if (!r || r.code !== 0) return [];
  const names = new Set();
  for (const line of String(r.stdout).split(/\r?\n/)) {
    const m = /^"([^"]+)"/.exec(line.trim());
    if (m) names.add(m[1].replace(/^\\/, ''));
  }
  const cand = [...names].filter((n) => N.taskPrefixes.some((p) => n.startsWith(p)));
  const out = [];
  for (const n of cand) {
    if (n.startsWith(N.alwaysOldTaskPrefix)) { out.push(n); continue; }
    let x; try { x = await schtasks(['/Query', '/TN', n, '/XML']); } catch { continue; }
    // shared names (PCManager-Sensors...) are old only with a logon trigger or a path under the old "Start Here"; if we cannot judge, we keep it
    if (x && x.code === 0 && (/<LogonTrigger/i.test(x.stdout) || /Start Here/i.test(x.stdout))) out.push(n);
  }
  return out;
}

function folderItem(kind, dir, extra = {}) {
  const files = walk(dir);
  return { kind, path: dir, files: files.length, bytes: sizeOf(files, dir), ...extra };
}
function fileSet(kind, dir, files) {
  return { kind, path: dir, fileList: files, files: files.length, bytes: sizeOf(files, dir) };
}
function readDir(dir) { try { return fs.readdirSync(dir); } catch { return []; } }

async function detect(env) {
  const dev = env.devDir || path.join(env.userHome, 'Developer');
  const found = { tasks: [], shortcuts: [], programFiles: [], startHere: [], gameMode: [], startMenu: [],
    settings: [], localStorage: null, vault: [], importers: [], voice: [], phone: [], telemetry: [] };

  found.tasks = await listTasks(env.schtasks);

  for (const d of N.programFilesDirs) {
    const p = path.join(env.programFiles, d);
    if (isDir(p)) found.programFiles.push(folderItem('programFiles', p, { hasTelemetry: isDir(path.join(p, 'telemetry')) }));
  }

  for (const sh of new Set([path.join(dev, N.startHereName), ...(env.startHereDirs || [])])) {
    const app = path.join(sh, 'app');
    if (!isDir(app)) continue;
    found.startHere.push(folderItem('startHere', sh, { appDir: app }));
    const st = path.join(app, 'settings.json');
    if (exists(st)) found.settings.push({ kind: 'appSettings', path: st });
    const tel = path.join(app, 'telemetry');
    if (isDir(tel)) {
      const files = walk(tel).filter((f) => N.telemetryDataFiles.includes(f) || N.telemetryDataDirs.includes(f.split('/')[0]));
      if (files.length) found.telemetry.push(fileSet('telemetry', tel, files));
    }
    const ph = path.join(app, 'phone');
    if (isDir(ph)) {
      const files = walk(ph).filter((f) => /\.json$/i.test(f) && !/package|manifest/i.test(f));
      if (files.length) found.phone.push(fileSet('phone', ph, files));
    }
  }
  for (const gm of new Set([path.join(dev, N.gameModeName), env.gameModeDir].filter(Boolean))) {
    if (isDir(gm) && found.startHere.length) found.gameMode.push(folderItem('gameMode', gm));
  }

  // AI add-on: <aiRoot>\AILife\{Vault, Life-Importers\state, Voice}
  const seen = new Set();
  for (const root of new Set([path.join(dev, 'AI'), ...(env.aiRoots || [])])) {
    for (const life of [path.join(root, 'AILife'), root]) {
      const vault = path.join(life, 'Vault');
      if (isDir(vault) && !seen.has(vault)) { seen.add(vault); found.vault.push(folderItem('vault', vault)); }
      const state = path.join(life, 'Life-Importers', 'state');
      const sf = walk(state).filter((f) => f !== '.gitkeep');
      if (sf.length && !seen.has(state)) { seen.add(state); found.importers.push(fileSet('importers', state, sf)); }
      const voice = path.join(life, 'Voice');
      const vf = walk(voice).filter((f) => /\.(json|ya?ml|toml|ini)$/i.test(f));
      if (vf.length && !seen.has(voice)) { seen.add(voice); found.voice.push(fileSet('voice', voice, vf)); }
    }
  }

  // shortcuts (by name; .lnk targets are not parsed)
  for (const dir of [env.desktop, env.startMenuPrograms].filter(Boolean)) {
    for (const f of readDir(dir)) {
      if (N.shortcutRegex.test(f) || (f === N.gameModeShortcut && (found.gameMode.length || found.startHere.length))) found.shortcuts.push(path.join(dir, f));
    }
  }
  if (env.startMenuPrograms) for (const f of N.startMenuFolders) { const p = path.join(env.startMenuPrograms, f); if (isDir(p)) found.startMenu.push(p); }

  // exported settings files
  for (const dir of [env.downloads, env.desktop, env.userHome, ...found.startHere.map((s) => s.path)].filter(Boolean)) {
    for (const f of readDir(dir)) if (N.exportedSettingsRegex.test(f)) found.settings.push({ kind: 'exportedSettings', path: path.join(dir, f) });
  }
  if (env.localStorageDump) {
    const keys = Object.keys(env.localStorageDump).filter((k) => N.localStorageKeyRegex.test(k));
    if (keys.length) found.localStorage = { kind: 'localStorage', keys: keys.length, data: Object.fromEntries(keys.map((k) => [k, env.localStorageDump[k]])) };
  }

  // Folders that live inside a backup the USB setup made (env.backupDirs, from the validated legacy-import.json pointer) are import-only: they are marked
  // fromBackup so retire()/describe() never treat them as old code to remove. Nothing under a backup is ever a removal, move or change target.
  const backupDirs = (env.backupDirs || []).filter(Boolean);
  if (backupDirs.length) {
    for (const k of ['startHere', 'gameMode', 'vault', 'importers', 'voice', 'phone', 'telemetry']) {
      for (const it of found[k]) if (backupDirs.some((b) => isInside(b, it.path))) it.fromBackup = true;
    }
    for (const it of found.settings) if (backupDirs.some((b) => isInside(b, it.path))) it.fromBackup = true;
  }

  const any = Object.values(found).some((v) => (Array.isArray(v) ? v.length : !!v));
  return { found: any, detectedAt: new Date().toISOString(), backupDirs, env: { programFiles: env.programFiles, desktop: env.desktop, devDir: dev }, ...found };
}

module.exports = { detect, listTasks };
