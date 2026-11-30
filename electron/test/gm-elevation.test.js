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
  const script = el.bootstrap({ action: 'Resume', scriptDir: 'C:\\App\\GameMode' });
  assert.ok(!/calc|2099|previous/.test(script));
});

test('gm-elevate: in-memory bootstrap, admin-only stage, the COPY is hashed against the baked value, fixed action, nothing from userData', () => {
  const hashes = require('../api/gm-hashes.json');
  const s = el.bootstrap({ action: 'Pause', scriptDir: 'C:\\Program Files\\App\\GameMode' });
  assert.ok(s.includes(hashes['GameModeUpdates.ps1']), 'baked SHA-256 embedded');
  assert.match(s, /\.stage/); assert.match(s, /S-1-5-32-544/); assert.match(s, /hash mismatch/); assert.match(s, /-Action Pause/);
  assert.match(s, /GetFolderPath\('ProgramFiles'\)/, 'the system folders come from the shell API, not from the (user-controlled) environment');
  assert.ok(!/\$env:|LOCALAPPDATA|userData|gamemode-state/i.test(s));
  const cmd = el.elevateCommand(s, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.ok(/-EncodedCommand/.test(cmd) && !/'-File'/.test(cmd), 'no -File: nothing on disk to swap while the prompt is open');
  assert.throws(() => el.bootstrap({ action: 'Pause; calc', scriptDir: 'x' }), /bad action/);
  assert.throws(() => el.bootstrap({ action: 'Pause', scriptDir: 'x', hashes: {} }), /No baked hash/);
});

test('gm-elevate: the baked hash is what PowerShell computes for the payload file, and a lone CR would change it', { skip: !win }, () => {
  const f = path.join(PAYLOAD, 'GameMode', 'GameModeUpdates.ps1');
  const s = el.bootstrap({ action: 'Pause', scriptDir: path.dirname(f) });
  const norm = /\$lat = [^\n]*?\[string\]\[char\]10\)\)/.exec(s)[0];
  const hashOf = (file) => spawnSync(PS, ['-NoProfile', '-Command', `$b=[IO.File]::ReadAllBytes('${file}'); ${norm}; [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-','')`], { encoding: 'utf8' }).stdout.trim();
  assert.equal(hashOf(f), require('../api/gm-hashes.json')['GameModeUpdates.ps1']);
  const t = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gmh-')), 'x.ps1');
  fs.writeFileSync(t, fs.readFileSync(f, 'utf8') + '\r# lone cr\r'); assert.notEqual(hashOf(t), hashOf(f));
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
