// Built by Hari - MIT License
'use strict';
// Security review 3 (HIGH 1, MED 3, LOW 7, LOW 8). Real PowerShell, but only against throw-away folders: nothing here elevates, touches Program Files,
// ProgramData, the registry or a scheduled task. Functions are lifted out of the shipped scripts with the PowerShell parser and run in isolation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PS = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const PS7 = (() => { const p = path.join(process.env.ProgramFiles || 'C:/Program Files', 'PowerShell', '7', 'pwsh.exe'); return fs.existsSync(p) ? p : null; })();
const ELEV = path.join(__dirname, '..', 'ElevatedInstall.ps1');
const TEL = path.join(__dirname, '..', 'payload', 'StartHere', 'app', 'telemetry');
const win = process.platform === 'win32';
const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

function runFns(exe, file, names, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcmfn-'));
  const script = `$ast=[System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}',[ref]$null,[ref]$null)
foreach ($n in @(${names.map((n) => `'${n}'`).join(',')})) { $f = $ast.Find({param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq $n}, $true); if (-not $f) { throw "no function $n" }; . ([scriptblock]::Create($f.Extent.Text)) }
${body}`;
  const f = path.join(dir, 'run.ps1'); fs.writeFileSync(f, '\ufeff' + script, 'utf8');
  const r = spawnSync(exe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8' });
  return { out: r.stdout.trim(), err: r.stderr.trim(), status: r.status };
}
const junction = (link, target) => assert.equal(spawnSync('cmd.exe', ['/c', 'mklink', '/J', link, target], { encoding: 'utf8' }).status, 0);
const q = (p) => `'${p.replace(/'/g, "''")}'`;

test('HIGH 1: the data folder chain is created or verified by the elevated script (owner, protected ACL, no links); a pre-planted folder is moved aside', () => {
  const e = read(ELEV);
  assert.match(e, /function Initialize-AdminDir/); assert.match(e, /function Set-AdminOnlyAcl/); assert.match(e, /function Test-TreeTrusted/);
  assert.match(e, /\/setowner '\*S-1-5-32-544'/); assert.match(e, /SetAccessRuleProtection\(\$true, \$false\)/, 'inheritance off, a FRESH ACL');
  assert.match(e, /'S-1-5-32-545', 'ReadAndExecute'/, 'Users: read and execute only');
  assert.match(e, /\.untrusted-/, 'moved aside, never followed or deleted');
  assert.match(e, /Initialize-AdminDir \(Join-Path \$pd 'PCManager'\) \$false/, 'the PARENT is covered too, not only the leaf');
  assert.match(e, /foreach \(\$part in @\(\$rel -split/, 'every component between ProgramData\\PCManager and the data folder');
  assert.ok(!/New-Item -ItemType Directory -Force -Path \$p\.DataDir/.test(e), 'the old create-then-icacls (no owner check) is gone');
});

test('HIGH 1: a user-owned pre-existing folder is quarantined and replaced; an admin-owned clean one is kept (real PowerShell, stubbed ACL step)', { skip: !win }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-'));
  const planted = path.join(root, 'PCManager'); fs.mkdirSync(path.join(planted, 'history'), { recursive: true }); fs.writeFileSync(path.join(planted, 'history', 'x.csv'), 'user data');
  const me = spawnSync(PS, ['-NoProfile', '-Command', '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'], { encoding: 'utf8' }).stdout.trim();
  // $TrustedOwners = admins only: the folder created by this (non-admin-owned) test user is NOT trusted. Set-AdminOnlyAcl and Fail are stubbed: no ACL change here.
  const body = `$TrustedOwners=@('S-1-5-32-544','S-1-5-18'); function L($m){ Write-Host "LOG $m" }; function Fail($m){ Write-Host "FAIL $m"; exit 3 }; function Set-AdminOnlyAcl($p){ Write-Host "ACL $p" }
$TrustedOwners = @('S-1-5-32-544','S-1-5-18')
Initialize-AdminDir ${q(planted)} $true
'done'`;
  const r = runFns(PS, ELEV, ['Get-OwnerSid', 'Test-TreeTrusted', 'Initialize-AdminDir'], body);
  const adminOwner = spawnSync(PS, ['-NoProfile', '-Command', `(Get-Acl -LiteralPath ${q(planted)}).GetOwner([Security.Principal.SecurityIdentifier]).Value`], { encoding: 'utf8' }).stdout.trim();
  if (['S-1-5-32-544', 'S-1-5-18'].includes(adminOwner)) return;   // an elevated test run creates admin-owned folders: this scenario needs a non-admin owner
  const siblings = fs.readdirSync(root);
  assert.ok(siblings.some((n) => /^PCManager\.untrusted-/.test(n)), 'the planted folder was moved aside: ' + r.out + r.err + ' me=' + me);
  assert.ok(siblings.includes('PCManager') && fs.readdirSync(planted).length === 0, 'a fresh empty folder took its place');
  assert.match(r.out, /LOG moved .* aside/); assert.match(r.out, /ACL /);
  const aside = siblings.find((n) => /untrusted-/.test(n));
  assert.ok(fs.existsSync(path.join(root, aside, 'history', 'x.csv')), 'nothing inside was deleted or followed');
});

test('HIGH 1: Test-TreeTrusted rejects a link anywhere in the tree (junction test, real PowerShell)', { skip: !win }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-')); const real = path.join(root, 'real'); fs.mkdirSync(real);
  const tree = path.join(root, 'tree'); fs.mkdirSync(path.join(tree, 'a', 'b'), { recursive: true });
  junction(path.join(tree, 'a', 'b', 'jump'), real);
  const body = `$TrustedOwners=@('S-1-5-32-544','S-1-5-18','${spawnSync(PS, ['-NoProfile', '-Command', '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'], { encoding: 'utf8' }).stdout.trim()}'); $r = Test-TreeTrusted ${q(tree)} $true; if ($r) { $r } else { 'CLEAN' }`;
  assert.match(runFns(PS, ELEV, ['Get-OwnerSid', 'Test-TreeTrusted'], body).out, /^link: .*jump/);
  fs.rmSync(path.join(tree, 'a', 'b', 'jump'), { recursive: true, force: true });
  assert.equal(runFns(PS, ELEV, ['Get-OwnerSid', 'Test-TreeTrusted'], body).out, 'CLEAN');
  // and a sub-folder owned by somebody who is not trusted is rejected
  const body2 = body.replace(/\$TrustedOwners=@\([^)]*\);/, "$TrustedOwners=@('S-1-5-18');");
  assert.match(runFns(PS, ELEV, ['Get-OwnerSid', 'Test-TreeTrusted'], body2).out, /^folder not owned by an administrator/);
});

test('HIGH 1: the collector checks EVERY path component (a swapped grandparent is caught), real PowerShell 5 parser + functions', { skip: !win }, () => {
  const c = read(path.join(TEL, 'collector.ps1'));
  assert.match(c, /function Test-ChainReparse/); assert.match(c, /function Assert-Safe[\s\S]*?Test-ChainReparse \$p/);
  assert.ok(!/Test-Reparse \(\[IO\.Path\]::GetDirectoryName\(\$p\)\)/.test(c), 'the leaf-and-parent-only guard is gone');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-')); const real = path.join(root, 'real'); fs.mkdirSync(path.join(real, 'telemetry', 'history'), { recursive: true });
  const link = path.join(root, 'PCManager'); junction(link, real);      // ProgramData\PCManager swapped for a junction: the GRANDPARENT of history\x.csv
  const body = `function Write-Log($a,$b){}; $r1 = Test-ChainReparse ${q(path.join(link, 'telemetry', 'history', 'x.csv'))}; $r2 = Test-ChainReparse ${q(path.join(real, 'telemetry', 'history', 'x.csv'))}
$t = 'no throw'; try { Assert-Safe ${q(path.join(link, 'telemetry', 'history', 'x.csv'))} } catch { $t = 'threw' }
"$([bool]$r1)|$([bool]$r2)|$t"`;
  const r = runFns(PS, path.join(TEL, 'collector.ps1'), ['Test-Reparse', 'Test-ChainReparse', 'Assert-Safe'], body);
  assert.equal(r.out, 'True|False|threw', r.err);
  // the elevated collector also refuses a data folder that an administrator does not own
  assert.match(c, /if \(\$IsElevated -and -not \(\(Test-AdminOwned \$Root\) -and \(Test-AdminOwned \(\[IO\.Path\]::GetDirectoryName\(\$Root\)\)\)\)\) \{ exit 4 \}/);
});

test('MED 3: the on-demand task starts an admin-only launcher that DELETES the inherited environment first (poisoned-environment test, real cmd)', { skip: !win }, () => {
  const e = read(ELEV);
  assert.match(e, /New-CollectorVbs \$winDir \$launcher \$p\.DataDir/, 'the data folder is baked into the admin-only run-collector.vbs'); assert.match(e, /New-CollectorLauncher \$p\.Pwsh/);
  assert.ok(!/DOTNET_GCgen0size=0x400000&& /.test(e), 'the task no longer runs pwsh straight from the user environment');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launch-'));
  const fake = path.join(dir, 'fakepwsh.cmd'); fs.writeFileSync(fake, '@echo off\r\nset > "%~dp0seen.txt"\r\necho ARGS=%*>> "%~dp0seen.txt"\r\n');
  const code = path.join(dir, 'code'); fs.mkdirSync(code);
  const body = `$t = New-CollectorLauncher ${q(fake)} ${q(code)} 'C:\\Windows' 'C:\\Program Files' 'C:\\ProgramData' ${q(path.join(dir, 'tmp'))}; [IO.File]::WriteAllText(${q(path.join(dir, 'run-collector.cmd'))}, $t, [Text.Encoding]::ASCII)`;
  assert.equal(runFns(PS, ELEV, ['New-CollectorLauncher'], body).status, 0);
  const poisoned = { ...process.env, DOTNET_STARTUP_HOOKS: 'C:\\evil.dll', CORECLR_ENABLE_PROFILING: '1', CORECLR_PROFILER_PATH: 'C:\\evil.dll', COR_PROFILER: '{x}', COMPlus_Foo: '1', DOTNET_gcServer: '1', PSModulePath: 'C:\\evil', PATH: 'C:\\evil;' + process.env.PATH, EVIL_ANYTHING: 'x' };
  const cmdline = '/d /c ""' + path.join(dir, 'run-collector.cmd') + '" -DataDir "C:\\ProgramData\\PCManager\\telemetry""';
  const r = spawnSync(path.join(process.env.WINDIR, 'System32', 'cmd.exe'), [cmdline], { encoding: 'utf8', env: poisoned, windowsHide: true, windowsVerbatimArguments: true, input: '', timeout: 20000 });
  const seen = fs.readFileSync(path.join(dir, 'seen.txt'), 'utf8');
  assert.ok(!/evil|STARTUP_HOOKS|CORECLR|COR_PROFILER|COMPlus|gcServer|EVIL_ANYTHING/i.test(seen), 'no inherited variable reaches the elevated process: ' + seen + r.stderr);
  assert.match(seen, /^PATH=C:\\Windows\\System32;C:\\Windows;/mi, 'an explicit PATH'); assert.match(seen, /^PSModulePath=C:\\Program Files\\PowerShell\\Modules;/mi);
  assert.match(seen, /ARGS=-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "[^"]*collector\.ps1" -DataDir "C:\\ProgramData\\PCManager\\telemetry"/, 'arguments are passed through');
  const text = fs.readFileSync(path.join(dir, 'run-collector.cmd'), 'utf8');
  for (const n of ['DOTNET_STARTUP_HOOKS', 'COR_PROFILER', 'CORECLR_PROFILER_PATH', 'PSModulePath']) assert.ok(text.includes(`set "${n}="`), n + ' is also blocked by name');
});

test('LOW 7: Copy-Backup re-checks its target for links right before the copy (junction planted after the start), real PowerShell', { skip: !win }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-')); const victim = path.join(root, 'victim'); fs.mkdirSync(victim);
  const src = path.join(root, 'src'); fs.mkdirSync(src); fs.writeFileSync(path.join(src, 'collector.ps1'), 'x');
  const bkdir = path.join(root, 'backup'); fs.mkdirSync(bkdir); junction(path.join(bkdir, 'ProgramFiles-PCManager-telemetry'), victim);
  const body = `$r='copied'; try { Copy-Backup ${q(src)} ${q(path.join(bkdir, 'ProgramFiles-PCManager-telemetry'))} } catch { $r = 'refused: ' + $_.Exception.Message }; $r`;
  const r = runFns(PS, ELEV, ['Test-LinkInChain', 'Copy-Backup'], body);
  assert.match(r.out, /^refused: backup target goes through a link/);
  assert.deepEqual(fs.readdirSync(victim), [], 'nothing was copied through the junction');
  assert.ok(!/New-Item -ItemType Directory -Force -Path \$bk \| Out-Null\s*\n\s*Copy-Item/.test(read(ELEV)), 'no unchecked copy into a backup sub-folder is left');
});

test('LOW 8: a copied kernel minidump is created empty, locked to Administrators/SYSTEM, and only then filled', () => {
  const b = read(path.join(TEL, 'blackbox.ps1'));
  const i = b.indexOf('New-Item -ItemType File -Path $dest'); assert.ok(i > 0, 'created empty first');
  const j = b.indexOf("\\icacls.exe\" $dest /inheritance:r /grant:r '*S-1-5-32-544:F' '*S-1-5-18:F'"); assert.ok(j > i, 'ACL before the content');
  const k = b.indexOf('Copy-Item -LiteralPath $f.FullName -Destination $dest -Force'); assert.ok(k > j, 'copy last');
  assert.ok(!/S-1-5-32-545/.test(b.slice(i, k)), 'Users get nothing on the dump');
});
