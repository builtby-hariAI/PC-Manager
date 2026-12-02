// Built by Hari - MIT License
'use strict';
// Security review 3, MED 5 and MED 6: Game Mode never elevates a user-writable script and never takes HKLM values from the user-writable state file;
// the legacy PowerShell server and integrity script no longer elevate anything. Fakes only: nothing here elevates or writes HKLM.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const gm = require('../api/gamemode');
const el = require('../api/gm-elevate');

const ROOT = path.join(__dirname, '..', '..');
const PAYLOAD = path.join(ROOT, 'installer', 'payload');
const PS = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const win = process.platform === 'win32';

function flow(initial, psSteps) {
  const calls = []; let state = initial ? JSON.parse(JSON.stringify(initial)) : null;
  const run = gm.extrasFlow({
    runPs: async (action, o) => { calls.push(['ps', action, !!o.dryRun]); return { ok: true, steps: JSON.parse(JSON.stringify(psSteps || {})) }; },
    elevateUpdates: async (a) => { calls.push(['elevate', a]); return { ok: true }; },
    readState: () => (state ? JSON.parse(JSON.stringify(state)) : null),
    writeState: (f, s) => { state = s; },
  });
  return { run, calls, state: () => state };
}

test('game mode: the Windows Update pause is run by the app through the hash-verified worker, and only when the user allowed it', async () => {
  const allowed = flow({}, { windowsUpdate: { status: 'needs-admin' } });
  const r = await allowed.run('Engage', { allowElevate: true, stateFile: 'x' });
  assert.deepEqual(allowed.calls, [['ps', 'Engage', false], ['elevate', 'Pause']]);
  assert.equal(r.steps.windowsUpdate.status, 'done');
  assert.deepEqual(allowed.state().updates, { adminHeld: true }, 'only a marker is saved in the user-writable file, no registry values');
  const notAllowed = flow({}, { windowsUpdate: { status: 'needs-admin' } });
  await notAllowed.run('Engage', { allowElevate: false, stateFile: 'x' });
  assert.deepEqual(notAllowed.calls, [['ps', 'Engage', false]], 'no prompt unless ui.gm.elevate is on');
  const dry = flow({}, { windowsUpdate: { status: 'needs-admin' } });
  await dry.run('Engage', { allowElevate: true, dryRun: true, stateFile: 'x' });
  assert.ok(!dry.calls.some((c) => c[0] === 'elevate'), 'a dry run never elevates');
});

test('game mode: a forged state file cannot hand values to the elevated step (the worker takes only the action name)', async () => {
  const forged = flow({ updates: { previous: { PauseUpdatesExpiryTime: '2099-01-01T00:00:00Z; calc' } }, power: { previous: 'x; calc' } });
  await forged.run('Restore', { allowElevate: true, stateFile: 'x' });
  assert.deepEqual(forged.calls.map((c) => c[0] + ':' + c[1]), ['elevate:Resume', 'ps:Restore'], 'resume runs BEFORE the per-user restore, with no data');
  assert.ok(!('updates' in forged.state()), 'the marker is cleared once the admin step succeeded');
  const cmd = el.elevateCommand('Resume', require('../api/trusted-store').create({ root: 'C:\\ProgramData\\PCManager\\trusted', sources: {} }));
  assert.ok(!/calc|2099|previous/.test(cmd));
});

test('gm-elevate: ONE RunAs of gm-run.ps1 from the admin-owned trusted folder, a fixed action, no code, nothing from userData; refuses without a prompt when the anchor is missing', async () => {
  const store = require('../api/trusted-store').create({ root: 'C:\\ProgramData\\PCManager\\trusted', sources: {} });
  const cmd = el.elevateCommand('Pause', store);
  assert.match(cmd, /\$i\.Verb = 'runas'/); assert.match(cmd, /-File "C:\\ProgramData\\PCManager\\trusted\\gm-run\.ps1" -Action Pause'/);
  assert.ok(!/EncodedCommand|\$env:|LOCALAPPDATA|userData|gamemode-state/i.test(cmd), 'no code and nothing from the user profile travels');
  assert.throws(() => el.elevateCommand('Pause; calc', store), /bad action/);
  const seen = [];
  const fake = { elevate: async (rel, args) => { seen.push([rel, args]); return { ok: false, needsSetup: true }; } };
  const r = await el.createElevator('x', { store: fake })('Pause');
  assert.deepEqual(seen, [['gm-run.ps1', ['-Action', 'Pause']]]); assert.equal(r.needsSetup, true);
  await assert.rejects(() => el.createElevator('x', { store: fake })('Pause; calc'), /bad action/);
});

test('L9: at most one UAC prompt per action per minute; a repeat inside the window is refused without a prompt', async () => {
  let t = 1000; const seen = [];
  const e = el.createElevator('x', { store: { elevate: async (rel, args) => { seen.push(args[1]); return { ok: true }; } }, now: () => t });
  assert.equal((await e('Pause')).ok, true);
  assert.deepEqual(await e('Pause'), { ok: false, rateLimited: true });
  assert.equal((await e('Resume')).ok, true, 'a different action has its own window');
  t += 61000; assert.equal((await e('Pause')).ok, true);
  assert.deepEqual(seen, ['Pause', 'Resume', 'Pause']);
});

test('L8: the external-link allow check, the CSP without the foreign port, and a constant-time API token compare', () => {
  const main = read(ROOT, 'electron', 'main.js');
  const safe = eval('(' + /function safeExternal[\s\S]*?\r?\n\}\r?\n/.exec(main)[0] + ')');
  for (const u of ['https://github.com/builtby-hariAI/PC-Manager', 'https://example.com/a?b=1']) assert.equal(safe(u), true, u);
  for (const u of ['http://github.com', 'https://127.0.0.1/', 'https://192.168.1.1', 'https://u:p@github.com', 'https://localhost', 'https://printer.local', 'https://evil', 'file:///c:/x', 'javascript:alert(1)']) assert.equal(safe(u), false, u);
  assert.ok(!/openExternal\(url\)/.test(main.replace(/safeExternal\(url\)\) shell\.openExternal\(url\)/g, '')), 'every openExternal goes through safeExternal');
  assert.ok(!/48779/.test(read(ROOT, 'electron', 'page.js')), 'connect-src no longer allows a port the app does not own');
  assert.match(read(ROOT, 'electron', 'api', 'router.js'), /timingSafeEqual/);
});

test('gm flow: when the admin setup is missing Game Mode still engages, and says so instead of claiming Windows Update was paused', async () => {
  const calls = [];
  const run = gm.extrasFlow({
    runPs: async () => ({ ok: true, steps: { windowsUpdate: { status: 'needs-admin' } } }),
    elevateUpdates: async (a) => { calls.push(a); return { ok: false, needsSetup: true }; },
    readState: () => null, writeState: () => { throw new Error('no marker without a pause'); },
  });
  const res = await run('Engage', { allowElevate: true, stateFile: 'x' });
  assert.equal(res.steps.windowsUpdate.status, 'needs-setup'); assert.match(res.steps.windowsUpdate.detail, /admin setup/);
});

test('gm-run.ps1, really executed in a throw-away tree: runs the pinned script, refuses a changed one (exit 6) and a bad action', { skip: !win }, () => {
  const crypto = require('node:crypto');
  const src = read(ROOT, 'electron', 'admin', 'gm-run.ps1');
  const h = (t) => crypto.createHash('sha256').update(Buffer.from(t.replace(/\r/g, ''))).digest('hex').toUpperCase();
  const go = (tamper, action = 'Pause') => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gmrun-'));
    const trusted = path.join(dir, 'PCManager', 'trusted'); fs.mkdirSync(path.join(trusted, 'gm'), { recursive: true });
    const body = "param([string]$Action)\r\nSet-Content -LiteralPath (Join-Path $PSScriptRoot 'ran.txt') $Action\r\nexit 0\r\n";
    fs.writeFileSync(path.join(trusted, 'gm', 'GameModeUpdates.ps1'), tamper ? body + 'Start-Process calc.exe\r\n' : body);
    fs.writeFileSync(path.join(trusted, 'pins.json'), JSON.stringify({ 'gm/GameModeUpdates.ps1': h(body) }));
    // the real script, folders redirected to the throw-away tree, owner/ACL check replaced (it needs real admin ownership)
    const sc = src.split("[Environment]::GetFolderPath('CommonApplicationData')").join('$env:PCM_TEST_PD').replace('$bad = Test-TrustedDir $root', '$bad = $null');
    const f = path.join(dir, 'gm-run.ps1'); fs.writeFileSync(f, sc);
    const r = spawnSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f, '-Action', action], { encoding: 'utf8', env: { ...process.env, PCM_TEST_PD: dir } });
    const ran = path.join(trusted, 'gm', 'ran.txt');
    return { rc: r.status, ran: fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').trim() : null };
  };
  assert.deepEqual(go(false), { rc: 0, ran: 'Pause' });
  assert.deepEqual(go(true), { rc: 6, ran: null }, 'a script that does not match its pin never runs');
  const bad = go(false, 'Pause; calc'); assert.notEqual(bad.rc, 0); assert.equal(bad.ran, null);
});

test('GameModeExtras.ps1 never elevates and never writes HKLM; GameModeUpdates.ps1 is the only HKLM writer', () => {
  const x = read(PAYLOAD, 'GameMode', 'GameModeExtras.ps1');
  assert.ok(!/RunAs/i.test(x) && !/PSCommandPath/.test(x), 'no elevated -File of itself');
  assert.ok(!/(Set|New|Remove)-ItemProperty[^\n]*\$WuKey/.test(x) && !/New-Item[^\n]*\$WuKey/.test(x), 'no HKLM write');
  const u = read(PAYLOAD, 'GameMode', 'GameModeUpdates.ps1');
  assert.match(u, /Program Files|GetFolderPath\('ProgramFiles'\)/); assert.match(u, /Test-AdminItem \$file/);
  assert.ok(!/LOCALAPPDATA|StateFile|userData/.test(u), 'reads nothing from the user profile');
});

function runPsFunctions(file, names, tail) {
  const body = `$ast=[System.Management.Automation.Language.Parser]::ParseFile('${file}',[ref]$null,[ref]$null); foreach($n in ${JSON.stringify(names).replace(/"/g, "'").replace('[', '@(').replace(']', ')')}){ . ([scriptblock]::Create(($ast.Find({param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq $n},$true)).Extent.Text)) }; ${tail}`;
  return spawnSync(PS, ['-NoProfile', '-Command', body], { encoding: 'utf8' });
}

test('GameModeUpdates.ps1: values read back are validated (ISO time or dropped), real PowerShell', { skip: !win }, () => {
  const f = path.join(PAYLOAD, 'GameMode', 'GameModeUpdates.ps1');
  const tail = "$WuNames='PauseUpdatesExpiryTime','PauseFeatureUpdatesEndTime','PauseQualityUpdatesEndTime','PauseUpdatesStartTime'; $IsoRx='^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,7})?Z$'; " +
    "$r = ConvertTo-CleanPrevious ([pscustomobject]@{ PauseUpdatesExpiryTime='2026-12-01T10:00:00Z'; PauseFeatureUpdatesEndTime='C:\\evil'; PauseQualityUpdatesEndTime=5; Extra='x' }); " +
    "($WuNames | % { $n=$_; if ($null -eq $r[$n]) { $n + '=null' } else { $n + '=' + $r[$n] } }) -join ';'";
  const r = runPsFunctions(f, ['Test-IsoTime', 'ConvertTo-CleanPrevious'], tail);
  assert.equal(r.stdout.trim(), 'PauseUpdatesExpiryTime=2026-12-01T10:00:00Z;PauseFeatureUpdatesEndTime=null;PauseQualityUpdatesEndTime=null;PauseUpdatesStartTime=null', r.stderr);
});

test('GameModeExtras.ps1 (real PowerShell, dry run): a forged state file yields no power or notification action and no powercfg argument', { skip: !win }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gmforged-')); const sf = path.join(dir, 'state.json');
  fs.writeFileSync(sf, JSON.stringify({ power: { previous: 'x; calc' }, toasts: { previous: 7 }, updates: { previous: { PauseUpdatesExpiryTime: 'evil' } } }));
  const out = spawnSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(PAYLOAD, 'GameMode', 'GameModeExtras.ps1'), '-Action', 'Restore', '-DryRun', '-StateFile', sf], { encoding: 'utf8' });
  const j = JSON.parse(out.stdout.trim().split(/\r?\n/).pop());
  assert.ok(!j.steps.power && !j.steps.notifications, 'forged power / notification values are dropped: ' + JSON.stringify(j.steps));
  assert.ok(!out.stdout.includes('calc'));
});

test('legacy PowerShell server and integrity script never elevate (security review 3, MED 6): the offline shortcut still reaches them, so the elevation path is gone', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const files = walk(path.join(PAYLOAD, 'StartHere')).concat(walk(path.join(PAYLOAD, 'GameMode')), walk(path.join(PAYLOAD, 'Tools'))).filter((f) => /\.(ps1|vbs|cmd|bat)$/i.test(f));
  assert.ok(files.length > 10);
  const offenders = files.filter((f) => /-Verb\s+RunAs/i.test(fs.readFileSync(f, 'utf8')) && !/INTEGRATION|uninstall-elevated|setup-elevated/.test(path.basename(f)));
  assert.deepEqual(offenders.map((f) => path.relative(PAYLOAD, f)), [], 'no payload script starts an elevated process');
  const ext = read(PAYLOAD, 'StartHere', 'app', 'server-ext.ps1');
  assert.ok(!/function Invoke-HGElevated/.test(ext) && !/elevated-\$label/.test(ext), 'the helper that wrote app\\elevated-*.ps1 into the user-writable folder is gone');
  assert.ok(!/setup-elevated\.ps1' *\)? *-Verb|-File "' \+ \$setup/.test(ext));
  const ti = read(PAYLOAD, 'StartHere', 'app', 'integrity', 'Test-Integrity.ps1');
  assert.ok(!/Start-Process powershell\.exe -Verb RunAs/.test(ti), 'no ready-made elevated -File command');
});

test('the app itself never calls the dead elevation scripts', () => {
  const dead = /setup-elevated\.ps1|Test-Integrity\.ps1|server-ext\.ps1|server\.ps1/;
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'test' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
  const calls = walk(path.join(ROOT, 'electron')).filter((f) => /\.js$/.test(f)).filter((f) => dead.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(calls.map((f) => path.relative(ROOT, f)).filter((f) => !/electron.(settings|page|api.(telemetry|icons))\.js|platform.win.apps\.js/.test(f)), [], 'only comments mention them');
  for (const f of calls) for (const line of fs.readFileSync(f, 'utf8').split('\n').filter((l) => dead.test(l))) assert.match(line.trim(), /^(\/\/|\*|\/\*)/, f + ': ' + line.trim());
});
