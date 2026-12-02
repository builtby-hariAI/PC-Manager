// Built by Hari - MIT License
'use strict';
// Tests for the Beta features: Game Mode engine, game detect, local API, compact home, remaining endpoints, notifications, help, Set up by Hari.
// Nothing here touches the real PC: processes, Ollama, HariAI and Windows settings are fakes; the PowerShell extras only run with -DryRun;
// no browser or app is ever closed.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-feat-'));
process.env.PCM_TELEMETRY_DIR = path.join(__dirname, 'fixtures', 'telemetry');
process.env.PCM_DEV_DIR = path.join(tmp, 'dev');
process.env.HARI_APPS_DIR = path.join(tmp, 'HariApps');   // discovery files go here, never in the real LOCALAPPDATA
const platform = require('../platform');
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
platform.init({ userData, appRoot: path.join(__dirname, '..', '..'), resources: null });
const settings = require('../settings');
settings.init(userData);

const gamemode = require('../api/gamemode');
const gamedetect = require('../api/gamedetect');
const stats = require('../api/stats');
const localapi = require('../api/localapi');
const ready = require('../api/ready');
const icons = require('../api/icons');
const clips = require('../api/clips');
const netstats = require('../api/netstats');
const bench = require('../api/bench');
const crashlog = require('../api/crashlog');
const help = require('../api/help');
const setupbyhari = require('../api/setupbyhari');
const router = require('../api/router');
const notify = require('../notify');
const home = require('../home/home');

const call = (method, p, body) => router.route({ method, url: 'pcm://app' + p, token: 't', headerToken: 't', bodyText: body === undefined ? '' : JSON.stringify(body) });

// ---------- Game Mode engine (all fakes) ----------
function fakeWorld(over = {}) {
  const w = {
    procs: [{ name: 'brave.exe', pid: 1 }, { name: 'brave.exe', pid: 2 }, { name: 'chrome.exe', pid: 3 }, { name: 'steam.exe', pid: 4 }, { name: 'discord.exe', pid: 5 }, { name: 'spotify.exe', pid: 6 }],
    closed: [], launched: [], unloaded: [], loaded: [], voice: [], extras: [], saved: {}, confirms: 0, stubborn: new Set(),
    ...over,
  };
  const dir = fs.mkdtempSync(path.join(tmp, 'gm-'));
  const ui = { ...(over.ui || {}) };
  const engine = gamemode.create({
    stateDir: dir, sleep: async () => {},
    settings: { get: () => ui, set: (p) => Object.assign(ui, p) },
    listProcesses: async () => w.procs.slice(),
    closeBrowser: async (exe) => { w.closed.push(exe); if (!w.stubborn.has(exe)) w.procs = w.procs.filter((p) => p.name !== exe); },
    browserPath: (id) => `C:\\fake\\${id}.exe`, launch: (f) => w.launched.push(f),
    ollama: { ps: async () => (w.ollamaDown ? null : ['qwen3:4b', 'llama3:8b']), unload: async (m) => { w.unloaded.push(m); return true; }, load: async (m) => { w.loaded.push(m); return true; } },
    hariai: { voice: async (on) => { w.voice.push(on); return 'ok'; } },
    extras: async (action, o) => { w.extras.push([action, o.dryRun]); return { ok: true, steps: { power: { status: 'done' }, notifications: { status: 'done' }, windowsUpdate: { status: 'needs-admin' } } }; },
    confirmBrowsers: over.noAsk ? null : async ({ browsers }) => { w.confirms++; w.asked = browsers.map((b) => b.id); return over.answer || { close: true, remember: true }; },
  });
  return { w, ui, engine };
}

test('game mode: unloads AI, asks once with the list, closes only browsers, remembers the choice', async () => {
  const { w, ui, engine } = fakeWorld();
  const r = await engine.engage();
  assert.deepStrictEqual(w.unloaded, ['qwen3:4b', 'llama3:8b']);
  assert.deepStrictEqual(w.voice, [false]);
  assert.deepStrictEqual(w.asked, ['brave', 'chrome']);                       // the list shown to the user
  assert.deepStrictEqual(w.closed.sort(), ['brave.exe', 'chrome.exe']);       // nothing else is ever closed
  assert.ok(!w.closed.some((n) => /steam|discord|spotify/.test(n)));          // launchers and chat apps stay
  assert.strictEqual(ui['ui.gm.browsers'], 'close');                          // remembered
  assert.strictEqual(r.active, true);
  assert.ok(engine.isActive());
  // second time: remembered, no question
  await engine.restore();
  w.procs.push({ name: 'brave.exe', pid: 9 });
  await engine.engage();
  assert.strictEqual(w.confirms, 1);
});

test('game mode: full restore (power/notifications/updates step, AI models, voice, browsers back)', async () => {
  const { w, engine } = fakeWorld();
  await engine.engage();
  const r = await engine.restore();
  assert.deepStrictEqual(w.extras.map((e) => e[0]), ['Engage', 'Restore']);
  assert.deepStrictEqual(w.loaded, ['qwen3:4b', 'llama3:8b']);
  assert.deepStrictEqual(w.voice, [false, true]);
  assert.deepStrictEqual(w.launched.sort(), ['C:\\fake\\brave.exe', 'C:\\fake\\chrome.exe']);
  assert.strictEqual(r.active, false);
  assert.strictEqual(engine.isActive(), false);
  assert.strictEqual((await engine.restore()).message, 'Game Mode was not on.');
});

test('game mode: "leave them open" keeps browsers; no one to ask (remote) keeps them and reports needsChoice', async () => {
  const a = fakeWorld({ answer: { close: false, remember: false } });
  const ra = await a.engine.engage();
  assert.deepStrictEqual(a.w.closed, []); assert.deepStrictEqual(ra.browsers.kept.sort(), ['brave', 'chrome']);
  const b = fakeWorld({ noAsk: true });
  const rb = await b.engine.engage();
  assert.deepStrictEqual(b.w.closed, []);
  assert.deepStrictEqual(rb.browsers.needsChoice.map((x) => x.id), ['brave', 'chrome']);
  assert.ok(rb.ok && rb.windows.ok);   // the rest of Game Mode still ran
});

test('game mode: a browser that does not close is left alone (never forced); dry run changes nothing', async () => {
  const s = fakeWorld({ ui: { 'ui.gm.browsers': 'close' }, stubborn: new Set(['chrome.exe']) });
  const r = await s.engine.engage();
  // Chrome/Edge/Brave keep a background process after their windows close, so 'still running' still counts as closed (Restore reopens it)
  assert.deepStrictEqual(r.browsers.kept, []); assert.deepStrictEqual(r.browsers.closed.sort(), ['brave', 'chrome']);
  // a non-Chromium browser that stays up (unsaved prompt) is left alone, never forced
  const f2 = fakeWorld({ ui: { 'ui.gm.browsers': 'close' }, stubborn: new Set(['firefox.exe']), procs: [{ name: 'firefox.exe', pid: 9 }, { name: 'steam.exe', pid: 4 }] });
  const r2 = await f2.engine.engage();
  assert.deepStrictEqual(r2.browsers.kept, ['firefox']); assert.deepStrictEqual(r2.browsers.closed, []);
  const d = fakeWorld({ ui: { 'ui.gm.browsers': 'close' } });
  const dr = await d.engine.engage({ dryRun: true });
  assert.strictEqual(dr.dryRun, true);
  assert.deepStrictEqual(d.w.closed, []); assert.deepStrictEqual(d.w.unloaded, []); assert.deepStrictEqual(d.w.voice, []);
  assert.deepStrictEqual(d.w.extras, [['Engage', true]]);
  assert.strictEqual(d.engine.isActive(), false);
});

test('game mode: Ollama not running is fine; engage while on is a no-op', async () => {
  const { w, engine } = fakeWorld({ ollamaDown: true, ui: { 'ui.gm.browsers': 'keep' } });
  const r = await engine.engage();
  assert.strictEqual(r.ai.ollama, 'not-running'); assert.deepStrictEqual(w.unloaded, []);
  assert.strictEqual((await engine.engage()).already, true);
});

test('game mode: the close list is a fixed browser allow-list', () => {
  assert.deepStrictEqual(gamemode.BROWSERS.map((b) => b.exe).sort(), ['brave.exe', 'chrome.exe', 'firefox.exe', 'msedge.exe']);
  for (const n of ['steam', 'discord', 'spotify']) assert.ok(gamemode.STAYS.includes(n));
});

test('game mode extras script: dry run reports and changes nothing', { skip: process.platform !== 'win32' }, () => {
  const ps1 = path.join(platform.payload(), 'GameMode', 'GameModeExtras.ps1');
  const state = path.join(tmp, 'gmx.json');
  const out = execFileSync(path.join(process.env.WINDIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Action', 'Engage', '-DryRun', '-StateFile', state], { encoding: 'utf8', timeout: 60000 });
  const j = JSON.parse(out.trim().split(/\r?\n/).pop());
  assert.strictEqual(j.ok, true); assert.strictEqual(j.dryRun, true);
  assert.ok(['power', 'notifications', 'windowsUpdate'].every((k) => j.steps[k]));
  assert.ok(!fs.existsSync(state));                                          // no state written by a dry run
  assert.ok(['would-change', 'needs-admin', 'already'].includes(j.steps.windowsUpdate.status));   // never asks for admin by itself
});

// ---------- game detect ----------
test('game detect: known exe or install folder, or fullscreen; browsers and the desktop are not games', () => {
  const list = { games: [{ name: 'X', launcher: 'Steam', exe: 'Game.exe' }, { name: 'Y', launcher: 'Epic', installDir: 'D:\\Games\\Y' }] };
  assert.deepStrictEqual(gamedetect.decide({ procs: [{ name: 'game.exe' }], list }), { detected: true, reason: 'known-game', launcher: 'steam' });
  assert.deepStrictEqual(gamedetect.decide({ procs: [{ name: 'y64.exe', path: 'D:\\Games\\Y\\bin\\y64.exe' }], list }), { detected: true, reason: 'known-game', launcher: 'epic' });
  assert.strictEqual(gamedetect.decide({ fg: { name: 'unknowngame.exe', fullscreen: true }, list }).reason, 'fullscreen');
  assert.strictEqual(gamedetect.decide({ fg: { name: 'brave.exe', fullscreen: true }, list }).detected, false);
  assert.strictEqual(gamedetect.decide({ fg: { name: 'explorer.exe', fullscreen: true }, list }).detected, false);
  assert.strictEqual(gamedetect.decide({ procs: [{ name: 'notepad.exe' }], fg: { name: 'notepad.exe', fullscreen: false }, list }).detected, false);
});
test('game detect: cached for a few seconds', async () => {
  gamedetect.resetCache();
  let n = 0, t = 1000;
  const inputs = async () => { n++; return { procs: [], fg: { name: 'a.exe', fullscreen: true } }; };
  const a = await gamedetect.detect({ inputs, now: () => t, list: null });
  await gamedetect.detect({ inputs, now: () => t + 1000, list: null });
  assert.strictEqual(n, 1); assert.strictEqual(a.detected, true);
  await gamedetect.detect({ inputs, now: () => t + 5000, list: null });
  assert.strictEqual(n, 2);
  gamedetect.resetCache();
});
test('game detect: a launcher entry (explorer.exe shell:AppsFolder, Steam, cmd) never makes an always-running program a game', () => {
  const list = { games: [
    { name: 'Minecraft', launcher: 'minecraft', installPath: 'C:\\Users\\x\\AppData\\Roaming\\.minecraft', launch: { kind: 'exe', exe: 'C:\\Windows\\explorer.exe', args: 'shell:AppsFolder\\X!Minecraft' } },
    { name: 'S', launcher: 'steam', exe: 'C:\\Program Files (x86)\\Steam\\steam.exe' },
    { name: 'C', launcher: 'game', launch: { kind: 'exe', exe: 'C:\\Windows\\System32\\cmd.exe' } },
    { name: 'W', launcher: 'game', installDir: 'C:\\Windows' }, { name: 'R', launcher: 'game', installDir: 'D:\\' }, { name: 'P', launcher: 'game', installDir: 'C:\\Program Files\\' },
  ] };
  const k = gamedetect.knownGames(list);
  assert.deepStrictEqual([...k.exes.keys()], []);
  assert.deepStrictEqual(k.dirs.map((d) => d.dir), ['c:\\users\\x\\appdata\\roaming\\.minecraft\\']);
  const desktop = [{ name: 'explorer.exe', path: 'C:\\Windows\\explorer.exe' }, { name: 'steam.exe', path: 'C:\\Program Files (x86)\\Steam\\steam.exe' }, { name: 'cmd.exe', path: 'C:\\Windows\\System32\\cmd.exe' }];
  assert.strictEqual(gamedetect.decide({ procs: desktop, list }).detected, false);
  assert.strictEqual(gamedetect.decide({ procs: [{ name: 'javaw.exe', path: 'C:\\Users\\x\\AppData\\Roaming\\.minecraft\\runtime\\bin\\javaw.exe' }], list }).detected, true);
  assert.strictEqual(gamedetect.decide({ procs: [{ name: 'game.exe', path: 'C:\\Games\\G\\game.exe' }], list: { games: [{ name: 'G', exe: 'C:\\Games\\G\\game.exe' }] } }).detected, true);
});
test('game detect: the PowerShell process list runs at most once per PROC_TTL_MS, and never when games.json has nothing to match', async () => {
  gamedetect.resetCache();
  let n = 0; const lister = async () => { n++; return [{ name: 'a.exe' }]; };
  await gamedetect.cachedProcs(1000, lister); await gamedetect.cachedProcs(1000 + gamedetect.PROC_TTL_MS - 1, lister);
  assert.strictEqual(n, 1);
  await gamedetect.cachedProcs(1000 + gamedetect.PROC_TTL_MS, lister);
  assert.strictEqual(n, 2);
  assert.ok(gamedetect.PROC_TTL_MS >= 15000);
  gamedetect.resetCache();
  // empty list (or only launch URIs): realInputs does not ask for processes at all
  const r = await gamedetect.realInputs({ list: { games: [{ name: 'U', launch: { kind: 'uri', uri: 'steam://rungameid/1' } }] }, now: 5 });
  assert.deepStrictEqual(r.procs, []);
  gamedetect.resetCache();
});

// ---------- stats ----------
test('stats: one stable shape from live sensors, and from the basic fallback', () => {
  const live = { available: true, cpu: { name: 'CPU', load: 12.4, packageTemp: 55.2 }, gpu: { name: 'GPU', load: 30, temp: 61, vramUsedMB: 2048, vramTotalMB: 12288, fans: [{ name: 'GPU Fan 1', rpm: 1500 }, { name: 'x', rpm: 0 }] }, motherboard: { fans: [{ name: 'Fan #1', rpm: 1100 }] }, ram: { usedGB: 12, totalGB: 32 }, ageSec: 1 };
  const s = stats.build(live, { drives: [{ letter: 'C', freeGB: 100.44, totalGB: 500 }] });
  assert.deepStrictEqual([s.cpu.loadPct, s.cpu.tempC, s.gpu.tempC, s.ram.pct], [12, 55, 61, 38]);
  assert.deepStrictEqual(s.fans.map((f) => f.rpm), [1500, 1100]);
  assert.strictEqual(s.drives[0].freeGB, 100.4);
  const b = stats.build({ available: false, cpu: { load: 5 }, ram: { usedGB: 1, totalGB: 2 } }, null);
  assert.strictEqual(b.source, 'basic'); assert.strictEqual(b.gpu, null);
});

// ---------- kit local API ----------
function httpGet(port, p, token, method = 'GET', body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = {}; if (token) headers.Authorization = 'Bearer ' + token; if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString() || 'null') })); });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
test('local API: /v1/game_mode, /v1/system_stats, /v1/game_detect with a token; 401 without; remote cannot force browsers', async () => {
  const kit = require('../../vendor/hari-app-kit/packages/local-api-base');
  const { w, engine } = fakeWorld({ noAsk: true });
  gamemode.setEngine(engine);
  const api = localapi.build({ createLocalApi: kit.createLocalApi, dataDir: path.join(tmp, 'lapi'), version: '9.9.9', detect: async () => ({ ok: true, detected: true, reason: 'fullscreen' }), getStats: async () => ({ ok: true, cpu: { loadPct: 1 } }) });
  const port = await api.start();
  try {
    assert.strictEqual((await httpGet(port, '/v1/system_stats')).status, 401);
    const st = await httpGet(port, '/v1/system_stats', api.token);
    assert.strictEqual(st.json.cpu.loadPct, 1);
    assert.deepStrictEqual((await httpGet(port, '/v1/game_detect', api.token)).json, { ok: true, detected: true, reason: 'fullscreen' });
    assert.strictEqual((await httpGet(port, '/v1/game_mode', api.token)).json.active, false);
    assert.strictEqual((await httpGet(port, '/v1/game_mode', api.token, 'POST', { active: 'yes' })).status, 400);
    const on = await httpGet(port, '/v1/game_mode', api.token, 'POST', { active: true });
    assert.strictEqual(on.json.active, true); assert.deepStrictEqual(w.closed, []);          // browsers untouched without a remembered choice
    assert.strictEqual((await httpGet(port, '/v1/game_mode', api.token)).json.active, true);
    assert.strictEqual((await httpGet(port, '/v1/game_mode', api.token, 'POST', { active: false })).json.active, false);
    assert.ok(fs.existsSync(api.discoveryPath) && api.discoveryPath.startsWith(process.env.HARI_APPS_DIR));   // HariAI finds us through this file
    assert.strictEqual(kit.findApp('pcmanager').port, port);
  } finally { await api.stop(); gamemode.setEngine(null); }
});

// ---------- router: Game Mode + new endpoints ----------
test('router: /api/gamemode and the game-mode-engage action use the engine; bad body is 400', async () => {
  const { w, engine } = fakeWorld({ ui: { 'ui.gm.browsers': 'close' } });
  gamemode.setEngine(engine);
  try {
    assert.strictEqual((await call('POST', '/api/gamemode', { active: 1 })).status, 400);
    assert.strictEqual((await call('POST', '/api/gamemode', { active: true, dryRun: true })).json.dryRun, true);
    assert.deepStrictEqual(w.closed, []);
    assert.strictEqual((await call('POST', '/api/action', { id: 'game-mode-engage' })).json.active, true);
    assert.strictEqual((await call('GET', '/api/gamemode')).json.active, true);
    assert.strictEqual((await call('GET', '/api/home')).json.gameMode.active, true);
    assert.strictEqual((await call('POST', '/api/action', { id: 'game-mode-restore' })).json.active, false);
  } finally { gamemode.setEngine(null); }
  assert.strictEqual((await call('POST', '/api/gamemode', { active: true })).status, 503);
});

test('ready: rows, summary, fix whitelist (/api/ready no longer 501, so the pill stops saying Reconnecting)', async () => {
  const d = ready.assemble({ sensorsAgeSec: 3, ollamaUp: false, ollamaInstalled: true, hariaiFound: false, gameMode: { installed: true, active: false } });
  assert.deepStrictEqual(d.rows.map((r) => r.id), ['helper', 'sensors', 'ollama', 'hariai', 'gamemode']);
  assert.strictEqual(d.summary.total, 5); assert.strictEqual(d.summary.needFix, 0); assert.ok(d.summary.off >= 2);
  assert.strictEqual(d.rows.find((r) => r.id === 'ollama').fix.action, 'fix:start-ollama');
  assert.strictEqual(ready.assemble({ ollamaInstalled: false }).summary.needFix, 1);   // ollama missing
  ready.setInputs(async () => ({ sensorsAgeSec: null, ollamaUp: true, hariaiFound: true, gameMode: { installed: true, active: false } }));
  const r = await call('GET', '/api/ready');
  assert.strictEqual(r.status, 200); assert.ok(r.json.summary.total >= 5);
  assert.strictEqual((await call('POST', '/api/ready/fix', { id: 'rm-rf' })).status, 400);
});

test('icons, clips, netstats, bench/status, crashes summary', async () => {
  const icoDir = path.join(tmp, 'icons'); fs.mkdirSync(icoDir);
  fs.writeFileSync(path.join(icoDir, 'PCManager-gift.ico'), 'x'); fs.writeFileSync(path.join(icoDir, 'PCManager-gift-256.png'), Buffer.from([137, 80, 78, 71]));
  const il = icons.icons(icoDir, 'gift');
  assert.strictEqual(il.length, 1); assert.ok(il[0].current && il[0].png.startsWith('data:image/png;base64,'));
  const r = await call('GET', '/api/icons'); assert.strictEqual(r.status, 200); assert.ok(Array.isArray(r.json));

  const cdir = path.join(tmp, 'clips'); fs.mkdirSync(cdir);
  fs.writeFileSync(path.join(cdir, 'a.mp4'), Buffer.alloc(2 * 1048576)); fs.writeFileSync(path.join(cdir, 'b.png'), 'p'); fs.writeFileSync(path.join(cdir, 'notes.txt'), 't');
  process.env.PCM_CLIPS_DIR = cdir;
  const opened = []; clips.setOpener((a) => opened.push(a));
  const cl = (await call('GET', '/api/clips')).json;
  assert.deepStrictEqual(cl.items.map((i) => i.type).sort(), ['image', 'video']); assert.strictEqual(cl.totals.count, 2);
  const vid = cl.items.find((i) => i.type === 'video');
  assert.strictEqual((await call('POST', '/api/action', { id: 'open-clip', clip: vid.id })).json.ok, true);
  assert.strictEqual((await call('POST', '/api/action', { id: 'reveal-clip', clip: vid.id })).json.ok, true);
  assert.strictEqual((await call('POST', '/api/action', { id: 'open-clip', clip: '../../x' })).status, 400);
  assert.strictEqual((await call('POST', '/api/action', { id: 'open-clip', clip: 'deadbeef0000' })).status, 404);
  assert.ok(opened[0][0].endsWith('a.mp4') && opened[1][0].startsWith('/select,'));
  delete process.env.PCM_CLIPS_DIR;

  const ni = netstats.pick({ 'vEthernet (WSL)': [{ family: 'IPv4', address: '172.20.0.1', netmask: '255.255.240.0', internal: false }], 'Wi-Fi': [{ family: 'IPv4', address: '192.168.1.20', netmask: '255.255.255.0', mac: 'aa:bb:cc:dd:ee:ff', internal: false }], Loopback: [{ family: 'IPv4', address: '127.0.0.1', internal: true }] });
  assert.deepStrictEqual([ni.adapter, ni.type, ni.localIp, ni.prefix], ['Wi-Fi', 'Wi-Fi', '192.168.1.20', 24]);
  assert.strictEqual(netstats.parseWlan('    SSID                   : Home\n    Signal                 : 87%\n    Channel                : 36\n    Receive rate (Mbps)    : 866.7').signalPct, 87);
  netstats.setWlanReader(async () => '');
  const ns = (await call('GET', '/api/netstats')).json; assert.ok(ns.ok && ns.connection && Array.isArray(ns.topApps));

  const bdir = path.join(tmp, 'bench'); fs.mkdirSync(bdir);
  fs.writeFileSync(path.join(bdir, 'results.json'), JSON.stringify({ results: [{ name: 'run', score: 900 }] }));
  const bs = bench.status(bdir); assert.strictEqual(bs.running, false); assert.strictEqual(bs.results[0].score, 900);
  assert.strictEqual((await call('GET', '/api/bench/status')).status, 200);

  const sum = crashlog.summarize([{ time: '2026-11-29T10:00:00', kind: 'unexpected-shutdown', source: 'Kernel-Power', id: 41, message: 'x' }, { time: '2026-11-30T10:00:00', kind: 'app-crash', source: 'Application Error', id: 1000, message: 'App closed unexpectedly: a.exe' }, { time: 'x', kind: 'weird' }]);
  assert.strictEqual(sum.counts['unexpected-shutdown'], 1); assert.strictEqual(sum.items[0].kind, 'app-crash'); assert.strictEqual(sum.items.length, 2);
  crashlog.setReader(async () => [{ time: '2026-11-30T09:00:00', kind: 'gpu-driver-reset', source: 'Display', id: 4101, message: 'reset' }]);
  const cr = (await call('GET', '/api/crashes')).json;
  assert.strictEqual(cr.counts['gpu-driver-reset'], 1); assert.strictEqual(cr.events[0].kind, 'gpu-driver-reset'); assert.ok(Array.isArray(cr.crashes));
});

// ---------- help ----------
test('help: issue prefill has no user or PC name; Ask HariAI shows the Get HariAI card when absent; Discord link is validated', async () => {
  const url = help.issueUrl({ version: '1.2.3', health: { checks: [{ name: 'GPU temp', status: 'warn', value: '80 C' }, { name: 'ok one', status: 'ok', value: '1' }] } });
  assert.ok(url.startsWith('https://github.com/builtby-hariAI/PC-Manager/issues/new?'));
  const dec = decodeURIComponent(url);
  assert.ok(dec.includes('PC Manager 1.2.3') && dec.includes('[WARN] GPU temp: 80 C') && !dec.includes('ok one'));
  assert.ok(!dec.includes(os.userInfo().username) && !dec.includes(os.hostname()));
  const none = { findApp: () => null };
  const i = help.info({ version: '1', health: null, kit: none });
  assert.strictEqual(i.askHariAI.available, false); assert.strictEqual(i.askHariAI.card.button, 'Get HariAI'); assert.strictEqual(i.discord.url, null);
  assert.strictEqual((await help.ask({ question: 'why hot?' }, { kit: none })).hariAI, true);
  assert.strictEqual((await help.ask({ question: '' }, { kit: none })).code, 400);
  const sent = [];
  const kit = { findApp: () => ({}), call: async (n, r, o) => { sent.push([n, r, o.body]); return { answer: 'Clean the fans.' }; } };
  assert.strictEqual((await help.ask({ question: 'why hot?' }, { kit, stats: { cpu: { tempC: 90 } }, health: { checks: [{ name: 'CPU', status: 'fail', value: '90' }] } })).answer, 'Clean the fans.');
  assert.strictEqual(sent[0][1], 'ask'); assert.ok(sent[0][2].context.health[0].includes('[FAIL] CPU'));
  assert.strictEqual(help.discordUrl({ 'ui.discordUrl': 'https://discord.gg/abc123' }), 'https://discord.gg/abc123');
  assert.strictEqual(help.discordUrl({ 'ui.discordUrl': 'https://evil.example/discord.gg/abc' }), null);
  assert.strictEqual(help.discordUrl({ 'ui.discordUrl': 'javascript:alert(1)' }), null);
});

// ---------- Set up by Hari ----------
test('Set up by Hari: hidden until unlocked; content is cleaned; can be hidden again', async () => {
  assert.deepStrictEqual((await call('GET', '/api/setupbyhari')).json, { ok: true, unlocked: false, hasContent: false });
  fs.writeFileSync(path.join(userData, 'set-up-by-hari.json'), JSON.stringify({ note: 'Hi, enjoy!', beforeAfter: { intro: 'i', sections: [{ title: 'S', columns: ['A', 'B'], rows: [['1', '2']] }] }, changes: [{ date: '2026-12-01', area: 'Windows', what: 'Turned on restore points', undo: 'Turn off', junk: 'x' }, { what: '' }] }));
  assert.strictEqual((await call('GET', '/api/setupbyhari')).json.note, undefined);                 // still locked: no content leaks
  assert.strictEqual((await call('POST', '/api/setupbyhari/unlock', {})).json.unlocked, true);
  const j = (await call('GET', '/api/setupbyhari')).json;
  assert.strictEqual(j.note, 'Hi, enjoy!'); assert.strictEqual(j.changes.length, 1); assert.strictEqual(j.changes[0].junk, undefined); assert.strictEqual(j.beforeAfter.sections[0].rows[0][1], '2');
  assert.strictEqual((await call('POST', '/api/setupbyhari/unlock', { unlocked: false })).json.unlocked, false);
  assert.strictEqual((await call('GET', '/api/setupbyhari')).json.unlocked, false);
});

// ---------- notifications ----------
test('notifications: sustained high temp fires once, cooldown + re-arm, thresholds configurable, mute silences, update waits for the game, no file kinds', async () => {
  assert.deepStrictEqual(notify.KINDS, ['update', 'temps', 'problems']);   // no file-arrival kind exists
  const old = [{ id: 'old1', time: '1969-12-31T00:00:00Z', type: 'hard reset/power loss' }, { id: 'old2', time: '1969-12-31T01:00:00Z', type: 'BSOD' }];   // history: before the baseline
  let t = 0; const sent = []; let s = { alerts: { enabled: true, gpuTempC: 80, cpuTempC: 90, diskFreePct: 10 }, ui: {} }; let reading = { cpuTempC: 50, gpuTempC: 85, drives: [{ letter: 'C', freeGB: 50, totalGB: 500 }], crashes: old }; let gaming = false;
  const n = notify.create({ settings: () => s, notify: (x) => sent.push(x), getReading: async () => reading, isGaming: () => gaming, now: () => t, setTimer: () => 0 });
  t = 1; await n.poll(); assert.strictEqual(sent.length, 0);                          // one reading is a blip
  t = 2; await n.poll(); assert.strictEqual(sent.length, 1); assert.ok(sent[0].body.includes('85'));
  t = 3; await n.poll(); assert.strictEqual(sent.length, 1);                          // not repeated
  reading = { ...reading, gpuTempC: 70 }; t = 4; await n.poll(); reading = { ...reading, gpuTempC: 86 }; t = 5; await n.poll(); t = 6; await n.poll();
  assert.strictEqual(sent.length, 1);                                                 // re-armed, but still inside the 10 minute cooldown
  t = 5 + notify.COOLDOWN_MS + 10; await n.poll(); t++; await n.poll(); assert.strictEqual(sent.length, 2);
  // threshold is a setting: raising it silences
  s = { ...s, alerts: { ...s.alerts, gpuTempC: 95 } }; reading = { ...reading, gpuTempC: 90 }; const c = sent.length; t += 2 * notify.COOLDOWN_MS; await n.poll(); await n.poll(); assert.strictEqual(sent.length, c);
  // problems: low disk, new crash
  reading = { cpuTempC: 50, gpuTempC: 50, drives: [{ letter: 'C', freeGB: 20, totalGB: 500 }], crashes: [{ id: 'new1', time: new Date(t).toISOString(), type: 'hard reset/power loss' }, ...old] }; t += 2 * notify.COOLDOWN_MS; await n.poll();
  assert.ok(sent.some((x) => /almost full/.test(x.title))); assert.ok(sent.some((x) => /shut down unexpectedly/.test(x.title)));
  assert.equal(sent.filter((x) => x.channel === 'crash').length, 1, 'only the new crash; the two before the baseline are history');
  // mute = silent toasts; switches turn kinds off
  s = { ...s, ui: { 'ui.muted': true } }; assert.strictEqual(n.updateReady('2.0.0'), true); assert.strictEqual(sent[sent.length - 1].silent, true);
  s = { ...s, ui: { 'ui.notify.update': false } }; const k = sent.length; assert.strictEqual(n.updateReady('2.0.1'), false); assert.strictEqual(sent.length, k);
  s = { ...s, ui: {} }; gaming = true; t += notify.COOLDOWN_MS; assert.strictEqual(n.updateReady('3.0.0'), false); assert.strictEqual(sent.length, k);   // never in a game
  gaming = false; assert.strictEqual(n.flushUpdate(), true); assert.ok(/3\.0\.0/.test(sent[sent.length - 1].body));
  assert.strictEqual(sent[sent.length - 1].silent, false);                            // sound cues on by default
});

// ---------- compact home ----------
test('compact home: token filled in, fixed files only, reduced motion respected, no network and no stray HTML injection', () => {
  const h = home.serve('/home', { token: 'tok123', version: '0.3.0' });
  assert.strictEqual(h.status, 200); assert.ok(h.body.includes('content="tok123"') && h.body.includes('v0.3.0') && !h.body.includes('__HG_'));
  assert.ok(h.csp.includes("script-src 'self'") && !h.csp.includes('unsafe-eval'));
  for (const id of ['cpu-n', 'gpu-n', 'ram-n', 'fan-n', 'fans', 'gm-btn', 'clean-s', 'gear', 'full']) assert.ok(h.body.includes(`id="${id}"`), id);
  assert.ok(!/https?:\/\/(?!discord\.gg\/your-invite)/.test(h.body), 'no external resources');
  const css = home.serve('/home/compact.css', {}).body.toString();
  assert.ok(css.includes('prefers-reduced-motion:no-preference') && css.includes('prefers-reduced-motion:reduce'));
  assert.ok(fs.readFileSync(path.join(__dirname, '../theme/tokens.css'), 'utf8').includes('[data-theme="dark"]'), 'light and dark live in tokens.css');
  assert.strictEqual(home.serve('/home/../settings.js', {}), null); assert.strictEqual(home.serve('/home/nope.js', {}), null);
  const js = home.serve('/home/compact.js', {}).body.toString();
  assert.ok(!/\.innerHTML\s*=/.test(js), 'compact view never sets innerHTML');
  assert.ok(home.serve('/home/cues.js', {}).body.toString().includes('muted'));
});
