// Built by Hari - MIT License
'use strict';
// Detailed-sensors card + flow, network throughput without admin. Fakes only: nothing here elevates, installs a task or touches ProgramData.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const setup = require('../api/sensor-setup');
const netrate = require('../api/netrate');
const ts = require('../api/trusted-store');
const stats = require('../api/stats');

const ADMIN = path.join(__dirname, '..', 'admin');
const read = (f) => fs.readFileSync(path.join(ADMIN, f), 'utf8').replace(/\r\n/g, '\n');
const block = (t) => /# ---- shared trust check[\s\S]*?# ---- end shared trust check ----/.exec(t)[0];

// ---------- card visibility ----------
test('cardMode: offer only when sensors are unavailable (or no CPU temperature) and the task is not installed', () => {
  const m = setup.cardMode;
  assert.equal(m({ sensorsAvailable: false, cpuTempC: null }), 'offer');
  assert.equal(m({ sensorsAvailable: true, cpuTempC: null }), 'offer', 'collector answers but no CPU temperature');
  assert.equal(m({ sensorsAvailable: true, cpuTempC: 54 }), null, 'everything works: no card');
  assert.equal(m({ sensorsAvailable: false, cpuTempC: null, taskInstalled: true }), 'installed', 'task is there: offer Undo, not the install');
  assert.equal(m({ sensorsAvailable: true, cpuTempC: 54, taskInstalled: true }), null, 'sensors work (even with the task installed): card hidden');
  assert.equal(m({ sensorsAvailable: true, cpuTempC: 54, state: 'idle' }), null, 'sensors available -> card hidden');
  assert.equal(m({ state: 'running' }), 'progress');
  assert.equal(m({ state: 'verifying', sensorsAvailable: true, cpuTempC: 50 }), 'progress');
  for (const s of ['done', 'partial', 'failed', 'declined', 'needsPwsh', 'removed']) assert.equal(m({ state: s, sensorsAvailable: true, cpuTempC: 50 }), 'result', s);
  assert.equal(m({ supported: false }), null, 'never on other platforms');
  assert.equal(m(), 'offer');
});

test('mapExit: 0 ok, 1 declined, 7 needs PowerShell 7, anything else failed', () => {
  assert.deepEqual([0, 1, 7, 6, 4, null].map(setup.mapExit), ['ok', 'declined', 'needsPwsh', 'failed', 'failed', 'failed']);
});

// ---------- the flow ----------
function fakes(o = {}) {
  const calls = [];
  const sensorsQueue = o.sensors || [{ available: false, cpu: { packageTemp: 0 } }];
  let i = 0, hasTask = !!o.hasTask;
  const store = {
    status: () => ({ state: o.anchor || 'ok' }),
    wanted: () => (o.noCollector ? [{ rel: 'gm-run.ps1' }] : [{ rel: 'gm-run.ps1' }, { rel: 'telemetry/collector.ps1' }]),
    elevate: async (rel, args) => { calls.push(['elevate', rel, args]); if (o.exit === 0 || o.exit == null) hasTask = args[1] === 'Install'; return { ok: (o.exit || 0) === 0, exit: o.exit || 0 }; },
    setup: async (after) => { calls.push(['setup', after]); const ok = (o.exit || 0) === 0; if (ok) hasTask = after === 'SensorsInstall'; return { ok, exit: o.exit || 0, declined: o.exit === 1 }; },
  };
  const platform = {
    readSensors: async () => sensorsQueue[Math.min(i++, sensorsQueue.length - 1)],
    hasCollectorTask: () => hasTask,
    resetCollectorTask: () => calls.push(['reset']),
    startCollector: () => calls.push(['start']),
    stopCollector: () => calls.push(['stop']),
  };
  const flow = setup.create({ store, platform, sleep: async () => {}, verifyTries: 3, limiter: o.limiter, supported: o.supported, sid: () => "" });
  return { flow, calls };
}
const live = (t) => ({ available: true, cpu: { packageTemp: t } });
const NONE = { available: false, cpu: { packageTemp: 0 } };

test('repair: a task from an older build (pins stale, e.g. the conhost --headless one that never ran on Windows 10) gets the install offer again, which re-runs the setup', async () => {
  const m = setup.cardMode;
  assert.equal(m({ sensorsAvailable: false, taskInstalled: true, installStale: true }), 'offer');
  assert.equal(m({ sensorsAvailable: true, cpuTempC: 50, taskInstalled: true, installStale: true }), null, 'an old task that works: no card');
  const { flow, calls } = fakes({ sensors: [NONE, NONE, live(55)], anchor: 'stale', hasTask: true });
  assert.equal((await flow.status()).mode, 'offer');
  await flow.act('install'); await flow.whenIdle();
  assert.deepEqual(calls.filter((c) => c[0] === 'setup'), [['setup', 'SensorsInstall']], 'the trusted setup runs again (re-pins, then sensors-run Install replaces the task)');
  assert.equal((await flow.status()).state, 'done');
  const cur = fakes({ sensors: [NONE], anchor: 'ok', hasTask: true });
  assert.equal((await cur.flow.status()).mode, 'installed', 'same build: Undo, not a second install');
});

test('install, anchor current: one elevation of sensors-run.ps1, then verifies cpu temp -> done', async () => {
  const { flow, calls } = fakes({ sensors: [NONE, NONE, live(0), live(61)], anchor: 'ok' });
  assert.equal((await flow.status()).mode, 'offer');
  const r = await flow.act('install');
  assert.equal(r.started, true); assert.equal(r.state, 'running'); assert.equal(r.mode, 'progress'); assert.equal(r.busy, true);
  await flow.whenIdle();
  assert.deepEqual(calls.filter((c) => c[0] === 'elevate'), [['elevate', 'sensors-run.ps1', ['-Action', 'Install']]]);
  assert.ok(!calls.some((c) => c[0] === 'setup'), 'no second prompt');
  assert.ok(calls.some((c) => c[0] === 'start'), 'collector started for the check');
  const s = await flow.status();
  assert.equal(s.state, 'done'); assert.equal(s.mode, 'result'); assert.equal(s.cpuTempC, 61); assert.match(s.message, /CPU temperature is now showing/);
  assert.equal((await flow.act('dismiss')).state, 'idle');
  assert.equal((await flow.status()).mode, null, 'after dismiss, sensors work: the card is gone');
});

test('install, anchor stale: the one-time setup carries the install as its second step (still ONE prompt)', async () => {
  const { flow, calls } = fakes({ sensors: [live(48)], anchor: 'stale' });
  await flow.act('install'); await flow.whenIdle();
  assert.deepEqual(calls.filter((c) => c[0] === 'setup' || c[0] === 'elevate'), [['setup', 'SensorsInstall']]);
  assert.equal(flow._state().state, 'done');
});

test('install: collector answers but no CPU temperature -> partial; never answers -> failed (undo still offered)', async () => {
  let f = fakes({ sensors: [live(0)] });
  await f.flow.act('install'); await f.flow.whenIdle();
  assert.equal(f.flow._state().state, 'partial');
  f = fakes({ sensors: [NONE] });
  await f.flow.act('install'); await f.flow.whenIdle();
  const s = await f.flow.status();
  assert.equal(s.state, 'failed'); assert.equal(s.taskInstalled, true);
});

test('declined prompt, missing PowerShell 7, failed step: no verification, clear result, nothing claimed', async () => {
  for (const [exit, state] of [[1, 'declined'], [7, 'needsPwsh'], [6, 'failed'], [4, 'failed']]) {
    const { flow, calls } = fakes({ exit });
    await flow.act('install'); await flow.whenIdle();
    assert.equal(flow._state().state, state, 'exit ' + exit);
    assert.ok(!calls.some((c) => c[0] === 'start'), 'no collector start after a failed install');
    assert.equal((await flow.status()).mode, 'result');
  }
});

test('a build without the collector files fails up front, with no prompt', async () => {
  const { flow, calls } = fakes({ noCollector: true });
  await flow.act('install'); await flow.whenIdle();
  assert.equal(flow._state().state, 'failed'); assert.match(flow._state().message, /does not include/);
  assert.ok(!calls.some((c) => c[0] === 'elevate' || c[0] === 'setup'));
});

test('remove: stops the collector, elevates Remove, ends as removed with no task', async () => {
  const { flow, calls } = fakes({ hasTask: true });
  assert.equal((await flow.status()).mode, 'installed', 'task there, sensors not answering');
  await flow.act('remove'); await flow.whenIdle();
  assert.deepEqual(calls.filter((c) => c[0] === 'elevate'), [['elevate', 'sensors-run.ps1', ['-Action', 'Remove']]]);
  assert.ok(calls.some((c) => c[0] === 'stop'));
  assert.equal(flow._state().state, 'removed');
  await flow.act('dismiss');
  assert.equal((await flow.status()).mode, 'offer');
});

test('remove with a stale anchor uses the setup step; a task that is still there is reported, not hidden', async () => {
  let f = fakes({ hasTask: true, anchor: 'missing' });
  await f.flow.act('remove'); await f.flow.whenIdle();
  assert.deepEqual(f.calls.filter((c) => c[0] === 'setup'), [['setup', 'SensorsRemove']]);
  f = fakes({ hasTask: true });
  f.calls.length = 0;
  const ff = setup.create({ store: { status: () => ({ state: 'ok' }), wanted: () => [], elevate: async () => ({ ok: true, exit: 0 }), setup: async () => ({ ok: true }) }, platform: { readSensors: async () => NONE, hasCollectorTask: () => true, resetCollectorTask() {}, startCollector() {}, stopCollector() {} }, sleep: async () => {} });
  await ff.act('remove'); await ff.whenIdle();
  assert.equal(ff._state().state, 'failed'); assert.match(ff._state().message, /still there/);
});

test('a second click while running is refused with no second prompt; the prompt limit refuses without elevating; bad actions are 400', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const calls = [];
  const flow = setup.create({
    store: { status: () => ({ state: 'ok' }), wanted: () => [{ rel: 'telemetry/collector.ps1' }], elevate: async () => { calls.push('elevate'); await gate; return { ok: true, exit: 0 }; }, setup: async () => ({ ok: true }) },
    platform: { readSensors: async () => live(50), hasCollectorTask: () => true, resetCollectorTask() {}, startCollector() {}, stopCollector() {} }, sleep: async () => {},
  });
  await flow.act('install');
  const again = await flow.act('install');
  assert.equal(again.ok, false); assert.equal(again.busy, true);
  assert.equal((await flow.act('dismiss')).state, 'running', 'cannot dismiss a running flow');
  release(); await flow.whenIdle();
  assert.deepEqual(calls, ['elevate']);
  assert.equal((await flow.act('nope')).code, 400);
  const lim = fakes({ limiter: () => ({ ok: false, rateLimited: true, retryAfterSec: 12 }) });
  const r = await lim.flow.act('install');
  assert.equal(r.ok, false); assert.equal(r.rateLimited, true); assert.match(r.message, /12 seconds/);
  assert.equal(lim.calls.length, 0);
  assert.equal((await fakes({ supported: false }).flow.act('install')).code, 400);
});

// ---------- network without admin ----------
test('parseNetstat: the Bytes row of `netstat -e`, whatever the language', () => {
  const en = 'Interface Statistics\r\n\r\n                           Received            Sent\r\n\r\nBytes                  123456789      987654321\r\nUnicast packets           1234           4321\r\n';
  const de = 'Schnittstellenstatistik\r\n\r\n                           Empfangen        Gesendet\r\n\r\nBytes                      5000           7000\r\nUnicastpakete                 1              2\r\n';
  assert.deepEqual(netrate.parseNetstat(en), { rx: 123456789, tx: 987654321 });
  assert.deepEqual(netrate.parseNetstat(de), { rx: 5000, tx: 7000 });
  assert.equal(netrate.parseNetstat(''), null); assert.equal(netrate.parseNetstat(null), null); assert.equal(netrate.parseNetstat('Bytes abc def'), null);
});

function meter(readings) {
  let t = 1000, i = 0;
  const m = netrate.createMeter({ read: async () => { const r = readings[Math.min(i++, readings.length - 1)]; return r; }, now: () => t, sleep: async (ms) => { t += ms; } });
  return { m, adv: (ms) => { t += ms; } };
}

test('netrate: bytes per second from counter deltas; the first call settles so there is a rate at once', async () => {
  const { m, adv } = meter([{ rx: 0, tx: 0 }, { rx: 6000, tx: 3000 }, { rx: 16000, tx: 5000 }]);
  const r1 = await m.current();   // two reads 600 ms apart
  assert.deepEqual(r1, { rxBps: 10000, txBps: 5000 });
  assert.deepEqual(await m.current(), r1, 'inside the minimum gap: no new read, same answer');
  adv(2000);                      // 2 s since the last read
  assert.deepEqual(await m.current(), { rxBps: 5000, txBps: 1000 });
});

test('netrate: counter reset, failed read and a long gap give null, never negative or invented numbers', async () => {
  let { m, adv } = meter([{ rx: 9000, tx: 9000 }, { rx: 10, tx: 10 }]);   // went backwards
  assert.deepEqual(await m.current(), { rxBps: null, txBps: null });
  ({ m, adv } = meter([null]));
  assert.deepEqual(await m.current(), { rxBps: null, txBps: null });
  ({ m, adv } = meter([{ rx: 0, tx: 0 }, { rx: 100, tx: 100 }, { rx: 200, tx: 200 }]));
  await m.current(); adv(120000);
  assert.deepEqual(await m.current(), { rxBps: null, txBps: null }, 'a 2 minute gap says nothing about now');
  adv(2000);
  assert.ok((await m.current()).rxBps === null || (await m.current()).rxBps >= 0);
});

test('netrate: one read in flight for concurrent callers', async () => {
  let reads = 0;
  const m = netrate.createMeter({ read: async () => { reads++; return { rx: reads * 1000, tx: reads * 500 }; }, now: () => Date.now(), sleep: async () => {} });
  await Promise.all([m.current(), m.current(), m.current()]);
  assert.equal(reads, 2, 'first call = initial read + settle read, shared by all callers');
});

test('stats.build carries network.rxBps/txBps (null when unknown, never NaN or negative)', () => {
  const ok = stats.build({ available: true, cpu: { load: 5, packageTemp: 50 }, ram: { usedGB: 1, totalGB: 2 } }, null, { network: { rxBps: 1234.4, txBps: 99 } });
  assert.deepEqual(ok.network, { rxBps: 1234, txBps: 99 });
  assert.deepEqual(stats.build(null, null).network, { rxBps: null, txBps: null });
  assert.deepEqual(stats.build(null, null, { network: { rxBps: -5, txBps: NaN } }).network, { rxBps: null, txBps: null });
  assert.equal(stats.build(null, null, { gameMode: { active: true } }).gameMode.active, true, 'other extras still pass through');
});

// ---------- trusted store + scripts ----------
test('expectedFiles pins sensors-run.ps1 and the collector files only when the build ships them', () => {
  const src = { adminDir: '/a', fixesDir: '/f', catalogFile: '/f/catalog.json', gmFile: '/g/GameModeUpdates.ps1', gmHashes: { 'GameModeUpdates.ps1': 'X' }, fixHashes: {}, telemetryDir: '/t', read: () => 'H', list: () => [] };
  const has = (rel) => (list) => list.some((f) => f.rel === rel);
  assert.ok(!has('sensors-run.ps1')(ts.expectedFiles({ ...src, exists: () => false })));
  const all = ts.expectedFiles({ ...src, exists: () => true });
  for (const rel of ['sensors-run.ps1', 'telemetry/collector.ps1', 'telemetry/alerts.ps1', 'telemetry/blackbox.ps1', 'telemetry/lib/LibreHardwareMonitorLib.dll']) assert.ok(has(rel)(all), rel);
  const noTele = ts.expectedFiles({ ...src, exists: (p) => /sensors-run/.test(p) });
  assert.ok(has('sensors-run.ps1')(noTele) && !has('telemetry/collector.ps1')(noTele));
  const real = ts.defaultStore().wanted().map((f) => f.rel);
  assert.ok(real.includes('sensors-run.ps1') && real.includes('telemetry/collector.ps1'), 'the real app ships both');
  assert.ok(Buffer.from(JSON.stringify({ files: ts.defaultStore().wanted() }), 'utf8').toString('base64').length < 24000, 'the setup spec still fits its limit');
});

test('setup(after) adds -After to the ONE elevated command; an unknown value is refused', async () => {
  const calls = [];
  const store = ts.create({ root: 'C:\\x\\trusted', psPath: 'C:\\ps.exe', expectedList: () => [{ rel: 'gm-run.ps1', src: 'C:\\a', sha: 'A'.repeat(64) }], sources: { adminDir: 'C:\\admin' }, exec: async (file, args) => { calls.push(args); return { exit: 7 }; } });
  const r = await store.setup('SensorsInstall');
  assert.equal(r.ok, false); assert.equal(r.needsPwsh, true); assert.equal(r.exit, 7);
  assert.equal(calls.length, 1);
  assert.match(calls[0][2], / -After SensorsInstall'/);
  await assert.rejects(() => store.setup("x'; calc; '"), /bad after/);
  await store.setup(); assert.ok(!/-After/.test(calls[1][2]), 'plain setup is unchanged');
  assert.equal(store.setup.length, 0, 'default parameter: callable with no arguments');
});

test('sensors-run.ps1: same trust check as the other admin scripts, no logon trigger, fixed action enum, no user-profile input', () => {
  const g = read('gm-run.ps1'), s = read('sensors-run.ps1');
  assert.equal(block(s), block(g));
  assert.match(s, /ValidateSet\('Install', 'Remove'\)/);
  assert.ok(s.indexOf('Test-TrustedDir $root') < s.indexOf('Register-ScheduledTask'), 'the anchor is verified before anything is changed');
  assert.ok(!/New-ScheduledTaskTrigger|-AtLogOn|-AtStartup/i.test(s), 'no trigger: nothing starts at sign-in');
  assert.match(s, /hash mismatch/); assert.match(s, /RunLevel Highest/);
  assert.ok(!/\$env:(?!PSModulePath)/i.test(s.replace(/#.*$/gm, '')), 'system folders come from the shell API, not the inherited environment');
  const t = read('trust-setup.ps1');
  assert.match(t, /sensors-run\\\.ps1/); assert.match(t, /telemetry\/\(lib\/\)\?/); assert.match(t, /ValidateSet\('', 'SensorsInstall', 'SensorsRemove'\)/);
});

test('sensors-run.ps1 and trust-setup.ps1 parse (parser only, nothing runs)', { skip: process.platform !== 'win32' }, () => {
  const PS = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  for (const f of ['sensors-run.ps1', 'trust-setup.ps1']) {
    const cmd = `$e=$null;$t=$null;[void][Management.Automation.Language.Parser]::ParseFile('${path.join(ADMIN, f)}',[ref]$t,[ref]$e);if($e.Count){$e|%{$_.Message};exit 1}`;
    const r = spawnSync(PS, ['-NoProfile', '-Command', cmd], { encoding: 'utf8' });
    assert.equal(r.status, 0, f + ': ' + r.stdout + r.stderr);
  }
});

test('the home page serves the card script and has the card, hidden until the API says to show it', () => {
  const home = require('../home/home');
  const js = home.serve('/home/sensor-card.js', { token: 't', version: '1' });
  assert.equal(js.status, 200);
  const html = home.serve('/home', { token: 't', version: '1' }).body;
  assert.match(html, /id="sc"[^>]*hidden/); assert.match(html, /Turn on detailed sensors/); assert.match(html, /See temperatures and fan speeds\. Windows will ask once\./); assert.match(html, />Turn on</); assert.match(html, />Undo</);
  assert.match(html, /never at sign-in/); assert.match(html, /<script src="\/home\/sensor-card\.js">/);
});
