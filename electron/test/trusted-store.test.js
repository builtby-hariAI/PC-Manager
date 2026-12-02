// Built by Hari - MIT License
'use strict';
// Security review 5, M1: the elevation trust anchor is an admin-owned ProgramData folder, not the per-user install folder. Fakes and throw-away folders
// only: nothing here elevates, writes ProgramData or touches the registry.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ts = require('../api/trusted-store');

const ADMIN = path.join(__dirname, '..', 'admin');
const PS = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const win = process.platform === 'win32';
const read = (f) => fs.readFileSync(path.join(ADMIN, f), 'utf8').replace(/\r\n/g, '\n');
const block = (t) => /# ---- shared trust check[\s\S]*?# ---- end shared trust check ----/.exec(t)[0];

function mkStore(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-trust-'));
  const adm = path.join(dir, 'admin'), fx = path.join(dir, 'fixes'), gmd = path.join(dir, 'gm'), root = path.join(dir, 'trusted');
  for (const d of [adm, fx, gmd, root]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(adm, 'gm-run.ps1'), '# gm\n'); fs.writeFileSync(path.join(adm, 'fix-run.ps1'), '# fix\n'); fs.writeFileSync(path.join(adm, 'trust-setup.ps1'), '# setup\n');
  fs.writeFileSync(path.join(fx, 'a.ps1'), '# a\n'); fs.writeFileSync(path.join(fx, 'catalog.json'), '{"fixes":[]}');
  fs.writeFileSync(path.join(gmd, 'GameModeUpdates.ps1'), '# gmu\n');
  const sources = { adminDir: adm, fixesDir: fx, catalogFile: path.join(fx, 'catalog.json'), gmFile: path.join(gmd, 'GameModeUpdates.ps1'),
    gmHashes: { 'GameModeUpdates.ps1': ts.hashFile(path.join(gmd, 'GameModeUpdates.ps1')) }, fixHashes: { 'a.ps1': ts.hashFile(path.join(fx, 'a.ps1')) } };
  const calls = [];
  const store = ts.create({ root, sources, psPath: 'C:\\Windows\\ps.exe', exec: async (file, args) => { calls.push({ file, args }); return { exit: extra.exit || 0 }; }, ...extra.opts });
  const pin = () => fs.writeFileSync(path.join(root, 'pins.json'), JSON.stringify(Object.fromEntries(store.wanted().map((f) => [f.rel, f.sha]))));
  return { store, calls, root, pin, sources, dir };
}

test('the anchor is ProgramData\\PCManager\\trusted, never the per-user install folder', () => {
  assert.equal(ts.trustedRoot({ ProgramData: 'C:\\ProgramData' }), 'C:\\ProgramData\\PCManager\\trusted');
  const m = fs.readFileSync(path.join(__dirname, '..', 'api', 'trusted-store.js'), 'utf8');
  assert.ok(!/LOCALAPPDATA|userData|APPDATA/.test(m.replace(/^\/\/.*$/gm, '')), 'no user-writable location is used as a root');
});

test('status: missing without pins, stale when a pin differs, ok when every file matches; elevate refuses WITHOUT a prompt unless ok', async () => {
  const { store, calls, pin, root } = mkStore();
  assert.equal(store.status().state, 'missing');
  assert.deepEqual(await store.elevate('gm-run.ps1', ['-Action', 'Pause']), { ok: false, needsSetup: true, state: 'missing' });
  assert.equal(calls.length, 0, 'no prompt');
  pin(); assert.equal(store.status().state, 'ok');
  const pins = JSON.parse(fs.readFileSync(path.join(root, 'pins.json'), 'utf8')); pins['fixes/a.ps1'] = 'A'.repeat(64); fs.writeFileSync(path.join(root, 'pins.json'), JSON.stringify(pins));
  assert.deepEqual(store.status(), { state: 'stale', file: 'fixes/a.ps1' });
  assert.equal((await store.elevate('fix-run.ps1', [])).needsSetup, true);
  assert.equal(calls.length, 0);
});

test('elevate: ONE RunAs of a script inside the trusted folder; the command line carries only the file and caller tokens', async () => {
  const { store, calls, pin, root } = mkStore(); pin();
  const r = await store.elevate('gm-run.ps1', ['-Action', 'Resume']);
  assert.equal(r.ok, true); assert.equal(calls.length, 1);
  const cmd = calls[0].args[calls[0].args.length - 1];
  assert.match(cmd, /\$i\.Verb = 'runas'/); assert.ok(cmd.includes(`"${path.join(root, 'gm-run.ps1')}"`)); assert.match(cmd, / -Action Resume'/);
  assert.ok(!/EncodedCommand/.test(cmd));
  assert.throws(() => store.runAsCommand(path.join(root, 'x.ps1'), ["-Action', 'x'; calc; '"]), /unsafe admin argument/);
  const dec = await mkStore({ exit: 1 }).store; assert.ok(dec);
});

test('setup: ONE prompt for trust-setup.ps1 with a base64 spec of gm + fix scripts + catalog + runners and the shipped hashes; ok only when the pins then match', async () => {
  const m = mkStore();
  let r = await m.store.setup();
  assert.equal(r.ok, false, 'nothing was installed by the fake, so the pins are still missing'); assert.equal(m.calls.length, 1);
  const cmd = m.calls[0].args[m.calls[0].args.length - 1];
  assert.match(cmd, /trust-setup\.ps1" -Spec /);
  const spec = JSON.parse(Buffer.from(/ -Spec ([A-Za-z0-9+/=]+)/.exec(cmd)[1], 'base64').toString('utf8'));
  assert.deepEqual(spec.files.map((f) => f.rel), ['gm-run.ps1', 'fix-run.ps1', 'gm/GameModeUpdates.ps1', 'fixes/catalog.json', 'fixes/a.ps1']);
  assert.ok(spec.files.every((f) => /^[0-9A-F]{64}$/.test(f.sha)));
  assert.equal(spec.files[2].sha, m.sources.gmHashes['GameModeUpdates.ps1'], 'the baked hash, not a fresh one');
  m.pin(); r = await m.store.setup(); assert.equal(r.ok, true);
  const noHash = mkStore(); noHash.sources.fixHashes = {};
  const s2 = ts.create({ root: noHash.root, sources: { ...noHash.sources }, exec: async () => ({ exit: 0 }) });
  assert.match((await s2.setup()).error, /No baked hash/);
});

test('the real store lists every shipped fix script and the setup targets are all valid trust-setup.ps1 targets', () => {
  const real = ts.defaultStore().wanted();
  assert.ok(real.every((f) => /^[0-9A-F]{64}$/.test(f.sha)), 'every file has a hash');
  const setup = read('trust-setup.ps1');
  const re = /'(\^\(gm-run[^']+)'/.exec(setup)[1];
  for (const f of real) assert.ok(new RegExp(re).test(f.rel), 'setup would accept ' + f.rel);
  assert.ok(real.some((f) => f.rel === 'fixes/_common.ps1') && real.some((f) => f.rel === 'fixes/catalog.json') && real.some((f) => f.rel === 'gm/GameModeUpdates.ps1'));
});

test('the three admin scripts carry the SAME trust check, and every one of them checks it before doing anything', () => {
  const g = read('gm-run.ps1'), f = read('fix-run.ps1'), s = read('trust-setup.ps1');
  assert.equal(block(g), block(f)); assert.equal(block(g), block(s));
  assert.match(block(g), /S-1-5-32-544/); assert.match(block(g), /ReparsePoint/); assert.match(block(g), /GetAccessRules/); assert.match(block(g), /writable by/); assert.match(block(g), /not owned by an administrator/);
  assert.match(g, /GetFolderPath\('CommonApplicationData'\)/, 'the system folder comes from the shell API, not the (user-controlled) environment');
  assert.match(f, /GetFolderPath\('CommonApplicationData'\)/);
  for (const t of [g, f]) { assert.ok(!/\$env:(?!PSModulePath)/.test(t.replace(/^#.*$/gm, '').replace(/\$env:\w+ = \[Environment\]::GetFolderPath\('\w+'\)/g, '').replace(/\$env:\w+ = Join-Path \(\[Environment\]::GetFolderPath\('\w+'\)\) '\w+'/g, '')), 'no environment variable decides what runs (fix-run only SETS the system folders, from the shell API)'); assert.match(t, /Test-TrustedDir \$root/); }
  assert.ok(g.indexOf('Test-TrustedDir $root') < g.indexOf('& $ps'), 'verified before it runs the script');
  assert.match(g, /ValidateSet\('Pause', 'Resume'\)/);
  assert.match(f, /ValidateSet\('run', 'undo'\)/); assert.match(f, /not an admin fix/); assert.match(f, /hash mismatch/);
  assert.ok(!/-EncodedCommand|Invoke-Expression|iex /i.test(g + f + s));
  assert.match(s, /Set-AdminOnlyAcl/); assert.match(s, /\/setowner '\*S-1-5-32-544'/); assert.match(s, /SetAccessRuleProtection\(\$true, \$false\)/);
  assert.match(s, /hash mismatch/); assert.match(s, /\.untrusted-/, 'a pre-planted parent is moved aside, never followed');
});

test('Test-TrustedItem, really executed: a folder owned by the user is refused, a folder only admins can write (System32) passes, a user-writable one (Windows\\Temp) is refused', { skip: !win }, () => {
  const lib = block(read('gm-run.ps1'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-ti-'));
  const f = path.join(dir, 't.ps1');
  const sys32 = path.join(process.env.WINDIR || 'C:/Windows', 'System32'), wtemp = path.join(process.env.WINDIR || 'C:/Windows', 'Temp');
  fs.writeFileSync(f, `${lib}\n'mine=' + (Test-TrustedItem '${dir.replace(/'/g, "''")}')\n'sys=' + (Test-TrustedItem '${sys32}')\n'wtemp=' + (Test-TrustedItem '${wtemp}')\n`);
  const r = spawnSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8' });
  const out = Object.fromEntries(r.stdout.trim().split(/\r?\n/).map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1)]));
  assert.match(out.mine, /not owned by an administrator|writable by/, r.stdout + r.stderr);
  assert.equal(out.sys, '', 'System32 is trusted: ' + r.stdout);
  assert.match(out.wtemp, /writable by|not owned/, 'a folder users can write into is never an anchor');
});

test('Test-TrustedDir refuses a link anywhere in the tree (junction planted inside the trusted folder)', { skip: !win }, () => {
  const lib = block(read('gm-run.ps1'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-jn-'));
  const root = path.join(dir, 'PCManager', 'trusted'); fs.mkdirSync(root, { recursive: true });
  assert.equal(spawnSync('cmd.exe', ['/c', 'mklink', '/J', path.join(root, 'link'), dir], { encoding: 'utf8' }).status, 0);
  const f = path.join(dir, 't.ps1');
  // owner/ACL of the throw-away parents are the user's: redefine the per-item check to isolate the link rule
  fs.writeFileSync(f, `${lib}\nfunction Test-TrustedItem([string]$Path) { $i = Get-Item -LiteralPath $Path -Force; if ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) { return "link: $Path" }; return $null }\n'r=' + (Test-TrustedDir '${root.replace(/'/g, "''")}')\n`);
  const r = spawnSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8' });
  assert.match(r.stdout, /r=link: /, r.stdout + r.stderr);
});

test('electron-builder unpacks everything PowerShell has to read (admin scripts, fix scripts, catalog)', () => {
  const y = fs.readFileSync(path.join(__dirname, '..', '..', 'electron-builder.yml'), 'utf8');
  for (const p of ['fixes/ps/**', 'fixes/catalog.json', 'electron/admin/**']) assert.ok(y.includes('  - ' + p), p);
});
