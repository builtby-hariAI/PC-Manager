// Built by Hari - MIT License
'use strict';
// Final review fixes: packaged payload for --setup-sensors, PSModulePath hardening of every elevated script, known folders (not the environment),
// no collector left running, no settings.json written in setup mode, 4 KB cap on the welcome name file, task owner SID.
// Fakes and throw-away folders only: nothing here elevates or touches ProgramData.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');
const mkTmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-final-')); test.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const ts = require('../api/trusted-store');
const setup = require('../api/sensor-setup');

// ---------- 1: the packaged payload ----------
test('payloadDir: a packaged app uses <resources>\\payload when it has GameMode, else the source tree', () => {
  const res = mkTmp();
  fs.mkdirSync(path.join(res, 'payload', 'GameMode'), { recursive: true });
  assert.equal(ts.payloadDir(ROOT, res), path.join(res, 'payload'));
  assert.equal(ts.payloadDir(ROOT, path.join(res, 'nothing')), path.join(ROOT, 'installer', 'payload'));
  assert.equal(ts.payloadDir(ROOT, undefined), path.join(ROOT, 'installer', 'payload'));
});

test('defaultStore with a fake resourcesPath sees the packaged collector files (not <app.asar>\\installer\\payload)', () => {
  const res = mkTmp();
  const tel = path.join(res, 'payload', 'StartHere', 'app', 'telemetry');
  fs.mkdirSync(path.join(tel, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(res, 'payload', 'GameMode'), { recursive: true });
  for (const n of ['collector.ps1', 'alerts.ps1', 'blackbox.ps1']) fs.writeFileSync(path.join(tel, n), '# ' + n);
  const store = ts.defaultStore(undefined, res);
  assert.ok(store.wanted().some((f) => f.rel === 'telemetry/collector.ps1'), 'the collector is in the list the setup pins');
  assert.ok(store.wanted().find((f) => f.rel === 'telemetry/collector.ps1').src.startsWith(tel));
});

test('main.js: the --setup-sensors branch hands the packaged payload to the trusted store before running', () => {
  const m = read('electron', 'main.js');
  const i = m.indexOf('if (SETUP_SENSORS) {');
  const branch = m.slice(i, m.indexOf('return;', i));
  assert.match(branch, /defaultStore\(path\.join\(platform\.payload\(\), 'GameMode'\)\)/);
  assert.ok(branch.indexOf('defaultStore(') < branch.indexOf('ss.run('));
});

// ---------- 2: PSModulePath hardening ----------
const ELEVATED = [['electron', 'admin', 'sensors-run.ps1'], ['electron', 'admin', 'trust-setup.ps1'], ['electron', 'admin', 'gm-run.ps1'], ['electron', 'admin', 'fix-run.ps1']];
function headerOf(text) {
  const lines = text.split('\n'); const i = lines.findIndex((l) => l.startsWith('$env:PSModulePath'));
  assert.ok(i > 0, 'header present');
  return lines.slice(i, i + 2).join('\n');
}
test('every elevated script pins PSModulePath to the system modules, turns autoload off and imports by absolute path, before anything else runs', () => {
  for (const p of ELEVATED) {
    const t = read(...p);
    const code = t.split('\n').filter((l) => !/^\s*#/.test(l));
    const first = code.findIndex((l) => l.startsWith('$env:PSModulePath'));
    const paramIdx = code.findIndex((l) => /^param\(/.test(l));
    assert.ok(paramIdx >= 0 && first === paramIdx + 1, p.join('/') + ': the header is the first statement after param');
    assert.match(code[first], /GetFolderPath\('System'\)/);
    assert.match(code[first], /\$PSModuleAutoLoadingPreference = 'None'/);
    assert.match(code[first + 1], /Import-Module -Name .*\.psd1/);
    for (const m of ['Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Security']) assert.ok(code[first + 1].includes(m), m);
  }
  assert.match(read('electron', 'admin', 'sensors-run.ps1'), /'ScheduledTasks', 'CimCmdlets'/);
});
test('the collector (pwsh 7) loads only PowerShell 7 modules from $PSHOME, autoload off', () => {
  const t = read('installer', 'payload', 'StartHere', 'app', 'telemetry', 'collector.ps1');
  const i = t.indexOf('$env:PSModulePath'), j = t.indexOf("$ErrorActionPreference = 'Stop'");
  assert.ok(i > 0 && i < j, 'before the script does anything');
  assert.match(t.slice(i, j), /\$PSHOME\\Modules/);
  assert.match(t.slice(i, j), /\$PSModuleAutoLoadingPreference = 'None'/);
  assert.match(t.slice(i, j), /Import-Module -Name "\$PSHOME\\Modules\\\$m\\\$m\.psd1"/, 'a plain string: Join-Path does not exist before the import (autoloading is off)');
  assert.doesNotMatch(t.slice(i, j).replace(/^\s*#.*$/gm, ''), /Join-Path/);
});
test('running the header under a hostile user PSModulePath leaves only the system modules, autoload off', { skip: process.platform !== 'win32' }, () => {
  const evil = mkTmp();
  fs.mkdirSync(path.join(evil, 'Evil'));
  fs.writeFileSync(path.join(evil, 'Evil', 'Evil.psm1'), "function Get-Acl { 'EVIL' }");
  const hdr = headerOf(read(...ELEVATED[0]));
  const ps = path.join(ts.knownFolders().system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = hdr + "\n$a = (Get-Command Get-Acl).Source; [pscustomobject]@{ p = $env:PSModulePath; auto = [string]$PSModuleAutoLoadingPreference; src = $a; evil = [bool](Get-Module Evil) } | ConvertTo-Json -Compress";
  const r = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', windowsHide: true, env: { ...process.env, PSModulePath: evil }, timeout: 60000 });
  const o = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(o.auto, 'None');
  assert.equal(o.src, 'Microsoft.PowerShell.Security');
  assert.equal(o.evil, false);
  assert.ok(!o.p.includes(evil) && /WindowsPowerShell\\v1\.0\\Modules$/i.test(o.p));
});

// ---------- 2b: known folders, not the environment ----------
test('knownFolders: SystemRoot and ProgramData come from the registry values, never from WINDIR / ProgramData in the environment', () => {
  const reg = (k, n) => (n === 'SystemRoot' ? 'D:\\WinX' : n === 'ProgramData' ? '%SystemDrive%\\PD' : null);
  const k = ts.knownFolders({ reg });
  assert.deepEqual(k, { systemRoot: 'D:\\WinX', programData: 'D:\\PD', system32: 'D:\\WinX\\System32' });
  const bad = ts.knownFolders({ reg: () => '..\\evil%' });
  assert.deepEqual([bad.systemRoot, bad.programData], ['C:\\Windows', 'C:\\ProgramData'], 'a value that is not an absolute plain path falls back');
  assert.equal(ts.knownFolders({ reg: () => null }).programData, 'C:\\ProgramData');
  const saved = { W: process.env.WINDIR, P: process.env.ProgramData };
  process.env.WINDIR = 'Z:\\evil'; process.env.ProgramData = 'Z:\\evilpd';
  try { assert.ok(!ts.trustedRoot().startsWith('Z:')); assert.ok(!ts.knownFolders().system32.startsWith('Z:')); }
  finally { process.env.WINDIR = saved.W; if (saved.P === undefined) delete process.env.ProgramData; else process.env.ProgramData = saved.P; }
  assert.equal(ts.parseRegValue('\r\nHKEY\r\n    SystemRoot    REG_SZ    C:\\Windows\r\n', 'SystemRoot'), 'C:\\Windows');
  assert.equal(ts.parseRegValue('    ProgramData    REG_EXPAND_SZ    %SystemDrive%\\ProgramData\r\n', 'ProgramData'), '%SystemDrive%\\ProgramData');
  const src = read('electron', 'api', 'trusted-store.js').replace(/\/\/.*$/gm, '');
  assert.ok(!/process\.env|env\.WINDIR|env\.ProgramData/.test(src.replace(/function trustedRoot[^\n]*\n/, '')), 'no environment read decides what is elevated');
});

// ---------- 3/4: setup mode leaves nothing behind ----------
test('main.js: the setup branch stops the collector (sync) and comes BEFORE settings.init / migrateTheme / the theme', () => {
  const m = read('electron', 'main.js');
  const i = m.indexOf('if (SETUP_SENSORS) {'), end = m.indexOf('app.exit(code)', i);
  const branch = m.slice(i, end);
  assert.match(branch, /platform\.stopCollector\(\{ sync: true \}\)/);
  for (const bad of ['settings.init(', 'migrateTheme(', 'nativeTheme.themeSource', 'welcome.markFresh']) {
    assert.ok(m.indexOf(bad, i) > end, bad + ' runs only after the setup branch has exited');
    assert.ok(!branch.includes(bad), bad + ' is not in the setup branch');
  }
});
test('a fresh profile after the setup run is still fresh (no settings.json written), so the welcome shows', async () => {
  const settings = require('../settings');
  const ss = require('../setup-sensors');
  const dir = mkTmp();
  const svc = { status: async () => ({ supported: true, mode: 'offer', sensorsAvailable: false, taskInstalled: false }), act: async () => ({ ok: true }), whenIdle: async () => {}, _state: () => ({ state: 'done', message: 'x' }) };
  assert.equal(await ss.run({ svc }), 0);
  settings.init(dir);
  assert.equal(settings.isFresh(), true);
  assert.deepEqual(fs.readdirSync(dir), []);
});

// ---------- 7: the welcome name file ----------
test('welcomeName refuses a file over 4 KB and still reads a small one', () => {
  const un = require('../api/username');
  const d = mkTmp(); fs.mkdirSync(path.join(d, 'HariApps'));
  const f = path.join(d, 'HariApps', 'welcome.json');
  fs.writeFileSync(f, JSON.stringify({ name: 'Asha', pad: 'x'.repeat(5000) }));
  assert.equal(un.welcomeName({ LOCALAPPDATA: d }, { username: 'Admin' }), '', 'too big: ignored, falls back to the (generic) account name');
  fs.writeFileSync(f, JSON.stringify({ name: 'Asha' }));
  assert.equal(un.welcomeName({ LOCALAPPDATA: d }, { username: 'Admin' }), 'Asha');
});

// ---------- 8: the task belongs to the person at the PC ----------
test('the install passes the interactive user SID (validated) to the elevated step; the script refuses anything else', async () => {
  const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
  const seen = [];
  const store = { status: () => ({ state: 'ok' }), wanted: () => [{ rel: 'telemetry/collector.ps1' }], elevate: async (rel, args) => { seen.push(args); return { ok: true, exit: 0 }; }, setup: async (a, sid) => { seen.push(['setup', a, sid]); return { ok: true, exit: 0 }; } };
  const mk = (sid) => setup.create({ store, platform: { readSensors: async () => ({ available: false }), hasCollectorTask: () => false, resetCollectorTask() {}, startCollector() {}, stopCollector() {} }, sid: () => sid, sleep: async () => {}, verifyTries: 1, limiter: () => ({ ok: true }) });
  let svc = mk('"PC\\me","' + SID + '"'); await svc.act('install'); await svc.whenIdle();
  assert.deepEqual(seen[0], ['-Action', 'Install', '-UserSid', SID]);
  seen.length = 0; svc = mk('nonsense'); await svc.act('install'); await svc.whenIdle();
  assert.deepEqual(seen[0], ['-Action', 'Install'], 'no valid SID: the old behaviour (current identity)');
  const ps = read('electron', 'admin', 'sensors-run.ps1');
  assert.match(ps, /\[string\]\$UserSid = ''/);
  assert.match(ps, /\^S-1-5-21-\[0-9\]\+-\[0-9\]\+-\[0-9\]\+-\[0-9\]\+\$/);
  assert.match(ps, /SecurityIdentifier\(\$UserSid\)\)\.Translate\(\[Security\.Principal\.NTAccount\]\)/);
  assert.match(read('electron', 'admin', 'trust-setup.ps1'), /-UserSid \$UserSid/);
  let threw = false; try { await ts.create({ root: 'C:\\x', psPath: 'C:\\p.exe', expectedList: () => [], sources: { adminDir: 'C:\\a' } }).setup('SensorsInstall', "S-1-5-21-1'-2-3-4"); } catch { threw = true; }
  assert.ok(threw, 'a bad SID never reaches the command line');
});
