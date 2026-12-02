// Built by Hari - MIT License
'use strict';
// Installer elevation hardening (security review HIGH). Nothing here elevates or touches Program Files: the bootstrap is run with a throw-away
// "Program Files" (env ProgramFiles) and with the launch line and the ACL line replaced by markers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const hashes = require('../../scripts/installer-hashes');

const PS = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const installer = fs.readFileSync(hashes.INSTALLER, 'utf8').replace(/\r\n/g, '\n');
const elevated = fs.readFileSync(path.join(__dirname, '..', 'ElevatedInstall.ps1'), 'utf8').replace(/\r\n/g, '\n');
const parses = (file) => spawnSync(PS, ['-NoProfile', '-Command', `$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}',[ref]$null,[ref]$e);$e.Count`], { encoding: 'utf8' }).stdout.trim();

test('embedded SHA-256 table is up to date (run: node scripts/installer-hashes.js)', () => {
  const r = hashes.check();
  assert.ok(r.ok, 'stale or missing embedded hashes');
  assert.ok(r.want.length >= 11 && r.want.some((e) => e.rel === 'ElevatedInstall.ps1') && r.want.some((e) => e.rel === 'collector.ps1') && r.want.some((e) => /^lib\/.*\.dll$/.test(e.rel)));
});

test('no trusted plan or script in TEMP: the elevated launch has no plan file, no -File of a user-writable script', () => {
  assert.ok(!/ElevatedPlan/.test(installer), 'the old -ElevatedPlan switch is gone');
  assert.ok(!/PCManager-plan-/.test(installer), 'no plan file');
  const launch = installer.slice(installer.indexOf('function Invoke-ElevatedInstall'), installer.indexOf("$BootstrapTemplate = @'"));
  assert.match(launch, /-EncodedCommand/);
  assert.ok(!/-File(?!Path)/.test(launch), 'the UAC process must not be started with -File of a script the user can edit');
  assert.ok(!/\$env:TEMP|GetTempPath/.test(launch + installer.slice(installer.indexOf("$BootstrapTemplate = @'"), installer.indexOf("'@", installer.indexOf("$BootstrapTemplate = @'") + 10))));
});

test('PowerShell 7 for the highest-privilege task: absolute Program Files path only, never a PATH lookup', () => {
  assert.ok(!/Get-Command pwsh/.test(installer), 'no PATH-resolved pwsh in the installer');
  assert.match(elevated, /GetFullPath\(\$Pwsh\)/);
  assert.match(elevated, /StartsWith\(\$pf \+ '\\'/);
  assert.match(elevated, /-ne 'pwsh\.exe'/);
  assert.match(elevated, /New-ScheduledTaskAction -Execute "\$winDir\\System32\\wscript\.exe" -Argument \(Get-CollectorTaskArgument \$vbs\)/, 'the Windows folder comes from the shell API, not the environment');
  assert.ok(!/--headless|conhost\.exe"/.test(elevated.replace(/^#.*$/gm, '')), 'no conhost --headless task action (it runs nothing on Windows 10 19045)');
  assert.match(elevated, /-ExecutionPolicy Bypass -File `"\$CodeDir\\collector\.ps1`"/, 'the launcher runs the validated absolute path inside the admin-only code folder');
});

test('ElevatedInstall.ps1 validates every parameter and refuses links', () => {
  for (const must of ["Fail 'stage folder", "Fail 'app name'", "Fail 'user name'", 'outside the user profile', 'goes through a link', 'ReparsePoint', 'exit $rc']) assert.ok(elevated.includes(must), 'missing: ' + must);
});

test('both installer scripts parse', () => {
  assert.equal(parses(hashes.INSTALLER), '0');
  assert.equal(parses(path.join(__dirname, '..', 'ElevatedInstall.ps1')), '0');
});

function runBootstrap(tamper) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm boot-'));              // a path WITH a space on purpose
  const pf = path.join(dir, 'Program Files'); fs.mkdirSync(pf);
  const pkg = path.join(dir, 'pkg'); const tel = path.join(dir, 'telemetry');
  for (const e of hashes.entries()) {
    const src = e.root === 'pkg' ? path.join(__dirname, '..', e.rel) : path.join(__dirname, '..', 'payload', 'StartHere', 'app', 'telemetry', ...e.rel.split('/'));
    const dst = path.join(e.root === 'pkg' ? pkg : tel, ...e.rel.split('/'));
    fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst);
  }
  if (tamper) fs.appendFileSync(path.join(tel, 'collector.ps1'), '\r\nStart-Process calc.exe\r\n');   // a user edits the code after the installer started
  const tpl = /\$BootstrapTemplate = @'\n([\s\S]*?)\n'@/.exec(installer)[1];
  const q = (v) => "'" + String(v).replace(/'/g, "''") + "'";
  const files = hashes.entries().map((e) => `@{R=${q(e.root)};P=${q(e.rel)};H=${q(e.sha256)}}`).join(',');
  const log = path.join(dir, 'install log.txt');
  let boot = tpl.replace('__FILES__', files).replace('__PKG__', q(pkg)).replace('__TEL__', q(tel)).replace(/__LOG__/g, q(log)).replace('__USER__', q('x')).replace('__APP__', q('PC Manager')).replace('__DATA__', q(dir)).replace('__BK__', q(dir)).replace('__PWSHARG__', '');
  boot = boot.split('\n').filter((l) => !/^\s*icacls\.exe/.test(l)).join('\n');   // the ACL step needs admin: not under test here
  boot = boot.replace(/^\s*& \$ps .*$/m, "  Set-Content -LiteralPath (Join-Path $env:ProgramFiles 'staged.txt') -Value (@(Get-ChildItem -LiteralPath $stage -Recurse -File | ForEach-Object { $_.FullName.Substring($stage.Length) }) -join ';')");
  boot = boot.split('$env:ProgramFiles').join('$env:PCM_TEST_PF');   // Windows PowerShell recomputes ProgramFiles itself, so the test uses its own variable
  const script = path.join(dir, 'boot.ps1'); fs.writeFileSync(script, boot);
  const r = spawnSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8', env: { ...process.env, PCM_TEST_PF: pf } });
  return { rc: r.status, pf, log, staged: fs.existsSync(path.join(pf, 'staged.txt')) ? fs.readFileSync(path.join(pf, 'staged.txt'), 'utf8') : null, logText: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '', stageLeft: fs.existsSync(path.join(pf, 'PCManager', '.stage')) ? fs.readdirSync(path.join(pf, 'PCManager', '.stage')) : [] };
}

test('bootstrap: copies into a fresh stage, verifies the COPIES, runs, and removes the stage', () => {
  const r = runBootstrap(false);
  assert.equal(r.rc, 0, r.logText);
  assert.match(r.staged, /ElevatedInstall\.ps1/);
  assert.match(r.staged, /telemetry\\collector\.ps1/);
  assert.match(r.staged, /telemetry\\lib\\HidSharp\.dll/);
  assert.deepEqual(r.stageLeft, [], 'the staging folder is removed afterwards');
});

test('bootstrap: a changed source file is REFUSED (hash mismatch) and nothing runs', () => {
  const r = runBootstrap(true);
  assert.equal(r.rc, 4);
  assert.match(r.logText, /REFUSED: hash mismatch: collector\.ps1/);
  assert.equal(r.staged, null, 'the staged script must not have run');
});

test('ElevatedInstall: a link in ANY path component (not just the leaf) is refused (junction test, real PowerShell)', () => {
  const fn = /function Test-LinkInChain[\s\S]*?\n}\n/.exec(elevated)[0];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-'));
  const real = path.join(root, 'real'); fs.mkdirSync(real);
  const link = path.join(root, 'link');
  assert.equal(spawnSync('cmd.exe', ['/c', 'mklink', '/J', link, real], { encoding: 'utf8' }).status, 0);
  const run = (p) => spawnSync(PS, ['-NoProfile', '-Command', fn + "; $r = Test-LinkInChain '" + p.replace(/'/g, "''") + "'; if ($r) { 'LINK:' + $r } else { 'CLEAN' }"], { encoding: 'utf8' }).stdout.trim();
  assert.match(run(path.join(link, 'a', 'b', 'file.log')), /^LINK:/, 'junction as an ancestor of a not-yet-existing path');
  assert.match(run(link), /^LINK:/, 'junction as the leaf');
  assert.equal(run(path.join(real, 'x', 'y')), 'CLEAN');
});

test('sensors collector data folder is admin-owned (ProgramData), and the app reads it', () => {
  assert.ok(elevated.includes("DataDir must be under ProgramData"));
  assert.ok(elevated.includes("Initialize-AdminDir (Join-Path $pd 'PCManager') $false"));
  assert.ok(installer.includes("DataDir = (Join-Path $env:ProgramData 'PCManager"));
  assert.ok(!installer.includes("DataDir = (Join-Path $AppDir"));
  const paths = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'platform', 'win', 'paths.js'), 'utf8');
  assert.ok(paths.includes("'ProgramData'") || paths.includes('ProgramData'));
  assert.ok(paths.includes("'PCManager', 'telemetry'"));
});

test('Uninstall-PCManager: the elevated part is an in-memory script with a fixed allow-list, no -File of a user-writable script', () => {
  const u = fs.readFileSync(path.join(__dirname, '..', 'Uninstall-PCManager.ps1'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(!u.includes('ElevatedPart'), 'the old -ElevatedPart re-run is gone');
  const i = u.indexOf('$enc = ');
  const launch = u.slice(i, i + 500);
  assert.ok(launch.includes('-EncodedCommand'));
  assert.ok(!/-File\b(?!Path)/.test(launch));
  assert.ok(u.includes('HarisGift-(Sensors|Helper|Integrity|Memory|Phone)'));
  assert.ok(u.includes('REFUSED task'));
  assert.equal(parses(path.join(__dirname, '..', 'Uninstall-PCManager.ps1')), '0');
});
