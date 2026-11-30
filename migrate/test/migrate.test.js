// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const m = require('..');
const { executeCommand } = require('../retire');

const put = (root, rel, body = 'x') => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };

/** Fake old install in a tmp tree (fake data only). */
function makeTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
  const home = path.join(root, 'home'), pf = path.join(root, 'ProgramFiles'), dev = path.join(home, 'Developer');
  put(pf, 'HarisGift/telemetry/collector.ps1', 'code');
  put(pf, 'PCManager/telemetry/collector.ps1', 'code');
  put(dev, 'Start Here/app/settings.json', '{"theme":"dark"}');
  put(dev, 'Start Here/app/server.ps1', 'code');
  put(dev, 'Start Here/app/telemetry/settings.json', '{}');
  put(dev, 'Start Here/app/telemetry/sessions.json', '[1]');
  put(dev, 'Start Here/app/telemetry/history/2026-11.json', '{}');
  put(dev, 'Start Here/app/telemetry/collector.ps1', 'code');
  put(dev, 'Start Here/app/phone/setup-result.json', '{"ok":1}');
  put(dev, 'Start Here/app/phone/phone-server.ps1', 'code');
  put(dev, 'Game Mode/GameMode.ps1', 'code');
  put(dev, 'AI/AILife/Vault/memory.md', 'remember');
  put(dev, 'AI/AILife/Vault/01 Notes/a.md', 'note');
  put(dev, 'AI/AILife/Life-Importers/state/progress.json', '{}');
  put(dev, 'AI/AILife/Life-Importers/state/.gitkeep', '');
  put(dev, 'AI/AILife/Life-Importers/run_importers.py', 'code');
  put(dev, 'AI/AILife/Voice/voice-settings.json', '{"voice":"x"}');
  put(dev, 'AI/AILife/Voice/voice_service.py', 'code');
  put(home, 'Desktop/Hari\'s Gift.lnk', 'lnk');
  put(home, 'Desktop/Game Mode.lnk', 'lnk');
  put(home, 'Desktop/Unrelated.lnk', 'lnk');
  put(home, 'Desktop/PC Manager.lnk', 'lnk'); put(home, 'Desktop/HariAI.lnk', 'lnk');   // the NEW apps' own shortcuts: never old
  put(home, 'Downloads/harisGift-settings-backup.json', '{"harisGift.nick":"a"}');
  put(root, 'StartMenu/Hari\'s Gift/Hari\'s Gift.lnk', 'lnk');
  return { root, home, pf, dev, desktop: path.join(home, 'Desktop'), downloads: path.join(home, 'Downloads'), startMenuPrograms: path.join(root, 'StartMenu') };
}

/** Fake schtasks: in-memory task list, records every call. */
function fakeSchtasks(names) {
  const tasks = new Set(names);
  const calls = [];
  const run = async (args) => {
    calls.push(args.slice());
    const [op] = args;
    const tn = args[args.indexOf('/TN') + 1];
    if (op === '/Query' && args.includes('/XML')) return tasks.has(tn) ? { code: 0, stdout: `<Task>${tn}</Task>`, stderr: '' } : { code: 1, stdout: '', stderr: 'not found' };
    if (op === '/Query') return { code: 0, stdout: [...tasks, 'MicrosoftEdgeUpdateTaskMachine', 'OneDrive Standalone'].map((t) => `"\\${t}","N/A","Ready"`).join('\r\n'), stderr: '' };
    if (op === '/Delete') { if (!tasks.has(tn)) return { code: 1, stdout: '', stderr: 'nope' }; tasks.delete(tn); return { code: 0, stdout: '', stderr: '' }; }
    return { code: 1, stdout: '', stderr: 'unsupported' };
  };
  return { run, calls, tasks };
}
const envFor = (t, fk, extra = {}) => ({ userHome: t.home, desktop: t.desktop, downloads: t.downloads, startMenuPrograms: t.startMenuPrograms, programFiles: t.pf, schtasks: fk.run, ...extra });
const TASKS = ['HarisGift-Sensors', 'HarisGift-Helper', 'PCManager-Sensors', 'HariAI-Weekly'];

test('detect finds everything and ignores unrelated tasks/shortcuts', async () => {
  const t = makeTree(); const fk = fakeSchtasks(TASKS);
  const det = await m.detect(envFor(t, fk, { localStorageDump: { 'harisGift.nick': 'a', 'other.key': 'b' } }));
  assert.equal(det.found, true);
  assert.deepEqual(det.tasks.sort(), ['HarisGift-Helper', 'HarisGift-Sensors'], 'the NEW app task PCManager-Sensors (no logon trigger) and HariAI-Weekly (unjudged) are never treated as old');
  assert.equal(det.programFiles.length, 1, 'C:Program FilesPCManager is the new app, not old');
  assert.equal(det.startHere.length, 1);
  assert.equal(det.gameMode.length, 1);
  assert.equal(det.shortcuts.length, 2);
  assert.ok(!det.shortcuts.some((s) => s.includes('Unrelated')));
  assert.equal(det.startMenu.length, 1);
  assert.equal(det.vault.length, 1);
  assert.equal(det.importers[0].fileList.join(), 'progress.json');
  assert.equal(det.voice[0].fileList.join(), 'voice-settings.json');
  assert.equal(det.phone[0].fileList.join(), 'setup-result.json');
  assert.ok(det.telemetry[0].fileList.every((f) => !f.endsWith('.ps1')));
  assert.equal(det.telemetry[0].files, 3);
  assert.equal(det.localStorage.keys, 1);
  assert.ok(det.settings.some((s) => s.kind === 'exportedSettings'));
  assert.ok(det.settings.some((s) => s.kind === 'appSettings'));
});

test('detect on a clean PC finds nothing; describe says so', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
  const fk = fakeSchtasks([]);
  const det = await m.detect({ userHome: root, desktop: path.join(root, 'd'), programFiles: path.join(root, 'pf'), schtasks: fk.run });
  assert.equal(det.found, false);
  assert.equal(m.describe(det).found, false);
});

test('describe gives the confirmation text', async () => {
  const t = makeTree(); const det = await m.detect(envFor(t, fakeSchtasks(TASKS)));
  const v = m.describe(det);
  assert.match(v.text, /We found Hari's Gift\./);
  assert.match(v.text, /keep your settings/);
  assert.match(v.text, /notes and memory/);
  assert.match(v.text, /remove the old app/);
  assert.equal(v.needsAdmin, true);
});

test('importData copies, verifies, never touches the source, never overwrites', async () => {
  const t = makeTree(); const det = await m.detect(envFor(t, fakeSchtasks(TASKS), { localStorageDump: { 'harisGift.nick': 'a' } }));
  const dataDir = path.join(t.root, 'newdata');
  put(dataDir, 'vault/memory.md', 'DIFFERENT'); // pre-existing file must survive
  const before = fs.readFileSync(path.join(t.dev, 'AI/AILife/Vault/memory.md'), 'utf8');
  const r = await m.importData(det, { dataDir });
  assert.equal(r.verified, true, r.errors.join());
  assert.equal(fs.readFileSync(path.join(dataDir, 'vault/memory.md'), 'utf8'), 'DIFFERENT');
  assert.equal(fs.readFileSync(path.join(dataDir, 'vault/memory.md.legacy'), 'utf8'), 'remember');
  assert.equal(r.conflicts.length, 1);
  assert.ok(fs.existsSync(path.join(dataDir, 'vault/01 Notes/a.md')));
  assert.ok(fs.existsSync(path.join(dataDir, 'importers/state/progress.json')));
  assert.ok(fs.existsSync(path.join(dataDir, 'voice/voice-settings.json')));
  assert.ok(fs.existsSync(path.join(dataDir, 'phone/setup-result.json')));
  assert.ok(fs.existsSync(path.join(dataDir, 'history/telemetry/history/2026-11.json')));
  assert.ok(fs.existsSync(path.join(dataDir, 'settings/legacy-app-settings.json')));
  assert.ok(fs.existsSync(path.join(dataDir, 'settings/legacy-localstorage.json')));
  assert.ok(!fs.existsSync(path.join(dataDir, 'phone/phone-server.ps1')));
  assert.ok(fs.existsSync(r.manifestPath));
  assert.equal(fs.readFileSync(path.join(t.dev, 'AI/AILife/Vault/memory.md'), 'utf8'), before);
  // idempotent re-run
  const r2 = await m.importData(det, { dataDir });
  assert.equal(r2.verified, true); assert.equal(r2.copied, 0);
});

test('importData dry run writes nothing', async () => {
  const t = makeTree(); const det = await m.detect(envFor(t, fakeSchtasks(TASKS)));
  const dataDir = path.join(t.root, 'newdata');
  const r = await m.importData(det, { dataDir, dryRun: true });
  assert.ok(r.copied > 5);
  assert.ok(!fs.existsSync(dataDir));
});

test('retire dry run (default) changes nothing and lists one admin batch', async () => {
  const t = makeTree(); const fk = fakeSchtasks(TASKS); const det = await m.detect(envFor(t, fk));
  const backupDir = path.join(t.root, 'bk');
  const callsBefore = fk.calls.length;
  const r = await m.retire(det, { backupDir, schtasks: fk.run });
  assert.equal(r.dryRun, true);
  assert.equal(r.uacPrompts, 1);
  assert.equal(fk.calls.length, callsBefore);
  assert.equal(fk.tasks.size, TASKS.length);
  assert.ok(fs.existsSync(path.join(t.pf, 'HarisGift')));
  assert.ok(!fs.existsSync(backupDir));
  assert.match(r.script, /schtasks\.exe \/Delete \/TN 'HarisGift-Sensors' \/F/);
  assert.ok(r.commands.every((c) => !/Vault|Life-Importers/.test(c.path || c.src || '')));
  // backups precede removals
  const firstRemove = r.commands.findIndex((c) => c.type === 'remove' || c.type === 'task-delete');
  assert.ok(r.commands.slice(firstRemove).every((c) => c.type === 'remove' || c.type === 'task-delete'));
});

test('retire refuses without a verified import', async () => {
  const t = makeTree(); const fk = fakeSchtasks(TASKS); const det = await m.detect(envFor(t, fk));
  const r = await m.retire(det, { backupDir: path.join(t.root, 'bk'), schtasks: fk.run, dryRun: false, importResult: { verified: false } });
  assert.match(r.errors[0], /not verified/);
  assert.equal(fk.tasks.size, TASKS.length);
  assert.ok(fs.existsSync(path.join(t.pf, 'HarisGift')));
});

test('retire for real (fake runner): backs up, removes, one elevated batch, data kept', async () => {
  const t = makeTree(); const fk = fakeSchtasks(TASKS); const det = await m.detect(envFor(t, fk));
  const dataDir = path.join(t.root, 'newdata'); const backupDir = path.join(t.root, 'bk');
  const imp = await m.importData(det, { dataDir });
  let elevations = 0;
  const elevate = async ({ commands, scriptPath }) => { elevations++; assert.ok(fs.existsSync(scriptPath)); for (const c of commands) await executeCommand(c, { schtasks: fk.run }); return { code: 0 }; };
  const adminDir = path.join(t.root, 'adm', 'stage1');
  const r = await m.retire(det, { backupDir, adminDir, schtasks: fk.run, dryRun: false, importResult: imp, elevate });
  assert.deepEqual(r.errors, []);
  assert.equal(elevations, 1);
  assert.equal(r.retired, true);
  assert.deepEqual([...fk.tasks].sort(), ['HariAI-Weekly', 'PCManager-Sensors'], 'only the old HarisGift tasks are removed; shared names without a logon trigger stay');
  assert.ok(!fs.existsSync(path.join(t.pf, 'HarisGift')));
  assert.ok(!fs.existsSync(path.join(t.dev, 'Start Here/app')));
  assert.ok(!fs.existsSync(path.join(t.desktop, 'Hari\'s Gift.lnk')));
  assert.ok(fs.existsSync(path.join(t.desktop, 'Unrelated.lnk')));
  // backups exist; vault + importer state untouched
  assert.ok(fs.existsSync(path.join(backupDir, 'tasks/HarisGift-Sensors.xml')));
  assert.ok(fs.existsSync(path.join(backupDir, 'ProgramFiles-HarisGift/telemetry/collector.ps1')));
  assert.ok(fs.existsSync(path.join(backupDir, 'StartHere-app/settings.json')));
  assert.ok(fs.existsSync(path.join(t.dev, 'AI/AILife/Vault/memory.md')));
  assert.ok(fs.existsSync(path.join(t.dev, 'AI/AILife/Life-Importers/state/progress.json')));
  // second run: nothing left to find
  assert.equal((await m.detect(envFor(t, fk))).tasks.length, 0);
});

test('failed elevated batch is reported and leaves things in place', async () => {
  const t = makeTree(); const fk = fakeSchtasks(TASKS); const det = await m.detect(envFor(t, fk));
  const r = await m.retire(det, { backupDir: path.join(t.root, 'bk'), adminDir: path.join(t.root, 'adm', 'x'), schtasks: fk.run, dryRun: false, importResult: { verified: true }, elevate: async () => ({ code: 1223 }) });
  assert.equal(r.retired, false);
  assert.match(r.errors.join(), /1223/);
  assert.equal(fk.tasks.size, TASKS.length);
});

test('dryRunReport is readable and changes nothing', async () => {
  const t = makeTree(); const fk = fakeSchtasks(TASKS); const det = await m.detect(envFor(t, fk));
  const rep = await m.dryRunReport(det, { dataDir: path.join(t.root, 'nd'), backupDir: path.join(t.root, 'bk') });
  assert.match(rep.text, /Would copy \d+ file/);
  assert.match(rep.text, /1 admin prompt/);
  assert.ok(!fs.existsSync(path.join(t.root, 'nd')));
  assert.equal(fk.tasks.size, TASKS.length);
});

test('shared task names: logon-trigger PCManager-Helper is old, on-demand PCManager-Sensors is not; unreadable tasks are kept', async () => {
  const t = makeTree();
  const xml = { 'PCManager-Helper': '<Task><Triggers><LogonTrigger/></Triggers></Task>', 'PCManager-Sensors': '<Task><Actions><Exec>C:/Program Files/PCManager/x.exe</Exec></Actions></Task>', 'HariAI-Old': '<Task><Exec>C:/Users/a/Developer/Start Here/app/x.ps1</Exec></Task>' };
  const run = async (args) => {
    const tn = args[args.indexOf('/TN') + 1];
    if (args.includes('/XML')) return xml[tn] ? { code: 0, stdout: xml[tn], stderr: '' } : { code: 1, stdout: '', stderr: 'x' };
    return { code: 0, stdout: Object.keys(xml).concat('HarisGift-Sensors', 'HariAI-Unreadable').map((n) => `"${String.fromCharCode(92)}${n}","N/A","Ready"`).join('\r\n'), stderr: '' };
  };
  const det = await m.detect(envFor(t, { run }));
  assert.deepEqual(det.tasks.sort(), ['HariAI-Old', 'HarisGift-Sensors', 'PCManager-Helper']);
  assert.ok(!det.shortcuts.some((s) => /PC Manager|HariAI/.test(path.basename(s))), "new apps' shortcuts are never retired");
});

test('elevation passes the script IN MEMORY (-EncodedCommand): no -File, no script on disk to swap; sha256 is streamed and exact', () => {
  const { elevateCommand, buildElevatedScript } = require('../retire');
  const script = buildElevatedScript([{ type: 'task-delete', task: 'HarisGift-Sensors', text: 't' }], { adminDir: 'C:/Program Files/PCManager/migration/s 1' });
  const c = elevateCommand(script);
  assert.ok(/-EncodedCommand/.test(c) && !/'-File'/.test(c));
  const enc = /'-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(c)[1];
  assert.equal(Buffer.from(enc, 'base64').toString('utf16le'), script, 'the encoded command IS the generated script');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sha-')), 'big.bin'); fs.writeFileSync(f, Buffer.alloc(300000, 7));
  assert.equal(require('../util').sha256(f), require('node:crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex'));
});

test('the elevated script refuses to write through a link in ANY path component (junction test, real PowerShell)', () => {
  const { buildElevatedScript } = require('../retire');
  const { spawnSync } = require('node:child_process');
  const ps = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'junc-'));
  const real = path.join(root, 'real'); fs.mkdirSync(real);
  const link = path.join(root, 'link');
  const mk = spawnSync('cmd.exe', ['/c', 'mklink', '/J', link, real], { encoding: 'utf8' });
  assert.equal(mk.status, 0, mk.stderr || mk.stdout);
  // the junction is an ANCESTOR of the backup destination, not the leaf
  const script = buildElevatedScript([{ type: 'copy', src: path.join(root, 'src'), dest: path.join(link, 'deep', 'backup'), text: 'copy' }], { adminDir: path.join(root, 'adm', 's1'), adminRoot: path.join(root, 'adm'), acl: false });
  fs.mkdirSync(path.join(root, 'src')); fs.writeFileSync(path.join(root, 'src', 'a.txt'), 'x');
  const f = path.join(root, 's.ps1'); fs.writeFileSync(f, '\ufeff' + script, 'utf8');
  const r = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8' });
  assert.ok(!fs.existsSync(path.join(real, 'deep')), 'nothing was written through the junction');
  const log = fs.existsSync(path.join(root, 'adm', 's1', 'retire-elevated.log')) ? fs.readFileSync(path.join(root, 'adm', 's1', 'retire-elevated.log'), 'utf8') : '';
  assert.match(log + r.stdout + r.stderr, /refusing to write through a link/);
});

function runRetireScript(root, cmds, extra = {}) {
  const { buildElevatedScript } = require('../retire');
  const { spawnSync } = require('node:child_process');
  const ps = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = buildElevatedScript(cmds, { adminDir: path.join(root, 'adm', 's1'), adminRoot: path.join(root, 'adm'), acl: false, ...extra });
  const f = path.join(root, 's.ps1'); fs.writeFileSync(f, '﻿' + script, 'utf8');
  const r = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8' });
  const logf = path.join(root, 'adm', 's1', 'retire-elevated.log');
  return r.stdout + r.stderr + (fs.existsSync(logf) ? fs.readFileSync(logf, 'utf8') : '');
}

test('retire (security review 3, MED 4): an elevated backup goes to the admin staging folder, never into the user backup folder; the user side copies it across', async () => {
  const t = makeTree(); const fk = fakeSchtasks(TASKS); const det = await m.detect(envFor(t, fk));
  const backupDir = path.join(t.root, 'bk'); const adminDir = path.join(t.root, 'adm', 'st');
  const rep = await m.retire(det, { backupDir, adminDir, dryRun: true });
  for (const c of rep.commands.filter((x) => x.elevated && (x.type === 'task-export' || x.type === 'copy'))) assert.ok(c.dest.startsWith(adminDir), 'elevated destination is in the admin folder: ' + c.dest);
  assert.ok(!rep.script.includes(backupDir), 'the elevated script never names the user backup folder');
  assert.throws(() => require('../retire').buildElevatedScript([], {}), /adminDir is required/);
});

test('the elevated retire script refuses a file symlink at the leaf, a pre-existing staging folder, a foreign task name and a path outside Program Files (real PowerShell)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-'));
  // staging folder already exists (somebody prepared it)
  fs.mkdirSync(path.join(root, 'adm', 's1'), { recursive: true });
  assert.match(runRetireScript(root, [{ type: 'task-delete', task: 'HarisGift-Sensors', text: 't' }]), /staging folder already exists/);
  fs.rmSync(path.join(root, 'adm'), { recursive: true, force: true });
  // foreign task name (not PCManager-/HarisGift-/HariAI-)
  assert.match(runRetireScript(root, [{ type: 'task-export', task: 'Microsoft\Windows\Defrag', dest: path.join(root, 'adm', 's1', 'tasks', 'x.xml'), text: 't' }]), /refusing task name/);
  fs.rmSync(path.join(root, 'adm'), { recursive: true, force: true });
  // removal outside Program Files
  fs.mkdirSync(path.join(root, 'victim')); fs.writeFileSync(path.join(root, 'victim', 'a.txt'), 'x');
  assert.match(runRetireScript(root, [{ type: 'remove', path: path.join(root, 'victim'), text: 't' }]), /outside Program Files/);
  assert.ok(fs.existsSync(path.join(root, 'victim', 'a.txt')));
  fs.rmSync(path.join(root, 'adm'), { recursive: true, force: true });
  // staging outside the allowed root
  assert.match(runRetireScript(root, [], { adminDir: path.join(root, 'elsewhere', 's1') }), /staging folder is not under/);
});

test('retire script text: the leaf of every export is link-checked', () => {
  const { buildElevatedScript } = require('../retire');
  const s = buildElevatedScript([{ type: 'task-export', task: 'HarisGift-Sensors', dest: 'C:/Program Files/PCManager/migration/s/tasks/HarisGift-Sensors.xml', text: 't' }], { adminDir: 'C:/Program Files/PCManager/migration/s' });
  assert.ok(s.includes("Assert-NoLink 'C:/Program Files/PCManager/migration/s/tasks/HarisGift-Sensors.xml'\r\nschtasks"), 'the leaf is checked right before the write');
});
