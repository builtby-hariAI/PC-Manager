// Built by Hari - MIT License
'use strict';
// Game Mode journal (crash mid-engage, partial restore) and the event-driven game detection helper.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const gamemode = require('../api/gamemode');
const fgwatch = require('../api/fgwatch');

function engineWith(stateDir, over = {}) {
  const calls = { launched: [], loaded: [] };
  const procs = [{ name: 'chrome.exe' }, { name: 'msedge.exe' }];
  const deps = {
    stateDir, sleep: async () => {},
    settings: { get: () => ({ 'ui.gm.browsers': 'close' }), set() {} },
    ollama: { ps: async () => ['m1', 'm2'], unload: async () => true, load: async (m) => { calls.loaded.push(m); return true; } },
    hariai: { voice: async () => 'ok' },
    listProcesses: async () => procs,
    closeBrowser: async () => { procs.length = 0; },
    browserPath: (id) => 'C:/b/' + id + '.exe', launch: (p) => calls.launched.push(p),
    extras: async () => ({ ok: true, steps: {} }),
    ...over,
  };
  return { e: gamemode.create(deps), calls, procs };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-gm-'));
const stateOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'gamemode-engine.json'), 'utf8'));

test('journal: a crash in the middle of engage leaves what was changed, and Restore puts it back', async () => {
  const dir = tmp(); let n = 0;
  const { e } = engineWith(dir, { closeBrowser: async () => { if (++n === 2) throw new Error('process died here'); } });
  await assert.rejects(() => e.engage({}), /died here/);
  const s = stateOf(dir);                                   // written BEFORE the failing step
  assert.equal(s.active, true); assert.equal(s.partial, true);
  assert.deepEqual(s.ai.models, ['m1', 'm2']);
  assert.ok(s.browsers.closed.length >= 1, 'the browser being closed when it crashed is journaled');
  // the app restarts: a NEW engine on the same folder sees Game Mode as on and can restore
  const second = engineWith(dir);
  assert.equal(second.e.status().active, true);
  const r = await second.e.restore({});
  assert.deepEqual(second.calls.loaded.sort(), ['m1', 'm2']);
  assert.ok(second.calls.launched.length >= 1);
  assert.equal(r.active, false);
  assert.ok(!fs.existsSync(path.join(dir, 'gamemode-engine.json')), 'state cleared only after everything was restored');
});

test('journal: Restore clears only what really restored; the rest stays for a retry', async () => {
  const dir = tmp();
  const first = engineWith(dir); await first.e.engage({});
  assert.equal(stateOf(dir).partial, undefined, 'a finished engage is not partial');
  let ok = false;
  const second = engineWith(dir, { ollama: { ps: async () => [], unload: async () => true, load: async (m) => (m === 'm2' ? ok : true) }, browserPath: (id) => (id === 'edge' ? null : 'C:/b/' + id + '.exe') });
  const r = await second.e.restore({});
  assert.equal(r.active, true); assert.deepEqual(r.incomplete.models, ['m2']); assert.deepEqual(r.incomplete.browsers, ['edge']);
  const left = stateOf(dir);
  assert.deepEqual(left.ai.models, ['m2']); assert.deepEqual(left.browsers.closed, ['edge']);
  assert.equal(second.e.status().active, true, 'Game Mode stays on until everything is back');
  ok = true;
  const third = engineWith(dir, { ollama: { ps: async () => [], unload: async () => true, load: async () => true }, browserPath: (id) => 'C:/b/' + id + '.exe' });
  const r2 = await third.e.restore({});
  assert.equal(r2.active, false); assert.ok(!fs.existsSync(path.join(dir, 'gamemode-engine.json')));
});

test('game detect: no C# compiled per request; foreground comes from the event-driven helper', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'api', 'gamedetect.js'), 'utf8');
  assert.ok(!/Add-Type/.test(src), 'no Add-Type (C# compile) in the request path');
  assert.match(src, /fgwatch/);
  const cs = fs.readFileSync(fgwatch.SRC, 'utf8');
  for (const must of ['SetWinEventHook', 'SHQueryUserNotificationState', 'GetMessage']) assert.ok(cs.includes(must), must);
  assert.ok(!/Timer|Sleep\(|while \(true\)/.test(cs), 'no polling loop in the helper');
});

test('fgwatch: parseLine, compile-once caching, idle stop', async () => {
  assert.deepEqual(fgwatch.parseLine('{"name":"g.exe","fullscreen":true,"quns":3}'), { name: 'g.exe', fullscreen: true, quns: 3 });
  assert.equal(fgwatch.parseLine('garbage'), null);
  const dir = tmp(); let compiles = 0;
  const exec = (file, args, o, cb) => { compiles++; fs.writeFileSync(args.find((a) => a.startsWith('/out:')).slice(5), 'x'); cb(null); };
  const a = await fgwatch.ensureHelper(dir, { exec });
  const b = await fgwatch.ensureHelper(dir, { exec });
  assert.equal(a, b); assert.equal(compiles, 1, 'compiled once, then reused');
  assert.equal(await fgwatch.ensureHelper(tmp(), { exec: (f, a2, o, cb) => cb(new Error('no compiler')) }), null);
});

test('fgwatch: the REAL helper compiles and reports the foreground window once at start', { skip: process.platform !== 'win32' }, async () => {
  const dir = tmp();
  const exe = await fgwatch.ensureHelper(dir);
  assert.ok(exe && fs.existsSync(exe), 'csc compiled FgWatch.cs');
  const c = spawn(exe, [], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  c.stdout.on('data', (d) => { out += d; });
  await new Promise((r) => setTimeout(r, 1500));
  c.kill();
  const line = out.split('\n').find((l) => l.trim());
  assert.ok(line, 'one line at start');
  const j = JSON.parse(line);
  assert.ok('name' in j && typeof j.fullscreen === 'boolean' && 'quns' in j);
});

// ---- licences (audit) ----
test('licences: production dependencies pass; GPL/AGPL/NC/UNLICENSED/none would fail the release', () => {
  const g = require('../../scripts/gen-notices');
  assert.deepEqual(g.check(), [], 'a production dependency has a refused licence');
  const bad = g.check([{ name: 'a', version: '1', license: 'GPL-3.0' }, { name: 'b', version: '1', license: 'AGPL-3.0-only' }, { name: 'c', version: '1', license: 'UNLICENSED' }, { name: 'd', version: '1', license: '' }, { name: 'e', version: '1', license: 'CC-BY-NC-4.0' }, { name: 'ok', version: '1', license: 'MIT' }, { name: 'dual', version: '1', license: '(MIT OR GPL-3.0)' }, { name: 'lgpl', version: '1', license: 'LGPL-2.1' }]);
  assert.deepEqual(bad.map((x) => x.split('@')[0]), ['a', 'b', 'c', 'd', 'e']);
  assert.match(g.render([{ name: 'x', version: '1.0.0', license: 'MIT', text: 'MIT TEXT' }]), /x 1\.0\.0 {2}\[MIT\][\s\S]*MIT TEXT/);
});

test('licences: the package ships licenses/ and the generated notices; About > Licenses shows them; the Mole text says GPL-3.0', () => {
  const root = path.join(__dirname, '..', '..');
  const yml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
  assert.match(yml, /from: installer\/payload\/licenses\s+to: licenses/);
  assert.match(yml, /THIRD-PARTY-NOTICES-APP\.txt/);
  const rel = fs.readFileSync(path.join(root, 'scripts', 'release.ps1'), 'utf8');
  assert.ok(rel.indexOf('gen-notices.js') > 0 && rel.indexOf('gen-notices.js') < rel.indexOf('##### build'), 'release.ps1 runs the licence check before the build');
  const lic = require('../licenses');
  const text = lic.collect({ resources: null, appRoot: root });
  assert.match(text, /LICENSE-MPL-2\.0\.txt/); assert.match(text, /Apache/);
  assert.ok(lic.html('<b>&').includes('&lt;b&gt;&amp;'), 'text is escaped');
  assert.match(fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8'), /pcm:licenses/);   // About is an in-app card; its Licenses button opens the Licenses window
  assert.match(fs.readFileSync(path.join(root, 'electron', 'chrome', 'about.js'), 'utf8'), /'Licenses'/);
  const inst = fs.readFileSync(path.join(root, 'installer', 'Install-PCManager.ps1'), 'utf8');
  assert.ok(/Mole is a free, open-source clean-up tool \(GPL-3\.0/.test(inst) && !/Mole[^\n]*MIT licence/.test(inst));
});

// ---- sensors collector lifecycle (review M9) ----
test('sensors: stop on quit is synchronous; a failed /run is not "running"; orphan from a crash is ended at launch; "no task" is re-checked', () => {
  const sensors = require('../platform/win/sensors');
  const calls = []; let taskExists = false; let clock = 1000;
  Object.assign(sensors._deps, {
    now: () => clock,
    execFile: (f, a, o, cb) => { calls.push(['async', ...a]); cb && cb(null); },
    execFileSync: (f, a) => { calls.push(['sync', ...a]); if (a[0] === '/query' && !taskExists) throw new Error('no task'); },
  });
  assert.equal(sensors.hasTask(), false);
  taskExists = true; clock += 1000;
  assert.equal(sensors.hasTask(), false, 'cached for a minute');
  clock += 61000;
  assert.equal(sensors.hasTask(), true, 'a task registered while the app was open is found');
  assert.equal(sensors.reapOrphan(), true);
  assert.deepEqual(calls.filter((c) => c[1] === '/end').pop(), ['sync', '/end', '/tn', 'PCManager-Sensors']);
  sensors.startCollector();
  calls.length = 0;
  sensors.stopCollector({ sync: true });
  assert.deepEqual(calls, [['sync', '/end', '/tn', 'PCManager-Sensors']], 'quit uses the synchronous /end so it finishes before the app exits');
  sensors._deps.execFile = (f, a, o, cb) => cb(new Error('/run failed'));
  sensors.startCollector();
  assert.equal(sensors.collectorRunning(), false, 'a failed /run is not reported as running');
});

// ---- installer: no nightly memory task ----
test('installer: the nightly PCManager-Memory task is no longer registered, an old one is removed', () => {
  const inst = fs.readFileSync(path.join(__dirname, '..', '..', 'installer', 'Install-PCManager.ps1'), 'utf8');
  assert.ok(!/Register-MemoryTask/.test(inst), 'no memory-task registration');
  assert.match(inst, /Unregister-ScheduledTask -TaskName \$mt/);
});

// ---- Windows Update pause state (review M5) ----
test('Game Mode extras: the first saved pause values are kept and an expired pause is not "already paused"', () => {
  const gmDir = path.join(__dirname, '..', '..', 'installer', 'payload', 'GameMode');
  const t = fs.readFileSync(path.join(gmDir, 'GameModeExtras.ps1'), 'utf8');
  const u = fs.readFileSync(path.join(gmDir, 'GameModeUpdates.ps1'), 'utf8');
  assert.match(u, /if \(-not \(Test-Path -LiteralPath \$file\)\) \{ {3}# the first saved values/, 'the first saved pause values (admin-owned file) are never overwritten');
  assert.match(t, /-gt \(Get-Date\)\.ToUniversalTime\(\)/, 'an expired pause is not a pause');
});

// ---- null sensors: shown as an em dash / "Unknown", never 0 or NaN ----
test('null sensors: a sample with null power and missing readings stays null (no 0, no NaN) end to end', () => {
  const stats = require('../api/stats');
  const sample = { cpu: { name: 'CPU', load: 12, packageTemp: null, power: null }, ram: { usedGB: 8, totalGB: 16, power: null }, gpu: { name: 'GPU', temp: null, load: null, power: null, vramUsedMB: null, vramTotalMB: null }, available: true };
  const r = stats.build(sample, null);
  assert.deepEqual(r.power, { cpuW: null, gpuW: null, dramW: null });
  assert.equal(r.cpu.tempC, null); assert.equal(r.gpu.tempC, null); assert.equal(r.gpu.loadPct, null);
  const walk = (o) => { for (const v of Object.values(o || {})) { if (v && typeof v === 'object') walk(v); else assert.ok(!(typeof v === 'number' && Number.isNaN(v)), 'NaN in the stats'); } };
  walk(r); assert.equal(JSON.stringify(r).includes('null'), true);
  assert.equal(stats.watts(0), null); assert.equal(stats.watts(-1), null); assert.equal(stats.watts('x'), null); assert.equal(stats.watts(undefined), null); assert.equal(stats.watts(42.46), 42.5);
  const none = stats.build({ cpu: {}, ram: {}, available: true }, { cpu: {}, ram: {} });
  assert.equal(none.ram.usedGB, null); assert.equal(none.ram.pct, null); assert.deepEqual(none.power, { cpuW: null, gpuW: null, dramW: null });
});

test('null sensors: the compact home shows an em dash or "Unknown" for missing values, never "--", 0 or "n/a"', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'home', 'compact.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'home', 'compact.html'), 'utf8');
  assert.ok(!js.includes("'--'") && !js.includes("'n/a'"));
  assert.ok((js.includes(String.fromCharCode(92) + 'u2014') || js.includes('—')) && js.includes("'Waiting for the sensors'"));
  assert.ok(!/id="(cpu|gpu|ram|fan)-n">--</.test(html));
});
