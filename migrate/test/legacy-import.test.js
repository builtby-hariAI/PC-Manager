// Built by Hari - MIT License
'use strict';
// Import from the backup the USB one-click setup leaves behind (legacy-import.json). Tmp tree only, fake schtasks, fake elevation: nothing here touches this PC.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const m = require('..');
const { readLegacyPointer } = require('../legacy-pointer');
const { buildCommands } = require('../retire');
const firstrun = require('../../electron/firstrun');

const put = (root, rel, body = 'x') => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };

function makeTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-import-'));
  const home = path.join(root, 'home');
  const localAppData = path.join(home, 'AppData', 'Local');
  const backup = path.join(home, 'Documents', "Hari's Gift backup 2026-12-01");
  put(backup, 'Start Here/app/settings.json', '{"theme":"dark"}');
  put(backup, 'Start Here/app/server.ps1', 'code');
  put(backup, 'Start Here/app/telemetry/sessions.json', '[1]');
  put(backup, 'Start Here/app/phone/pairing.json', '{"p":1}');
  put(backup, 'Game Mode/keep.json', '{}');
  put(backup, 'AI/AILife/Vault/memory.md', 'remember');
  put(backup, 'AI/AILife/Voice/voice-settings.json', '{"v":1}');
  put(backup, 'shortcuts/Hari\'s Gift.lnk', 'lnk');
  put(backup, 'tasks/HarisGift-Sensors.xml', '<Task/>');
  put(backup, 'README.txt', 'readme');
  const pointer = {
    schema: 1, source: 'hari-apps-usb', createdAt: '2026-12-01T10:00:00Z', backupDir: backup,
    startHereDirs: [path.join(backup, 'Start Here')], aiRoots: [path.join(backup, 'AI')], gameModeDir: path.join(backup, 'Game Mode'),
  };
  const pointerPath = path.join(localAppData, 'HariApps', 'legacy-import.json');
  const writePointer = (p) => { fs.mkdirSync(path.dirname(pointerPath), { recursive: true }); fs.writeFileSync(pointerPath, typeof p === 'string' ? p : JSON.stringify(p)); };
  writePointer(pointer);
  return { root, home, localAppData, backup, pointer, pointerPath, writePointer, userData: path.join(root, 'userData') };
}

function fakeSchtasks() {
  const calls = [];
  const run = async (args) => { calls.push(args); return { code: 0, stdout: '', stderr: '' }; };
  return { run, calls };
}
const baseEnv = (t, extra = {}) => ({ userHome: t.home, desktop: path.join(t.home, 'Desktop'), downloads: path.join(t.home, 'Downloads'), startMenuPrograms: path.join(t.root, 'StartMenu'), programFiles: path.join(t.root, 'ProgramFiles'), schtasks: fakeSchtasks().run, ...extra });
const readEnv = (t) => { const r = readLegacyPointer({ userHome: t.home, localAppData: t.localAppData }); return r; };
const envFromPointer = (t) => {
  const r = readEnv(t); assert.equal(r.ok, true, r.reason);
  return baseEnv(t, { startHereDirs: r.pointer.startHereDirs, aiRoots: r.pointer.aiRoots, gameModeDir: r.pointer.gameModeDir, backupDirs: [r.pointer.backupDir] });
};
function fingerprint(root) {
  const out = {};
  (function rec(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); out[path.relative(root, p)] = e.isDirectory() ? 'dir' : crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); if (e.isDirectory()) rec(p); } })(root);
  return out;
}

test('the pointer is honoured: realEnv adds startHereDirs/aiRoots, detect finds the backup, import copies it', async () => {
  const t = makeTree();
  const saved = { u: process.env.USERPROFILE, l: process.env.LOCALAPPDATA };
  process.env.USERPROFILE = t.home; process.env.LOCALAPPDATA = t.localAppData;
  let env;
  try { env = m.realEnv(); } finally { for (const [k, v] of [['USERPROFILE', saved.u], ['LOCALAPPDATA', saved.l]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  assert.deepEqual(env.startHereDirs, [path.join(t.backup, 'Start Here')]);
  assert.deepEqual(env.aiRoots, [path.join(t.backup, 'AI')]);
  assert.equal(env.gameModeDir, path.join(t.backup, 'Game Mode'));
  assert.deepEqual(env.backupDirs, [t.backup]);

  const det = await m.detect({ ...env, schtasks: fakeSchtasks().run });
  assert.equal(det.found, true);
  assert.equal(det.startHere.length, 1);
  assert.ok(det.startHere.every((s) => s.fromBackup));
  assert.ok(det.vault.length === 1 && det.vault[0].fromBackup);
  assert.equal(det.voice.length, 1);
  assert.equal(det.settings.some((s) => s.kind === 'appSettings'), true);
  assert.deepEqual(det.tasks, []);          // the tasks/*.xml and shortcuts/ in the backup are not live tasks or shortcuts
  assert.deepEqual(det.shortcuts, []);
  assert.deepEqual(det.programFiles, []);

  const dataDir = path.join(t.userData, 'imported');
  const imp = await m.importData(det, { dataDir });
  assert.equal(imp.verified, true);
  assert.equal(fs.readFileSync(path.join(dataDir, 'settings', 'legacy-app-settings.json'), 'utf8'), '{"theme":"dark"}');
  assert.equal(fs.readFileSync(path.join(dataDir, 'vault', 'memory.md'), 'utf8'), 'remember');
  assert.ok(fs.existsSync(path.join(dataDir, 'history', 'telemetry', 'sessions.json')));
});

test('no pointer: nothing added', () => {
  const t = makeTree(); fs.rmSync(t.pointerPath);
  const r = readEnv(t); assert.equal(r.ok, false); assert.equal(r.missing, true);
});

test('bad or malicious pointers are ignored', () => {
  const t = makeTree();
  const outside = path.join(t.root, 'outside'); fs.mkdirSync(outside, { recursive: true });
  const sh = path.join(t.backup, 'Start Here');
  const cases = {
    'wrong schema': { ...t.pointer, schema: 2 },
    'schema as string': { ...t.pointer, schema: '1' },
    'no schema': (() => { const p = { ...t.pointer }; delete p.schema; return p; })(),
    'bad JSON': '{ not json',
    'not an object': '[1,2]',
    'relative backupDir': { ...t.pointer, backupDir: 'Documents\\Hari\'s Gift backup 2026-12-01' },
    'traversal in backupDir': { ...t.pointer, backupDir: t.backup + '/../../..' },
    'traversal in startHereDirs': { ...t.pointer, startHereDirs: [sh + '/../../../outside'] },
    'dot-dot that stays inside is still refused': { ...t.pointer, startHereDirs: [t.backup + '/AI/../Start Here'] },
    'startHereDirs outside backupDir': { ...t.pointer, startHereDirs: [outside] },
    'startHereDirs is backupDir itself': { ...t.pointer, startHereDirs: [t.backup] },
    'sibling with the backup name as prefix': { ...t.pointer, startHereDirs: [t.backup + ' (2)'] },
    'aiRoots outside backupDir': { ...t.pointer, aiRoots: [outside] },
    'gameModeDir outside backupDir': { ...t.pointer, gameModeDir: outside },
    'backupDir outside the profile': (() => { const b = path.join(t.root, "Hari's Gift backup elsewhere"); fs.mkdirSync(path.join(b, 'Start Here', 'app'), { recursive: true }); return { ...t.pointer, backupDir: b, startHereDirs: [path.join(b, 'Start Here')], aiRoots: [], gameModeDir: '' }; })(),
    'backupDir is the profile': { ...t.pointer, backupDir: t.home },
    'backupDir is not a Hari\'s Gift backup folder': (() => { const b = path.join(t.home, 'Documents'); return { ...t.pointer, backupDir: b, startHereDirs: [], aiRoots: [], gameModeDir: '' }; })(),
    'UNC path': { ...t.pointer, backupDir: '\\\\server\\share\\Hari\'s Gift backup x' },
    'device path': { ...t.pointer, backupDir: '\\\\?\\' + t.backup },
    'NUL in path': { ...t.pointer, startHereDirs: [sh + '\0x'] },
    'startHereDirs not an array': { ...t.pointer, startHereDirs: sh },
    'startHereDirs entry not a string': { ...t.pointer, startHereDirs: [42] },
    'missing folder': { ...t.pointer, startHereDirs: [path.join(t.backup, 'Start Here Nope')] },
  };
  for (const [name, body] of Object.entries(cases)) {
    t.writePointer(body);
    const r = readEnv(t);
    assert.equal(r.ok, false, 'should be ignored: ' + name);
  }
  t.writePointer(t.pointer);
  assert.equal(readEnv(t).ok, true, 'the good pointer still works');
});

test('a pointer file over 64 KB is ignored', () => {
  const t = makeTree();
  t.writePointer(JSON.stringify({ ...t.pointer, pad: 'x'.repeat(70 * 1024) }));
  assert.ok(fs.statSync(t.pointerPath).size > 64 * 1024);
  assert.equal(readEnv(t).ok, false);
  // just under the limit is fine
  t.writePointer(JSON.stringify({ ...t.pointer, pad: 'x'.repeat(60 * 1024) }));
  assert.equal(readEnv(t).ok, true);
});

test('junctions are ignored: inside the backup, as the backup, and on the way to it', () => {
  const t = makeTree();
  const outside = path.join(t.root, 'outside'); put(outside, 'app/settings.json', '{"stolen":1}');
  // 1. a Start Here that is a junction to a folder outside the backup
  fs.rmSync(path.join(t.backup, 'Start Here'), { recursive: true, force: true });
  fs.symlinkSync(outside, path.join(t.backup, 'Start Here'), 'junction');
  assert.equal(readEnv(t).ok, false, 'junction as startHereDirs entry');
  fs.rmSync(path.join(t.backup, 'Start Here'), { recursive: false, force: true });
  fs.mkdirSync(path.join(t.backup, 'Start Here'));
  assert.equal(readEnv(t).ok, true);
  // 2. a parent folder inside the backup that is a junction
  fs.mkdirSync(path.join(t.backup, 'Linked'));
  fs.symlinkSync(outside, path.join(t.backup, 'Linked', 'Start Here'), 'junction');
  t.writePointer({ ...t.pointer, startHereDirs: [path.join(t.backup, 'Linked', 'Start Here', 'app')] });
  assert.equal(readEnv(t).ok, false, 'path through a junction');
  // 3. the backup folder itself is a junction
  const link = path.join(t.home, 'Documents', "Hari's Gift backup linked");
  fs.symlinkSync(outside, link, 'junction');
  t.writePointer({ ...t.pointer, backupDir: link, startHereDirs: [path.join(link, 'app')], aiRoots: [], gameModeDir: '' });
  assert.equal(readEnv(t).ok, false, 'backupDir is a junction');
  // 4. the Documents folder is a junction to somewhere else (the backup is "inside the profile" only by name)
  const realDocs = path.join(t.root, 'elsewhere'); fs.mkdirSync(path.join(realDocs, "Hari's Gift backup 2026-12-02", 'Start Here'), { recursive: true });
  fs.mkdirSync(path.join(t.home, 'Redirected'), { recursive: true });
  fs.rmSync(path.join(t.home, 'Redirected'), { recursive: true });
  fs.symlinkSync(realDocs, path.join(t.home, 'Redirected'), 'junction');
  const b2 = path.join(t.home, 'Redirected', "Hari's Gift backup 2026-12-02");
  t.writePointer({ ...t.pointer, backupDir: b2, startHereDirs: [path.join(b2, 'Start Here')], aiRoots: [], gameModeDir: '' });
  assert.equal(readEnv(t).ok, false, 'backupDir reached through a junction');
});

test('retire() with only a backup removes, moves and changes nothing (no tasks, no Program Files, no shortcuts either)', async () => {
  const t = makeTree();
  const env = envFromPointer(t);
  const det = await m.detect(env);
  const before = fingerprint(t.backup);
  const pbefore = fs.readFileSync(t.pointerPath, 'utf8');
  assert.equal(buildCommands(det, { backupDir: path.join(t.userData, 'bk'), adminDir: path.join(t.userData, 'adm') }).length, 0);

  const fk = fakeSchtasks();
  const dry = await m.retire(det, { backupDir: path.join(t.userData, 'bk'), dryRun: true });
  assert.equal(dry.commands.length, 0);
  assert.equal(dry.uacPrompts, 0);
  const rep = await m.retire(det, { backupDir: path.join(t.userData, 'bk'), importResult: { verified: true }, schtasks: fk.run, elevate: async () => { throw new Error('must not elevate'); }, dryRun: false });
  assert.deepEqual(rep.errors, []);
  assert.equal(rep.retired, true);
  assert.equal(fk.calls.filter((c) => c[0] === '/Delete').length, 0, 'no task was deleted');
  assert.deepEqual(fingerprint(t.backup), before);
  assert.equal(fs.readFileSync(t.pointerPath, 'utf8'), pbefore);
});

test('retire() still refuses to touch a backup even if the fromBackup marks are lost', async () => {
  const t = makeTree();
  const det = await m.detect(envFromPointer(t));
  for (const k of ['startHere', 'gameMode']) for (const it of det[k]) delete it.fromBackup;   // simulate a bug upstream
  assert.ok(det.startHere.length > 0);
  const before = fingerprint(t.backup);
  const cmds = buildCommands(det, { backupDir: path.join(t.userData, 'bk'), adminDir: path.join(t.userData, 'adm') });
  assert.equal(cmds.length, 0, 'the guard drops every command that points into, or around, a backup');
  const rep = await m.retire(det, { backupDir: path.join(t.userData, 'bk'), importResult: { verified: true }, schtasks: fakeSchtasks().run, dryRun: false });
  assert.deepEqual(rep.errors, []);
  assert.deepEqual(fingerprint(t.backup), before);
});

test('with the old app still present AND a backup, only the live app is retired', async () => {
  const t = makeTree();
  const dev = path.join(t.home, 'Developer');
  put(dev, 'Start Here/app/settings.json', '{"live":1}');
  put(dev, 'Start Here/app/server.ps1', 'code');
  const det = await m.detect(envFromPointer(t));
  assert.equal(det.startHere.length, 2);
  const cmds = buildCommands(det, { backupDir: path.join(t.userData, 'bk'), adminDir: path.join(t.userData, 'adm') });
  const targets = cmds.flatMap((c) => [c.path, c.src]).filter(Boolean);
  assert.ok(targets.every((p) => !p.startsWith(t.backup)), 'no command points into the backup');
  assert.ok(targets.some((p) => p === path.join(dev, 'Start Here', 'app')));
});

test('describe(): a backup-only find reads as an import and promises to leave the backup alone', async () => {
  const t = makeTree();
  const view = m.describe(await m.detect(envFromPointer(t)));
  assert.equal(view.found, true);
  assert.deepEqual(view.remove, []);
  assert.match(view.text, /backup/i);
  assert.match(view.text, /stays exactly as it is/);
  assert.equal(view.needsAdmin, false);
});

test('first run: the import is offered when only the backup exists, runs once, and leaves the backup and the pointer alone', async () => {
  const t = makeTree();
  const before = fingerprint(t.backup); const pbefore = fs.readFileSync(t.pointerPath, 'utf8');
  let confirms = 0, shown, elevations = 0;
  const opts = { userData: t.userData, env: envFromPointer(t), elevate: async () => { elevations++; return { code: 0 }; }, adminDir: path.join(t.userData, 'adm', 'st'), confirm: async (v) => { confirms++; shown = v; return 'migrate'; } };

  const r = await firstrun.run(opts);
  assert.equal(confirms, 1);
  assert.equal(shown.found, true);
  assert.equal(r.status, 'retired');
  assert.equal(elevations, 0);
  assert.equal(fs.readFileSync(path.join(t.userData, 'imported', 'settings', 'legacy-app-settings.json'), 'utf8'), '{"theme":"dark"}');
  assert.ok(fs.existsSync(path.join(t.userData, 'HariAI-handoff', 'vault', 'memory.md')), 'AI notes go to the handoff folder');
  const state = firstrun.readState(t.userData);
  assert.equal(state.migration, 'done'); assert.equal(state.retired, true);
  assert.deepEqual(state.backups, [t.backup]);

  const after1 = fingerprint(t.userData);
  const r2 = await firstrun.run(opts);
  assert.equal(r2.status, 'already-done');
  assert.equal(confirms, 1, 'not asked again');
  assert.deepEqual(fingerprint(t.userData), after1, 'a second launch changes nothing');
  assert.deepEqual(fingerprint(t.backup), before);
  assert.equal(fs.readFileSync(t.pointerPath, 'utf8'), pbefore);
});

test('first run: postponing keeps offering the import; an earlier nothing-found does not hide a new backup', async () => {
  const t = makeTree();
  let confirms = 0;
  const env = envFromPointer(t);
  const later = await firstrun.run({ userData: t.userData, env, confirm: async () => { confirms++; return 'later'; } });
  assert.equal(later.status, 'later');
  assert.equal(firstrun.readState(t.userData), null, 'nothing recorded, so it is offered again');

  // an earlier launch found nothing (no pointer yet); now the backup shows up
  const t2 = makeTree(); fs.rmSync(t2.pointerPath);
  const plain = baseEnv(t2);
  const first = await firstrun.run({ userData: t2.userData, env: plain, confirm: async () => 'migrate' });
  assert.equal(first.status, 'nothing-found');
  t2.writePointer(t2.pointer);
  let asked = 0;
  const second = await firstrun.run({ userData: t2.userData, env: envFromPointer(t2), confirm: async () => { asked++; return 'migrate'; } });
  assert.equal(asked, 1);
  assert.equal(second.status, 'retired');
  const third = await firstrun.run({ userData: t2.userData, env: envFromPointer(t2), confirm: async () => { asked++; return 'migrate'; } });
  assert.equal(third.status, 'already-done');
  assert.equal(asked, 1);
});
