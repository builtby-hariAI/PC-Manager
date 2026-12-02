// Built by Hari - MIT License
'use strict';
// The REAL sensor setup, run as far as it can go without elevation. Written after `--setup-sensors` failed on a real PC:
//  - trust-setup.ps1 assigned `$spec = ... | ConvertFrom-Json`: PowerShell names are case-insensitive, so that overwrote the [string] parameter $Spec, the
//    spec became the text "@{files=...}", and every setup failed with "bad target" (exit 4 -> "That did not finish") before anything was created.
//  - sensors-run.ps1 assigned `$action = New-ScheduledTaskAction`, which hits the [ValidateSet('Install','Remove')] parameter $Action: Install could never finish.
//  - the collector called Join-Path after switching module autoloading off: it crashed on its first line.
//  - a declined prompt made Start-Process write an error, `exit $p.ExitCode` then exited 0 = "ok".
// Nothing here elevates, raises a prompt, registers a task or touches the real ProgramData / Program Files: the scripts run against throw-away folders.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const ts = require('../api/trusted-store');
const setup = require('../api/sensor-setup');
const marker = require('../instance-marker');

const ROOT = path.join(__dirname, '..', '..');
const ADMIN = path.join(ROOT, 'electron', 'admin');
const TELEM = path.join(ROOT, 'installer', 'payload', 'StartHere', 'app', 'telemetry');
const WIN = process.platform === 'win32';
const PS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const mkTmp = (p = 'pcm-elev-') => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); test.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const canon = (t) => crypto.createHash('sha256').update(Buffer.from(String(t).replace(/\r\n/g, '\n'), 'latin1')).digest('hex').toUpperCase();
const elevatedNow = () => { try { return /S-1-16-12288|S-1-16-16384/.test(spawnSync(path.join(process.env.SystemRoot || 'C:\Windows', 'System32', 'whoami.exe'), ['/groups'], { encoding: 'utf8' }).stdout); } catch { return false; } };

function repoSources() {
  return {
    adminDir: ADMIN, fixesDir: path.join(ROOT, 'fixes', 'ps'), catalogFile: path.join(ROOT, 'fixes', 'catalog.json'),
    gmFile: path.join(ROOT, 'installer', 'payload', 'GameMode', 'GameModeUpdates.ps1'),
    gmHashes: JSON.parse(fs.readFileSync(path.join(ROOT, 'electron', 'api', 'gm-hashes.json'), 'utf8')),
    fixHashes: JSON.parse(fs.readFileSync(path.join(ROOT, 'fixes', 'hashes.json'), 'utf8')), telemetryDir: TELEM,
  };
}
const specOf = (files) => Buffer.from(JSON.stringify({ files: files.map((f) => ({ rel: f.rel, src: f.src, sha: f.sha })) }), 'utf8').toString('base64');

// ---------- static: every elevated script parses under Windows PowerShell 5.1, never shadows a parameter, never runs a system tool by name ----------
const ELEVATED = [
  ...fs.readdirSync(ADMIN).filter((f) => f.endsWith('.ps1')).map((f) => path.join(ADMIN, f)),
  ...fs.readdirSync(path.join(ROOT, 'fixes', 'ps')).filter((f) => f.endsWith('.ps1')).map((f) => path.join(ROOT, 'fixes', 'ps', f)),
  path.join(ROOT, 'installer', 'payload', 'GameMode', 'GameModeUpdates.ps1'),
  ...['collector.ps1', 'alerts.ps1', 'blackbox.ps1', 'setup-elevated.ps1', 'uninstall-elevated.ps1'].map((f) => path.join(TELEM, f)),
];
function lint(files) {
  const r = spawnSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'scripts', 'ps-lint.ps1'), '-List', files.join('|')], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}
test('elevated scripts: parse under Windows PowerShell 5.1, no parameter shadowing, no system tool by bare name', { skip: !WIN }, () => {
  const out = lint(ELEVATED);
  assert.equal(Object.keys(out).length, ELEVATED.length);
  for (const [f, v] of Object.entries(out)) {
    assert.deepEqual(v.parse, [], f + ' parse');
    assert.deepEqual(v.shadow, [], f + ' assigns to a parameter name');
    assert.deepEqual(v.bareExe, [], f + ' runs a tool by name');
  }
});
test('the lint really catches the two shadowing bugs that broke the real setup', { skip: !WIN }, () => {
  const d = mkTmp();
  fs.writeFileSync(path.join(d, 'a.ps1'), "param([string]$Spec)\r\n$spec = 'x' | ConvertFrom-Json\r\nicacls.exe C:\\x\r\nfunction F { $spec = 1 }\r\n");
  fs.writeFileSync(path.join(d, 'b.ps1'), "param([ValidateSet('Install')][string]$Action)\r\n$action = New-Object psobject\r\n");
  const o = lint([path.join(d, 'a.ps1'), path.join(d, 'b.ps1')]);
  assert.deepEqual(o[path.join(d, 'a.ps1')].shadow, ['line 2: $spec'], 'the one inside a function is a local: allowed');
  assert.deepEqual(o[path.join(d, 'a.ps1')].bareExe, ['line 3: icacls.exe']);
  assert.deepEqual(o[path.join(d, 'b.ps1')].shadow, ['line 2: $action']);
});

// ---------- pins: what the app ships == the files ----------
test('every file the trusted setup copies has a pin, and the pin is the file hash (CRLF-normalised)', () => {
  const want = ts.expectedFiles(repoSources());
  assert.ok(want.some((f) => f.rel === 'telemetry/collector.ps1') && want.some((f) => f.rel === 'sensors-run.ps1') && want.some((f) => f.rel === 'gm/GameModeUpdates.ps1'));
  for (const f of want) { assert.ok(f.sha, 'no pin for ' + f.rel); assert.equal(f.sha, ts.hashFile(f.src), 'stale pin: ' + f.rel); }
  assert.deepEqual(require('../../scripts/pack-hashes').regenerate(() => {}), [], 'the committed hash tables are current (the build regenerates them anyway)');
  assert.match(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8'), /^beforePack: scripts\/pack-hashes\.js/m);
});

// ---------- trust-setup.ps1 for real (Windows PowerShell 5.1, not elevated) ----------
test('trust-setup.ps1 -CheckSpec accepts the real spec and forwards -UserSid only when it is set', { skip: !WIN }, () => {
  const spec = specOf(ts.expectedFiles(repoSources()));
  const run = (...extra) => spawnSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ADMIN, 'trust-setup.ps1'), '-Spec', spec, ...extra, '-CheckSpec'], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  let r = run('-After', 'SensorsInstall');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  let o = JSON.parse(r.stdout.trim());
  assert.equal(o.files, ts.expectedFiles(repoSources()).length);
  assert.deepEqual(o.forward, ['-Action', 'Install'], 'an empty SID is NOT forwarded (5.1 would drop the empty value: "Missing an argument")');
  r = run('-After', 'SensorsInstall', '-UserSid', 'S-1-5-21-1-2-3-1001');
  o = JSON.parse(r.stdout.trim());
  assert.deepEqual(o.forward, ['-Action', 'Install', '-UserSid', 'S-1-5-21-1-2-3-1001']);
  assert.equal(run('-After', 'SensorsInstall', '-UserSid', 'S-1-5-21-1-2-3-1001; calc').status, 4, 'a bad SID is refused');
});
test('trust-setup.ps1 not elevated: stops at the admin check (exit 4) and changes nothing', { skip: !WIN || elevatedNow() }, () => {
  const before = fs.existsSync('C:\\ProgramData\\PCManager');
  const r = spawnSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ADMIN, 'trust-setup.ps1'), '-Spec', specOf(ts.expectedFiles(repoSources())), '-After', 'SensorsInstall'], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 4);
  assert.equal(fs.existsSync('C:\\ProgramData\\PCManager'), before);
});

// The whole elevated chain (trust-setup -> sensors-run Install) against throw-away folders: only the folder roots, the ACL/owner checks, the admin check and the
// scheduled-task cmdlets are swapped; everything else is the shipped code. This is what failed on the real PC.
const sandboxPatch = (text, extra = '') => text
  .split("[Environment]::GetFolderPath('CommonApplicationData')").join('$env:PCM_TEST_PD')
  .split("[Environment]::GetFolderPath('ProgramFiles')").join('$env:PCM_TEST_PF')
  .replace('$me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)', '$true')
  .replace('# ---- end shared trust check ----', '# ---- end shared trust check ----\r\nfunction Test-TrustedItem([string]$Path) { $null }\r\nfunction Test-TrustedDir([string]$Root) { $null }')
  .replace('# ---- setup log', 'function Set-AdminOnlyAcl([string]$Path) { }\r\n' + extra + '\r\n# ---- setup log');
const TASK_STUBS = [
  'function Stop-ScheduledTask { }', 'function Unregister-ScheduledTask { }', 'function Get-CimInstance { }',
  "function Register-ScheduledTask { param($TaskName, $Description, $Action, $Principal, $Settings, [switch]$Force) Set-Content -LiteralPath (Join-Path $env:PCM_TEST_PD 'registered.txt') -Value ($TaskName + '|' + $Action.Execute + '|' + $Action.Arguments + '|' + $Principal.UserId) }",
].join('\r\n');
function sandbox({ userSid = '', notAdmin = false } = {}) {
  const d = mkTmp('pcm sandbox-');
  const pd = path.join(d, 'ProgramData'), pf = path.join(d, 'Program Files'), stage = path.join(d, 'stage');
  for (const p of [pd, path.join(pf, 'PowerShell', '7'), stage]) fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(pf, 'PowerShell', '7', 'pwsh.exe'), 'not a real pwsh');
  // when notAdmin, a stub defined AFTER the real Test-LocalAdmin (just before the main block) wins
  let srText = sandboxPatch(fs.readFileSync(path.join(ADMIN, 'sensors-run.ps1'), 'utf8'), TASK_STUBS);
  if (notAdmin) srText = srText.replace("\n$ErrorActionPreference = 'Stop'", () => "\nfunction Test-LocalAdmin([string]$Sid) { $false }\r\n$ErrorActionPreference = 'Stop'");
  fs.writeFileSync(path.join(stage, 'sensors-run.ps1'), srText);
  const files = ts.expectedFiles(repoSources()).map((f) => (f.rel === 'sensors-run.ps1' ? { rel: f.rel, src: path.join(stage, 'sensors-run.ps1'), sha: canon(srText) } : f));
  const tsFile = path.join(stage, 'trust-setup.ps1');
  fs.writeFileSync(tsFile, sandboxPatch(fs.readFileSync(path.join(ADMIN, 'trust-setup.ps1'), 'utf8')));
  const r = spawnSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tsFile, '-Spec', specOf(files), '-After', 'SensorsInstall', ...(userSid ? ['-UserSid', userSid] : [])],
    { encoding: 'utf8', windowsHide: true, timeout: 180000, env: { ...process.env, PCM_TEST_PD: pd, PCM_TEST_PF: pf } });
  const read = (...p) => { try { return fs.readFileSync(path.join(...p), 'utf8'); } catch { return null; } };
  return { r, pd, pf, log: read(pd, 'PCManager', 'logs', 'sensor-setup.log') || '', task: read(pd, 'registered.txt'), launcher: read(pf, 'PCManager', 'telemetry', 'run-collector.cmd'), vbs: read(pf, 'PCManager', 'telemetry', 'run-collector.vbs') };
}
const mySid = () => (/S-1-5-21-[0-9-]+/.exec(spawnSync(path.join(process.env.SystemRoot || 'C:\Windows', 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).stdout) || [''])[0];
test('sandbox: trust-setup copies + pins everything, then sensors-run installs the collector and registers the task (one elevated chain, exit 0)', { skip: !WIN }, () => {
  const s = sandbox();
  assert.equal(s.r.status, 0, s.log + s.r.stdout + s.r.stderr);
  const pins = JSON.parse(fs.readFileSync(path.join(s.pd, 'PCManager', 'trusted', 'pins.json'), 'utf8').replace(/^\uFEFF/, ''));
  assert.ok(pins['telemetry/collector.ps1'] && pins['sensors-run.ps1'] && pins['gm/GameModeUpdates.ps1']);
  assert.ok(fs.existsSync(path.join(s.pf, 'PCManager', 'telemetry', 'collector.ps1')));
  // the action: System32\wscript.exe by absolute path, hidden (//B), the admin-only vbs; never conhost --headless (it runs nothing on Windows 10 19045)
  const code = path.join(s.pf, 'PCManager', 'telemetry');
  const [name, exe, args] = s.task.split('|');
  assert.equal(name, 'PCManager-Sensors');
  assert.match(exe, /^[A-Za-z]:\\Windows\\System32\\wscript\.exe$/i);
  assert.equal(args, `//B //Nologo //E:VBScript "${path.join(code, 'run-collector.vbs')}"`);
  assert.ok(!/--headless|conhost/i.test(s.task), s.task);
  // the vbs: no window (0), waits (True), every path baked in (no arguments), the collector told to stop with its launcher
  const winDir = path.dirname(path.dirname(exe));
  const cmdLine = `"${winDir}\\System32\\cmd.exe" /d /c ""${path.join(code, 'run-collector.cmd')}" -DataDir "${path.join(s.pd, 'PCManager', 'telemetry')}" -StopWithLauncher"`;
  assert.ok(s.vbs.includes(`WScript.Quit CreateObject("WScript.Shell").Run("${cmdLine.replace(/"/g, '""')}", 0, True)`), s.vbs);
  assert.ok(!/WScript\.Arguments/.test(s.vbs), 'the vbs takes no arguments');
  assert.match(s.launcher, /set "PWSH=.*\\PowerShell\\7\\pwsh\.exe"/);
  assert.match(s.log, /INFO trust-setup\.ps1: trusted folder ready/);
  assert.match(s.log, /INFO sensors-run\.ps1: exit 0/);
});
test('sandbox: with the app user\'s SID the task is registered for that user', { skip: !WIN || !mySid() }, () => {
  const s = sandbox({ userSid: mySid() });
  assert.equal(s.r.status, 0, s.log);
  assert.ok(s.task.endsWith('|' + require('node:os').userInfo().username) || /\\/.test(s.task.split('|').pop()), s.task);
});
test('sandbox: a user who is not an administrator gets exit 8 (needsAdmin), no task, and the reason in the log', { skip: !WIN }, () => {
  const s = sandbox({ userSid: 'S-1-5-21-1-2-3-1001', notAdmin: true });
  assert.equal(s.r.status, 8, s.log);
  assert.equal(s.task, null);
  assert.match(s.log, /ERROR sensors-run\.ps1: the account that uses PC Manager is not an administrator/);
  assert.equal(setup.lastLogError(path.join(s.pd, 'PCManager', 'logs', 'sensor-setup.log'), Date.now() - 600000), 'the account that uses PC Manager is not an administrator on this PC');
});
test('the setup-log block is identical in trust-setup.ps1 and sensors-run.ps1 (apart from the -CheckSpec guard)', () => {
  const b = (f) => /# ---- setup log[\s\S]*?# ---- end setup log ----/.exec(fs.readFileSync(path.join(ADMIN, f), 'utf8').replace(/\r\n/g, '\n'))[0].replace('    if ($CheckSpec) { return }\n', '');
  assert.equal(b('trust-setup.ps1'), b('sensors-run.ps1'));
});
test('the hidden task launcher block is identical in sensors-run.ps1 and the installer\'s ElevatedInstall.ps1, and neither registers conhost --headless', () => {
  const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
  const b = (t) => /# ---- hidden task launcher[\s\S]*?# ---- end hidden task launcher ----/.exec(t)[0];
  const sr = read(path.join(ADMIN, 'sensors-run.ps1')), ei = read(path.join(ROOT, 'installer', 'ElevatedInstall.ps1'));
  assert.equal(b(sr), b(ei));
  for (const t of [sr, ei]) {
    const code = t.replace(/^\s*#.*$/gm, '');
    assert.ok(!/--headless|conhost\.exe/.test(code), 'no conhost --headless action');
    assert.match(code, /New-ScheduledTaskAction -Execute "\$winDir\\System32\\wscript\.exe" -Argument \(Get-CollectorTaskArgument \$vbs\)/);
  }
});

// ---------- the collector under PowerShell 7 ----------
let pwshFound;
function findPwsh() {
  if (pwshFound !== undefined) return pwshFound;
  const fixed = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  if (fs.existsSync(fixed)) return (pwshFound = fixed);
  // PowerShell 7 from the Store / winget: the package repository, as sensors-run.ps1 does (WindowsApps itself cannot be listed)
  const r = WIN ? spawnSync(PS, ['-NoProfile', '-Command', "Get-ChildItem -LiteralPath 'HKLM:\\SOFTWARE\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\PackageRepository\\Packages' -ErrorAction SilentlyContinue | ForEach-Object { $_.PSChildName } | Where-Object { $_ -match '^Microsoft\\.PowerShell_[0-9.]+_(x64|arm64)__8wekyb3d8bbwe$' -and (Test-Path -LiteralPath ('C:\\Program Files\\WindowsApps\\' + $_ + '\\pwsh.exe')) } | Select-Object -Last 1"], { encoding: 'utf8', windowsHide: true }) : null;
  const d = r && r.stdout.trim();
  return (pwshFound = d ? path.join('C:\\Program Files\\WindowsApps', d, 'pwsh.exe') : null);
}
test('the launcher sensors-run.ps1 writes: clears the environment and, when the pinned Store PowerShell was updated away, finds the current one', { skip: !WIN || !/WindowsApps/.test(findPwsh() || '') }, () => {
  const d = mkTmp('pcm launcher-');
  fs.writeFileSync(path.join(d, 'collector.ps1'), 'param($DataDir) [Console]::Out.WriteLine("RAN " + $PSVersionTable.PSVersion.Major + " data=" + $DataDir + " user=" + [string]$env:USERPROFILE)');
  const arch = /_(x64|arm64)__/.exec(findPwsh())[1];
  const gone = `C:\\Program Files\\WindowsApps\\Microsoft.PowerShell_7.0.0.0_${arch}__8wekyb3d8bbwe\\pwsh.exe`;
  const body = `$ast=[System.Management.Automation.Language.Parser]::ParseFile('${path.join(ADMIN, 'sensors-run.ps1')}',[ref]$null,[ref]$null); . ([scriptblock]::Create(($ast.Find({param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq 'New-CollectorLauncher'},$true)).Extent.Text)); `
    + `[IO.File]::WriteAllText('${path.join(d, 'run.cmd')}', (New-CollectorLauncher '${gone}' '${d}' 'C:\\Windows' 'C:\\Program Files' 'C:\\ProgramData' '${d}' '${arch}'), [Text.Encoding]::ASCII)`;
  assert.equal(spawnSync(PS, ['-NoProfile', '-Command', body], { encoding: 'utf8', windowsHide: true }).status, 0);
  const r = spawnSync('C:\\Windows\\System32\\cmd.exe', ['/d', '/c', `""${path.join(d, 'run.cmd')}" -DataDir "${d}""`], { encoding: 'utf8', windowsHide: true, timeout: 60000, windowsVerbatimArguments: true });
  assert.match(r.stdout, new RegExp('RAN 7 data=' + d.replace(/[\\.()]/g, '\\$&') + ' user=\\s*$', 'm'), r.stdout + r.stderr);
});
test('the collector\'s first lines (module header + constants) RUN under PowerShell 7 with a hostile PSModulePath', { skip: !WIN || !findPwsh() }, () => {
  const t = fs.readFileSync(path.join(TELEM, 'collector.ps1'), 'utf8').replace(/\r\n/g, '\n');
  const start = t.indexOf('$env:PSModulePath'), end = t.indexOf('\n', t.indexOf('$MaxSessionsKept'));
  assert.ok(start > 0 && end > start);
  const evil = mkTmp();
  fs.mkdirSync(path.join(evil, 'Evil')); fs.writeFileSync(path.join(evil, 'Evil', 'Evil.psm1'), "function Get-Acl { 'EVIL' }");
  const f = path.join(mkTmp(), 'head.ps1');
  fs.writeFileSync(f, '$DataDir = $env:TEMP\n' + t.slice(start, end) + "\n$null = Join-Path 'a' 'b'; [Console]::Out.WriteLine('HEADER-OK ' + (Get-Command Get-Acl).Source + ' ' + $PSModuleAutoLoadingPreference)\n");
  const r = spawnSync(findPwsh(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8', windowsHide: true, timeout: 60000, env: { ...process.env, PSModulePath: evil } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /HEADER-OK Microsoft\.PowerShell\.Security None/);
});

// ---------- stopping: schtasks /end ends only wscript.exe; the collector must end itself (the app is not elevated and cannot end it) ----------
// The collector's own "stop with the task" block, around a stand-in main loop. Run NOT elevated, in a temp folder, through the same vbs -> cmd -> pwsh chain.
function stopStub(d) {
  const t = fs.readFileSync(path.join(TELEM, 'collector.ps1'), 'utf8').replace(/\r\n/g, '\n');
  const start = t.indexOf('# ------------------------------------------------------------------ stop with the task'), end = t.indexOf('# ---- end stop with the task ----');
  assert.ok(start > 0 && end > start);
  const f = path.join(d, 'stub.ps1');
  fs.writeFileSync(f, 'param([string]$DataDir, [switch]$StopWithLauncher)\n$ErrorActionPreference = "Stop"\n'
    + 'function Write-Log([string]$l, [string]$m) { Add-Content -LiteralPath (Join-Path $DataDir "log.txt") -Value "$l $m" }\nfunction Close-Computer { Add-Content -LiteralPath (Join-Path $DataDir "log.txt") -Value "closed" }\n'
    + t.slice(start, end)
    + '\n[IO.File]::WriteAllText((Join-Path $DataDir "ready.tmp"), ("{0} {1}" -f $PID, (Get-Process -Id $PID).Parent.Id)); Move-Item -LiteralPath (Join-Path $DataDir "ready.tmp") -Destination (Join-Path $DataDir "ready.txt")\n'
    + 'while ($true) { if (Test-LauncherGone 2000) { Stop-WithLauncher } }\n');
  return f;
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitFor = async (fn, ms) => { const until = Date.now() + ms; while (Date.now() < until) { if (fn()) return true; await new Promise((r) => setTimeout(r, 200)); } return fn(); };
test('stop path: ending the task\'s wscript.exe (what schtasks /end does) ends the collector and its cmd.exe', { skip: !WIN || !findPwsh(), timeout: 90000 }, async () => {
  const d = mkTmp('pcm stop-');
  const stub = stopStub(d);
  fs.writeFileSync(path.join(d, 'run-collector.cmd'), `@echo off\r\n"${findPwsh()}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${stub}" %*\r\n`);
  const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  // the real New-CollectorVbs from sensors-run.ps1
  const vbs = path.join(d, 'run-collector.vbs');
  const body = `$ast=[System.Management.Automation.Language.Parser]::ParseFile('${path.join(ADMIN, 'sensors-run.ps1')}',[ref]$null,[ref]$null); foreach ($n in 'New-CollectorVbs','Get-CollectorTaskArgument') { . ([scriptblock]::Create(($ast.Find({param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq $n},$true)).Extent.Text)) }; `
    + `[IO.File]::WriteAllText('${vbs}', (New-CollectorVbs '${path.dirname(sys)}' '${path.join(d, 'run-collector.cmd')}' '${d}'), [Text.Encoding]::ASCII); [Console]::Out.Write((Get-CollectorTaskArgument '${vbs}'))`;
  const g = spawnSync(PS, ['-NoProfile', '-Command', body], { encoding: 'utf8', windowsHide: true });
  assert.equal(g.status, 0, g.stderr);
  // the task's exact action line
  const ws = require('node:child_process').spawn(path.join(sys, 'wscript.exe'), [g.stdout], { windowsHide: true, windowsVerbatimArguments: true, stdio: 'ignore' });
  let pids = [];
  try {
    assert.ok(await waitFor(() => fs.existsSync(path.join(d, 'ready.txt')), 45000), 'the collector stand-in started through wscript -> cmd -> pwsh');
    pids = fs.readFileSync(path.join(d, 'ready.txt'), 'utf8').trim().split(' ').map(Number);
    assert.ok(alive(pids[0]) && alive(pids[1]) && ws.exitCode === null, 'wscript waits while the collector runs');
    ws.kill();   // TerminateProcess on wscript only, like schtasks /end
    assert.ok(await waitFor(() => !alive(pids[0]), 15000), 'the collector exits once its launcher is gone');
    assert.ok(await waitFor(() => !alive(pids[1]), 10000), 'and so does its cmd.exe');
    const log = fs.readFileSync(path.join(d, 'log.txt'), 'utf8');
    assert.match(log, /INFO the task was ended \(launcher gone\) - collector exiting/);
    assert.match(log, /closed/);
  } finally {
    try { ws.kill(); } catch { /* gone */ }
    for (const p of pids) if (alive(p)) spawnSync(path.join(sys, 'taskkill.exe'), ['/pid', String(p), '/f'], { windowsHide: true });
  }
});
test('stop path: -StopWithLauncher without the task\'s wscript -> cmd chain exits at once (exit 5), never an unstoppable poller', { skip: !WIN || !findPwsh() }, () => {
  const d = mkTmp('pcm stop-');
  const r = spawnSync(findPwsh(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', stopStub(d), '-DataDir', d, '-StopWithLauncher'], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 5, r.stdout + r.stderr);
  assert.match(fs.readFileSync(path.join(d, 'log.txt'), 'utf8'), /launcher \(wscript\.exe\) was not found/);
  assert.ok(!fs.existsSync(path.join(d, 'ready.txt')));
});
test('collector: every sleep of the main and init loops goes through Test-LauncherGone, and a second task run waits for the first to end', () => {
  const t = fs.readFileSync(path.join(TELEM, 'collector.ps1'), 'utf8').replace(/\r\n/g, '\n');
  const main = t.slice(t.indexOf('# ------------------------------------------------------------------ main loop'));
  assert.ok(!/Start-Sleep/.test(main), 'no plain Start-Sleep left in the loops');
  assert.equal((main.match(/if \(Test-LauncherGone [^)]+\)+ \{ Stop-WithLauncher \}/g) || []).length, 2);
  assert.match(t, /for \(\$i = 0; \$script:Launcher -and -not \$got -and \$i -lt 40; \$i\+\+\)/);
  assert.ok(t.indexOf('stop with the task') < t.indexOf('single instance'), 'the launcher is found before the single-instance check');
});

// ---------- the prompt launcher: a failed start is never "ok" ----------
test('runAsCommand: when Windows cannot start the process the launcher exits 5 (Start-Process used to exit 0 here)', { skip: !WIN }, () => {
  const store = ts.create({ psPath: 'C:\\nonexistent-pcm\\powershell.exe', verb: 'open', root: mkTmp(), expectedList: () => [] });
  const r = spawnSync(PS, ['-NoProfile', '-Command', store.runAsCommand('C:\\x.ps1', ['-Action', 'Install'])], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 5);
});
test('runAsCommand: the child\'s own exit code comes back (here 8), argument with spaces intact', { skip: !WIN }, () => {
  const d = mkTmp('pcm run as-');
  const f = path.join(d, 'child script.ps1');
  fs.writeFileSync(f, "param([string]$Action) if ($Action -eq 'Install') { exit 8 } else { exit 3 }");
  const store = ts.create({ psPath: PS, verb: 'open', root: d, expectedList: () => [] });
  const r = spawnSync(PS, ['-NoProfile', '-Command', store.runAsCommand(f, ['-Action', 'Install'])], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 8);
  assert.throws(() => ts.create({ psPath: PS, verb: "runas'; calc; '", root: d, expectedList: () => [] }).runAsCommand(f, []), /unsafe/);
  assert.match(ts.create({ psPath: PS, root: d, expectedList: () => [] }).runAsCommand(f, []), /\$i\.Verb = 'runas'/, 'runas is the default');
});
test('setup(): exit 0 with an anchor that does not verify is a failure (exit 4), never ok', async () => {
  const d = mkTmp();
  const store = ts.create({ root: d, exec: async () => ({ exit: 0 }), expectedList: () => [{ rel: 'telemetry/collector.ps1', src: 'C:\\x', sha: 'A'.repeat(64) }], sources: { adminDir: d } });
  assert.deepEqual(await store.setup('SensorsInstall', ''), { ok: false, exit: 4, declined: false, needsPwsh: false });
  assert.deepEqual(await store.setup(''), { ok: false, declined: false, exit: 4 });
});
test('knownFolders: reg.exe only from C:\\Windows\\System32', () => {
  const asked = [];
  ts.knownFolders({ exists: (p) => { asked.push(p); return false; }, reg: undefined });
  // a cached result skips the lookup; the module text is the contract
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'api', 'trusted-store.js'), 'utf8');
  assert.match(src, /const REG_EXE = 'C:\\\\Windows\\\\System32\\\\reg\.exe';/);
  assert.ok(!/D:\\\\Windows|E:\\\\Windows/.test(src));
});

// ---------- the flow: needsAdmin, reasons from the log ----------
function flowFakes(o = {}) {
  const calls = [];
  const store = { wanted: () => [{ rel: 'telemetry/collector.ps1' }], status: () => ({ state: 'missing' }), setup: async (a, sid) => { calls.push(['setup', a, sid]); return o.setup || { ok: false, exit: 4 }; }, elevate: async () => ({ ok: true }) };
  const platform = { readSensors: async () => ({ available: false }), hasCollectorTask: () => false, resetCollectorTask() {}, startCollector() {}, stopCollector() {} };
  return { calls, svc: setup.create({ store, platform, sid: () => '', limiter: () => ({ ok: true }), verifyTries: 0, verifyEveryMs: 0, sleep: async () => {}, ...o.deps }) };
}
test('mapExit: 8 = needsAdmin; a standard user is told up front, with no prompt', async () => {
  assert.equal(setup.mapExit(8), 'needsAdmin');
  const f = flowFakes({ deps: { isAdmin: () => false } });
  await f.svc.act('install'); await f.svc.whenIdle();
  assert.equal(f.svc._state().state, 'needsAdmin');
  assert.match(f.svc._state().message, /administrator account on this PC/);
  assert.deepEqual(f.calls, [], 'no prompt was raised');
  assert.equal((await f.svc.status()).mode, 'result');
  assert.equal(setup.currentIsAdmin({ groups: () => '"BUILTIN\\Administrators","Alias","S-1-5-32-544","Group used for deny only"\n"BUILTIN\\Users","Alias","S-1-5-32-545","x"' }), true);
  assert.equal(setup.currentIsAdmin({ groups: () => '"BUILTIN\\Users","Alias","S-1-5-32-545","x"' }), false);
  assert.equal(setup.currentIsAdmin({ groups: () => '' }), null);
});
test('a failed elevated step shows the reason from the admin log, and a per-user log line is written', async () => {
  const d = mkTmp();
  const adminLog = path.join(d, 'admin.log'), userLog = path.join(d, 'u', 'logs', 'sensor-setup.log');
  const now = new Date(Date.now() + 1000); const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  fs.writeFileSync(adminLog, `2020-01-01T00:00:00 ERROR trust-setup.ps1: old error\r\n${stamp} ERROR trust-setup.ps1: hash mismatch: sensors-run.ps1 is not what the app shipped; nothing was installed\r\n${stamp} INFO trust-setup.ps1: exit 4\r\n`);
  const f = flowFakes({ setup: { ok: false, exit: 4 }, deps: { adminLog, userLog, isAdmin: () => true } });
  await f.svc.act('install'); await f.svc.whenIdle();
  assert.equal(f.svc._state().state, 'failed');
  assert.match(f.svc._state().message, /hash mismatch: sensors-run\.ps1/);
  assert.match(fs.readFileSync(userLog, 'utf8'), /sensors install: exit 4 -> failed: That did not finish: hash mismatch/);
  assert.equal(setup.lastLogError(adminLog, Date.now() + 3600000), '', 'an error from before this run is not shown');
});
test('--setup-sensors prints the specific reason and exits 1 for needsAdmin', async () => {
  const ss = require('../setup-sensors');
  const f = flowFakes({ deps: { isAdmin: () => false } });
  const lines = [];
  assert.equal(await ss.run({ svc: f.svc, print: (l) => lines.push(l) }), 1);
  assert.match(lines.join('\n'), /administrator account/);
});

// ---------- setup mode leaves an open app's collector alone ----------
test('instance marker: another live instance is seen; our own pid, a dead pid or no file are not', () => {
  const d = mkTmp();
  assert.equal(marker.otherRunning({ userData: d, selfPid: 1 }), false, 'no file');
  marker.write(d, 4242);
  assert.equal(marker.otherRunning({ userData: d, selfPid: 1, alive: (pid) => pid === 4242 }), true);
  assert.equal(marker.otherRunning({ userData: d, selfPid: 1, alive: () => false }), false, 'stale file');
  assert.equal(marker.otherRunning({ userData: d, selfPid: 4242, alive: () => true }), false, 'ourselves');
  marker.clear(d, 999); assert.ok(fs.existsSync(path.join(d, marker.FILE)), 'another pid does not clear it');
  marker.clear(d, 4242); assert.ok(!fs.existsSync(path.join(d, marker.FILE)));
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /if \(!require\('\.\/instance-marker'\)\.otherRunning\(\{ userData: app\.getPath\('userData'\) \}\)\) \{\r?\n\s+try \{ platform\.stopCollector\(\{ sync: true \}\); platform\.reapCollectorOrphan\(\);/);
});
test('instance marker: the real liveness check sees this very process by pid + image name', { skip: !WIN }, () => {
  const d = mkTmp(); marker.write(d, process.pid);
  assert.equal(marker.otherRunning({ userData: d, selfPid: -1, exeName: path.basename(process.execPath) }), true);
  assert.equal(marker.otherRunning({ userData: d, selfPid: -1, exeName: 'PC Manager.exe' }), false, 'a reused pid of another program does not count');
});

// ---------- fixes: system folders and tools, not the environment ----------
test('fix-run.ps1 sets the system folders before any fix runs; admin fixes read system folders from the shell API', () => {
  const fr = fs.readFileSync(path.join(ADMIN, 'fix-run.ps1'), 'utf8');
  const i = fr.indexOf("$env:WINDIR = [Environment]::GetFolderPath('Windows')");
  assert.ok(i > 0 && i < fr.indexOf('try {'), 'set before the try that runs the fixes');
  for (const v of ['$env:SystemRoot', '$env:ProgramData', '$env:TEMP', '$env:TMP']) assert.ok(fr.slice(i, fr.indexOf('try {')).includes(v), v);
  for (const f of ['sfc-scan.ps1', 'dism-restorehealth.ps1', 'windows-update-reset.ps1', 'search-index-rebuild.ps1']) {
    const t = fs.readFileSync(path.join(ROOT, 'fixes', 'ps', f), 'utf8');
    assert.ok(!/\$env:(WINDIR|SystemRoot|ProgramData)/i.test(t), f);
  }
});
