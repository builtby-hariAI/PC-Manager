// Built by Hari - MIT License
'use strict';
// First-launch migration on a FIXTURE copy of an old Hari's Gift install (tmp tree, fake schtasks, fake elevation). Nothing here touches this PC.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const firstrun = require('..');
const { executeCommand } = require('../../../migrate/retire');
const handoff = require('../ai-handoff');

const put = (root, rel, body = 'x') => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };

function makeTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'firstrun-'));
  const home = path.join(root, 'home'), pf = path.join(root, 'ProgramFiles'), dev = path.join(home, 'Developer');
  put(pf, 'HarisGift/telemetry/collector.ps1', 'code');
  put(dev, 'Start Here/app/settings.json', '{"theme":"dark"}');
  put(dev, 'Start Here/app/server.ps1', 'code');
  put(dev, 'Start Here/app/telemetry/sessions.json', '[1]');
  put(dev, 'Game Mode/GameMode.ps1', 'code');
  put(dev, 'AI/AILife/Vault/memory.md', 'remember');
  put(dev, 'AI/AILife/Vault/01 Notes/a.md', 'note');
  put(dev, 'AI/AILife/Life-Importers/state/progress.json', '{}');
  put(dev, 'AI/AILife/Voice/voice-settings.json', '{"voice":"x"}');
  put(home, "Desktop/Hari's Gift.lnk", 'lnk');
  put(dev, 'Start Here/changes.json', JSON.stringify([{ date: '2026-12-01', area: 'Windows', what: 'Turned on restore points' }]));
  put(dev, 'Start Here/app/gift-config.json', JSON.stringify({ noteText: 'Hi, enjoy!' }));
  return { root, home, pf, dev, userData: path.join(root, 'userData') };
}

function fakeSchtasks(names) {
  const tasks = new Set(names);
  const run = async (args) => {
    const [op] = args; const tn = args[args.indexOf('/TN') + 1];
    if (op === '/Query' && args.includes('/XML')) return tasks.has(tn) ? { code: 0, stdout: `<Task>${tn}</Task>`, stderr: '' } : { code: 1, stdout: '', stderr: 'nf' };
    if (op === '/Query') return { code: 0, stdout: [...tasks, 'OneDrive Standalone'].map((t) => `"\\${t}","N/A","Ready"`).join('\r\n'), stderr: '' };
    if (op === '/Delete') { tasks.delete(tn); return { code: 0, stdout: '', stderr: '' }; }
    return { code: 1, stdout: '', stderr: '?' };
  };
  return { run, tasks };
}
const envFor = (t, fk) => ({ userHome: t.home, desktop: path.join(t.home, 'Desktop'), downloads: path.join(t.home, 'Downloads'), startMenuPrograms: path.join(t.root, 'StartMenu'), programFiles: t.pf, schtasks: fk.run });

/** path -> sha256 of every file under root, to prove "second run changes nothing". */
function fingerprint(root) {
  const out = {};
  (function rec(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) rec(p); else out[path.relative(root, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } })(root);
  return out;
}

test('fixture: confirm, import, AI data to the marked folder, ONE admin prompt, old app retired, second run changes nothing', async () => {
  const t = makeTree(); const fk = fakeSchtasks(['HarisGift-Sensors', 'PCManager-Helper']);
  let confirms = 0, elevations = 0, shown;
  const elevate = async ({ commands }) => { elevations++; for (const c of commands) await executeCommand(c, { schtasks: fk.run }); return { code: 0 }; };
  const opts = { userData: t.userData, adminDir: path.join(t.userData, 'adm', 'st'), env: envFor(t, fk), elevate, confirm: async (v) => { confirms++; shown = v; return 'migrate'; } };

  const r = await firstrun.run(opts);
  assert.equal(r.status, 'retired');
  assert.equal(confirms, 1);
  assert.equal(elevations, 1, 'exactly one admin prompt');
  assert.match(shown.text, /single admin prompt/);

  // PC Manager's own data imported; AI data in the marked folder only
  assert.ok(fs.existsSync(path.join(t.userData, 'imported', 'settings', 'legacy-app-settings.json')));
  assert.ok(fs.existsSync(path.join(t.userData, 'imported', 'history', 'telemetry', 'sessions.json')));
  assert.ok(!fs.existsSync(path.join(t.userData, 'imported', 'vault')), 'AI vault must not land in PC Manager data');
  const h = path.join(t.userData, handoff.FOLDER);
  assert.ok(fs.existsSync(path.join(h, 'vault', 'memory.md')));
  assert.ok(fs.existsSync(path.join(h, 'vault', '01 Notes', 'a.md')));
  assert.ok(fs.existsSync(path.join(h, 'voice', 'voice-settings.json')));
  assert.ok(fs.existsSync(path.join(h, 'importers', 'state', 'progress.json')));
  const mk = JSON.parse(fs.readFileSync(path.join(h, handoff.MARKER), 'utf8'));
  assert.equal(mk.kind, 'hariai-handoff'); assert.equal(mk.verified, true);

  // old app retired (with a backup), originals of the user's data kept
  assert.deepEqual([...fk.tasks], ['PCManager-Helper'], 'old HarisGift task removed; the shared-name PCManager-Helper (no logon trigger) is left alone');
  assert.ok(!fs.existsSync(path.join(t.pf, 'HarisGift')));
  assert.ok(!fs.existsSync(path.join(t.dev, 'Start Here', 'app')));
  assert.ok(!fs.existsSync(path.join(t.home, 'Desktop', "Hari's Gift.lnk")));
  assert.ok(fs.existsSync(path.join(t.dev, 'AI', 'AILife', 'Vault', 'memory.md')), 'original notes are never deleted');
  assert.ok(fs.existsSync(path.join(r.backupDir, 'StartHere-app', 'server.ps1')), 'backup exists');
  assert.equal(firstrun.readState(t.userData).migration, 'done');
  const sbh = JSON.parse(fs.readFileSync(path.join(t.userData, 'set-up-by-hari.json'), 'utf8'));
  assert.equal(sbh.note, 'Hi, enjoy!'); assert.equal(sbh.changes[0].what, 'Turned on restore points');

  // second run: nothing changes
  const before = fingerprint(t.root);
  const r2 = await firstrun.run(opts);
  assert.equal(r2.status, 'already-done');
  assert.equal(confirms, 1); assert.equal(elevations, 1);
  assert.deepEqual(fingerprint(t.root), before);

  // even with the state file lost, nothing is asked again and nothing is rewritten (manifest present, nothing left to retire)
  fs.rmSync(firstrun.stateFile(t.userData));
  const r3 = await firstrun.run(opts);
  assert.equal(r3.status, 'nothing-found');
  assert.equal(confirms, 1); assert.equal(elevations, 1);
  const after = fingerprint(t.root); delete after['userData\\firstrun.json']; delete after['userData/firstrun.json'];
  const b = { ...before }; delete b['userData\\firstrun.json']; delete b['userData/firstrun.json'];
  assert.deepEqual(after, b);
});

test('"Not now" changes nothing and asks again next launch', async () => {
  const t = makeTree(); const fk = fakeSchtasks(['HarisGift-Sensors']);
  const before = fingerprint(t.root);
  const r = await firstrun.run({ userData: t.userData, adminDir: path.join(t.userData, 'adm', 'st'), env: envFor(t, fk), confirm: async () => 'later', elevate: async () => { throw new Error('must not elevate'); } });
  assert.equal(r.status, 'later');
  assert.deepEqual(fingerprint(t.root), before);
  assert.equal(firstrun.readState(t.userData), null);
  assert.equal(fk.tasks.size, 1);
});

test('no old install: nothing asked, state recorded', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'firstrun-empty-'));
  const t = { root, home: path.join(root, 'home'), pf: path.join(root, 'pf'), userData: path.join(root, 'ud') };
  fs.mkdirSync(t.home, { recursive: true });
  const r = await firstrun.run({ userData: t.userData, adminDir: path.join(t.userData, 'adm', 'st'), env: envFor(t, fakeSchtasks([])), confirm: async () => { throw new Error('must not ask'); } });
  assert.equal(r.status, 'nothing-found');
  assert.equal(firstrun.readState(t.userData).migration, 'nothing-found');
});

test('a failed admin step is reported and the old files stay', async () => {
  const t = makeTree(); const fk = fakeSchtasks(['HarisGift-Sensors']);
  const r = await firstrun.run({ userData: t.userData, adminDir: path.join(t.userData, 'adm', 'st'), env: envFor(t, fk), confirm: async () => 'migrate', elevate: async () => ({ code: 1223 }) });
  assert.equal(r.status, 'retired-with-issues');
  assert.ok(fs.existsSync(path.join(t.pf, 'HarisGift')));
  assert.equal(fk.tasks.size, 1);
});

test('a partial retire or failed import is NOT final: it is retried on the next launch and then completes', async () => {
  const t = makeTree(); const fk = fakeSchtasks(['HarisGift-Sensors']);
  let ok = false;
  const elevate = async ({ commands }) => { if (!ok) return { code: 1223 }; for (const c of commands) await executeCommand(c, { schtasks: fk.run }); return { code: 0 }; };
  const opts = { userData: t.userData, adminDir: path.join(t.userData, 'adm', 'st'), env: envFor(t, fk), elevate, confirm: async () => 'migrate' };
  const r1 = await firstrun.run(opts);
  assert.equal(r1.status, 'retired-with-issues');
  assert.equal(firstrun.readState(t.userData).migration, 'partial');
  ok = true;                                   // e.g. the user accepts the admin prompt this time
  const r2 = await firstrun.run(opts);
  assert.equal(r2.status, 'retired');
  assert.equal(fk.tasks.size, 0);
  assert.equal((await firstrun.run(opts)).status, 'already-done');
});

test('gives up after 3 tries instead of nagging forever', async () => {
  const t = makeTree(); const fk = fakeSchtasks(['HarisGift-Sensors']);
  const opts = { userData: t.userData, adminDir: path.join(t.userData, 'adm', 'st'), env: envFor(t, fk), elevate: async () => ({ code: 1 }), confirm: async () => 'migrate' };
  for (let i = 0; i < 3; i++) assert.equal((await firstrun.run(opts)).status, 'retired-with-issues');
  assert.equal((await firstrun.run(opts)).status, 'gave-up');
});
