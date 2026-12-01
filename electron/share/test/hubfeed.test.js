// Built by Hari - MIT License
'use strict';
// Hub feed: snapshot shape, nulls not zeros, game on/off, top apps, sharing OFF by default, Tailscale-only with the allow-list. Loopback only, fake whois.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { buildHubSnapshot, buildGameFeed, createGameTracker } = require('../hubfeed');
const { topApps, create: createProcs } = require('../procs');
const gamedetect = require('../../api/gamedetect');
const server = require('../server');
const share = require('../index');

const LIVE = {
  cpu: { name: 'CPU', load: 18, packageTemp: 52, packagePower: 37 },
  gpu: { name: 'GPU', load: 40, temp: 61, hotspot: 70, memJunction: 64, vramUsedMB: 3000, vramTotalMB: 12000, power: 120, fans: [{ name: 'GPU Fan 1', rpm: 1500, pct: 45 }] },
  motherboard: { fans: [{ name: 'Fan #1', rpm: 900, pct: 40 }, { name: 'Fan #2', rpm: 0, pct: 0 }], systemTemp: 33, vrmTemp: null },
  ram: { usedGB: 12.34, totalGB: 31.6 },
  drives: [{ name: 'Model X', letters: ['C:'], totalGB: 930.44, usedGB: 212.1, freeGB: 718.3 }],
  network: { upBps: 2000000, downBps: 4194304 },
};
const META = { ts: 1700000000000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('snapshot has the hub contract shape and values', () => {
  const g = buildHubSnapshot({ sensors: LIVE, procs: [{ name: 'a', cpu: 5, ramMB: 100 }], host: 'gaming-pc', game: { game: 'Some Game', since: '2026-01-01T00:00:00.000Z', fps: null } }, META);
  assert.deepStrictEqual(Object.keys(g), ['ok', 'host', 'ts', 'cpu', 'gpu', 'ram', 'drives', 'fans', 'network', 'power', 'temps', 'topApps', 'game']);
  assert.strictEqual(g.ok, true); assert.strictEqual(g.host, 'gaming-pc'); assert.strictEqual(g.ts, META.ts);
  assert.deepStrictEqual(g.cpu, { load: 18, temp: 52 });
  assert.deepStrictEqual(g.gpu, { name: 'GPU', load: 40, temp: 61, vramUsed: 3000, vramTotal: 12000 });
  assert.deepStrictEqual(g.ram, { used: 12.3, total: 31.6 });
  assert.deepStrictEqual(g.drives, [{ name: 'C:', used: 212.1, total: 930.4 }]);
  assert.deepStrictEqual(g.fans, [{ name: 'GPU Fan 1', rpm: 1500, pct: 45 }, { name: 'Fan #1', rpm: 900, pct: 40 }]);   // 0 rpm = nothing connected
  assert.strictEqual(g.network.rxBps, 4194304); assert.strictEqual(g.network.txBps, 2000000); assert.strictEqual(g.network.down, 4); assert.strictEqual(g.network.up, 1.9);
  assert.deepStrictEqual(g.power, { watts: 157 });
  assert.strictEqual(g.temps.cpu, 52); assert.strictEqual(g.temps.vrm, null);
  assert.deepStrictEqual(g.topApps, [{ name: 'a', cpu: 5, ramMB: 100 }]);
  assert.strictEqual(g.game.game, 'Some Game'); assert.strictEqual(g.game.fps, null);
});

test('unknown values are null, never 0', () => {
  const g = buildHubSnapshot({ sensors: null, status: null, procs: null }, META);
  assert.strictEqual(g.host, null);
  assert.deepStrictEqual(g.cpu, { load: null, temp: null });
  assert.deepStrictEqual(g.gpu, { name: null, load: null, temp: null, vramUsed: null, vramTotal: null });
  assert.deepStrictEqual(g.ram, { used: null, total: null });
  assert.deepStrictEqual(g.network, { rxBps: null, txBps: null, down: null, up: null });
  assert.deepStrictEqual(g.power, { watts: null });
  assert.ok(Object.values(g.temps).every((v) => v === null));
  assert.deepStrictEqual(g.drives, []); assert.deepStrictEqual(g.fans, []); assert.deepStrictEqual(g.topApps, []); assert.strictEqual(g.game, null);
  const z = buildHubSnapshot({ sensors: { cpu: { packageTemp: 0, packagePower: 0 }, gpu: { temp: -1, power: 0 } } }, META);
  assert.strictEqual(z.cpu.temp, null); assert.strictEqual(z.power.watts, null); assert.strictEqual(z.gpu.temp, null);
  const b = buildHubSnapshot({ sensors: { available: false, cpu: { load: 7, packageTemp: null }, ram: { usedGB: 5, totalGB: 16 }, gpu: null, drives: [], network: null }, status: { drives: [{ letter: 'C:', freeGB: 100, totalGB: 500 }] } }, META);
  assert.strictEqual(b.cpu.load, 7); assert.strictEqual(b.cpu.temp, null); assert.strictEqual(b.network.rxBps, null);
  assert.deepStrictEqual(b.drives, [{ name: 'C:', used: 400, total: 500 }]);
});

test('top apps: 3 at most, cpu from two reads, null (not 0) before a baseline', () => {
  const MB = 1048576;
  const rows = (c) => [{ n: 'a', c, w: 100 * MB }, { n: 'b', c: 1, w: 300 * MB }, { n: 'c', c: 1, w: 50 * MB }, { n: 'd', c: 1, w: 10 * MB }, { n: 'Idle', c: 9, w: 0 }];
  const first = topApps(rows(1), null, 0, 4);
  assert.strictEqual(first.top.length, 3); assert.ok(first.top.every((x) => x.cpu === null)); assert.strictEqual(first.top[0].name, 'b');
  const second = topApps(rows(11), { t: 0, cpu: first.cpuMap }, 10000, 4);
  assert.strictEqual(second.top[0].name, 'a'); assert.strictEqual(second.top[0].cpu, 25);
  assert.ok(!second.top.some((x) => x.name === 'Idle'));
});

test('top apps reader is cached and keeps the last good answer when a read fails', async () => {
  let n = 0, t = 0, fail = false;
  const get = createProcs({ read: async () => { n++; return fail ? null : [{ n: 'a', c: 1, w: 1048576 }]; }, now: () => t, cores: 1 });
  const a = await get(); await get(); assert.strictEqual(n, 1); assert.strictEqual(a[0].name, 'a');
  t = 20000; fail = true; assert.deepStrictEqual(await get(), a);
});

test('game on/off transitions: since is when first seen, fps stays null without a safe source', async () => {
  let d = { detected: false }, t = Date.parse('2026-01-01T10:00:00Z');
  const cur = createGameTracker({ detectNamed: async () => d, now: () => t });
  assert.strictEqual(await cur(), null);
  d = { detected: true, name: 'Some Game' };
  const on = await cur(); assert.deepStrictEqual(on, { game: 'Some Game', since: '2026-01-01T10:00:00.000Z', fps: null });
  t += 60000; assert.strictEqual((await cur()).since, on.since);
  d = { detected: false }; assert.strictEqual(await cur(), null);
  t += 1000; d = { detected: true, name: 'Other' }; assert.strictEqual((await cur()).since, '2026-01-01T10:01:01.000Z');
  const withFps = createGameTracker({ detectNamed: async () => ({ detected: true, name: 'G' }), fps: () => 144.4, now: () => t });
  assert.strictEqual((await withFps()).fps, 144.4);
  assert.deepStrictEqual(buildGameFeed(null, META), { ok: true, ts: META.ts, game: null });
  assert.strictEqual(buildGameFeed(on, META).game.game, 'Some Game');
});

test('game name: games.json title when known, else the foreground exe; none when no game', () => {
  const list = { games: [{ name: 'Known Title', launcher: 'steam', exe: 'k64.exe' }, { name: 'Dir Game', installDir: 'D:\\Games\\Dir' }] };
  assert.strictEqual(gamedetect.nameFor({ procs: [{ name: 'k64.exe' }], list }), 'Known Title');
  assert.strictEqual(gamedetect.nameFor({ procs: [{ name: 'x.exe', path: 'D:\\Games\\Dir\\bin\\x.exe' }], list }), 'Dir Game');
  assert.strictEqual(gamedetect.nameFor({ fg: { name: 'Unlisted.exe', fullscreen: true }, list }), 'Unlisted');
  assert.strictEqual(gamedetect.nameFor({ fg: { name: 'chrome.exe', fullscreen: true }, list }), null);
  assert.deepStrictEqual(gamedetect.decide({ procs: [{ name: 'k64.exe' }], list }), { detected: true, reason: 'known-game', launcher: 'steam' });
});

// ---- server ---------------------------------------------------------------------------------------------------
const get = (port, p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, headers: { connection: 'close' } }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); }).on('error', reject);
});
const fakeTs = (who) => ({ ip4: async () => '127.0.0.1', whois: async () => who() });

test('sharing is OFF by default: nothing listens, and a missing setting is off', async () => {
  const a = share.create({ settings: { load: () => ({ ui: {} }) }, getSensors: async () => LIVE, tailscale: fakeTs(() => null), allowLoopbackForTests: true });
  await a.sync(); assert.strictEqual(a.server.running(), false);
  const b = share.create({ settings: { load: () => ({}) }, getSensors: async () => LIVE, tailscale: fakeTs(() => null), allowLoopbackForTests: true });
  await b.sync(); assert.strictEqual(b.server.running(), false);
});

test('when on: /stats is the hub snapshot, /stats/game follows the game, other paths 404', async () => {
  let det = { detected: false };
  const ui = { 'ui.shareStats': true, 'ui.shareStatsPort': 0 };
  const same = { user: 'u1', name: 'pc', tagged: false };
  const svc = share.create({ settings: { load: () => ({ ui }) }, getSensors: async () => LIVE, getStatus: async () => null, getGame: async () => det, getProcs: async () => [{ name: 'a', cpu: null, ramMB: 5 }], host: () => 'gaming-pc', tailscale: fakeTs(() => same), allowLoopbackForTests: true });
  await svc.sync();
  try {
    assert.ok(svc.server.running());
    const { port } = svc.server.address();
    const s1 = JSON.parse((await get(port, '/stats')).body);
    assert.strictEqual(s1.ok, true); assert.strictEqual(s1.host, 'gaming-pc'); assert.strictEqual(s1.game, null); assert.strictEqual(s1.cpu.load, 18);
    assert.strictEqual(JSON.parse((await get(port, '/stats/game')).body).game, null);
    det = { detected: true, name: 'Some Game' };
    await sleep(1100);
    const g = JSON.parse((await get(port, '/stats/game')).body);
    assert.strictEqual(g.game.game, 'Some Game'); assert.strictEqual(g.game.fps, null); assert.ok(g.game.since);
    assert.strictEqual(JSON.parse((await get(port, '/stats')).body).game.game, 'Some Game');
    await sleep(1100);
    assert.strictEqual((await get(port, '/stats/game/')).status, 404);
    assert.strictEqual((await get(port, '/stats/other')).status, 404);
  } finally { await svc.stop(); }
});

test('still Tailscale-only with the allow-list: a stranger gets 403 on both routes; bind refuses non-tailnet addresses', async () => {
  let calls = 0, n = 0;
  const stranger = { user: 'u9', id: 'nX', fqdn: 'x.other.ts.net', login: 'x@example.com', tagged: false, shared: true };
  const s = server.create({
    tailscale: fakeTs(() => { n++; return n % 2 === 1 ? stranger : { user: 'u1', tagged: false }; }), allowLoopbackForTests: true,
    getSettings: () => ({ port: 0, allow: [] }), getSnapshot: async () => { calls++; return {}; }, getGame: async () => { calls++; return {}; },
  });
  const r = await s.start();
  try {
    assert.strictEqual((await get(r.port, '/stats')).status, 403);
    await sleep(600);
    assert.strictEqual((await get(r.port, '/stats/game')).status, 403);
    assert.strictEqual(calls, 0);
  } finally { await s.stop(); }
  for (const ip of ['0.0.0.0', '192.168.1.5', '127.0.0.1']) {
    const b = server.create({ tailscale: { ip4: async () => ip, whois: async () => null }, getSettings: () => ({}), getSnapshot: async () => ({}), getGame: async () => ({}) });
    assert.strictEqual((await b.start()).ok, false, ip);
  }
});
