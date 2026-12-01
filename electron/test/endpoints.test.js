// Built by Hari - MIT License
'use strict';
// Tests for the endpoints ported from the PowerShell server. All inputs are fixtures (electron/test/fixtures) or temp folders;
// nothing here scans the real disks, runs PowerShell, empties anything or starts a program.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const FIX = path.join(__dirname, 'fixtures');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-ep-'));
process.env.PCM_TELEMETRY_DIR = path.join(FIX, 'telemetry');
process.env.PCM_DEV_DIR = path.join(tmp, 'dev');
process.env.PCM_DESKTOP_DIR = path.join(tmp, 'desktop');

const platform = require('../platform');
platform.init({ userData: path.join(tmp, 'userData'), appRoot: path.join(__dirname, '..', '..'), resources: null });
fs.mkdirSync(path.join(tmp, 'userData'), { recursive: true });
const settings = require('../settings');
settings.init(path.join(tmp, 'userData'));

const common = require('../api/common');
const history = require('../api/history');
const energy = require('../api/energy');
const journal = require('../api/journal');
const projects = require('../api/projects');
const codestats = require('../api/codestats');
const storage = require('../api/storage');
const cleanup = require('../api/cleanup');
const updates = require('../api/updates');
const games = require('../api/games');
const report = require('../api/report');
const hariai = require('../api/hariai');
const router = require('../api/router');
const page = require('../page');

const NOW = new Date(2026, 10, 30, 12, 0, 0);   // 2026-11-30 12:00 local
const q = (s) => new URLSearchParams(s);
const call = (method, p, extra = {}) => router.route({ method, url: 'pcm://app' + p, token: 't', headerToken: 't', bodyText: '', ...extra });

test('zip: makeZip round-trips through zipEntry; month archive feeds dayCsv', () => {
  const z = path.join(tmp, 'a.zip');
  fs.writeFileSync(z, report.makeZip([{ name: 'x/2026-11-28.csv', data: Buffer.from('timestamp,cpu_power\n2026-11-28T10:00:00,50\n') }, { name: 'b.txt', data: Buffer.from('hello') }]));
  assert.strictEqual(common.zipEntry(z, 'b.txt'), 'hello');
  assert.ok(common.zipEntry(z, '2026-11-28.csv').includes('50'));
  assert.strictEqual(common.zipEntry(z, 'nope.csv'), null);
  const hd = path.join(tmp, 'hist'); fs.mkdirSync(path.join(hd, 'archive'), { recursive: true });
  fs.copyFileSync(z, path.join(hd, 'archive', '2026-11.zip'));
  assert.ok(common.dayCsv(hd, new Date(2026, 10, 28)).includes('cpu_power'));
});

test('history: buckets raw rows, drops impossible load values, validates series and range', async () => {
  const r = await history.history(q('range=24h&series=cpu_temp,gpu_load'), NOW);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.source, 'raw-10s');
  assert.ok(r.points > 0 && r.series.cpu_temp.length === r.points);
  assert.ok(r.series.gpu_load.every((v) => v === null || (v >= 0 && v <= 100)), 'the 11166914970.6 value must be ignored');
  assert.ok(r.columns.includes('cpu_power'));
  assert.strictEqual((await history.history(q('series=evil;rm'), NOW)).code, 400);
  assert.strictEqual((await history.history(q('range=2x'), NOW)).code, 400);
  assert.strictEqual(history.normRange('9d'), '30d');
  assert.strictEqual(history.normRange('3h'), '24h');
  const d90 = await history.history(q('range=90d&series=cpu_temp'), NOW);
  assert.strictEqual(d90.source, 'daily-summary');
  assert.ok(d90.series.cpu_temp.includes(30), 'daily summary _avg column is used');
});

test('energy: kWh from power rows, gaps excluded, sessions have no game title', async () => {
  const r = await energy.energy(q('range=7d&rest=60'), NOW);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.samples, 13);
  assert.ok(r.totals.rangeKwh > 0 && r.totals.peakW >= 200);
  assert.ok(r.split.gaming.kwh > 0 && r.split.gaming.hours > 0);
  assert.strictEqual(r.days.length, 7);
  assert.strictEqual(r.topSessions[0].title, 'Gaming session');
  assert.ok(!JSON.stringify(r).includes('Secret'), 'no game title may leave the process');
  assert.strictEqual((await energy.energy(q('range=1y'), NOW)).code, 400);
  assert.strictEqual((await energy.energy(q('rest=999'), NOW)).code, 400);
});

test('journal: assembles crashes, records, Game Mode and scrubs game titles', () => {
  const dir = process.env.PCM_TELEMETRY_DIR;
  const r = journal.assemble({
    events: [{ time: '2026-11-26T09:00:00', kind: 'install', title: 'Installed Secret Game', source: 'Windows Installer' }, { time: '2026-11-27T09:00:00', kind: 'update', title: 'Windows Update installed: KB1', source: 'Windows Update' }],
    crashes: JSON.parse(fs.readFileSync(path.join(dir, 'crashes', 'index.json'), 'utf8')).crashes,
    records: JSON.parse(fs.readFileSync(path.join(dir, 'records.json'), 'utf8')),
    gameLog: '2026-11-28 20:00:00 ENGAGE done: closed 3\n2026-11-28 22:00:00 RESTORE complete\nnoise\n',
    titleRx: /Secret Game/gi, now: NOW,
  });
  assert.strictEqual(r.ok, true);
  const kinds = r.items.map((i) => i.kind);
  for (const k of ['install', 'update', 'crash', 'record', 'gamemode']) assert.ok(kinds.includes(k), k);
  assert.ok(r.items.find((i) => i.kind === 'install').title === 'Installed a game');
  assert.ok(r.items.some((i) => i.title === 'Game Mode turned off') && r.items.some((i) => i.title === 'Game Mode turned on'));
  assert.ok(r.items.find((i) => i.kind === 'record' && /CPU/.test(i.title)).title.includes('\u00B0F'));
  assert.ok(!JSON.stringify(r).includes('Secret Game'));
  assert.ok(r.items.every((a, i, all) => i === 0 || all[i - 1].time >= a.time), 'newest first');
});

test('projects: finds git and plain projects, ids are stable, launch rejects bad ids', async () => {
  const dev = process.env.PCM_DEV_DIR;
  fs.mkdirSync(path.join(dev, 'Playground', 'app1', '.git'), { recursive: true });
  fs.writeFileSync(path.join(dev, 'Playground', 'app1', '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(dev, 'Playground', 'app1', 'package.json'), '{}');
  fs.mkdirSync(path.join(dev, 'Playground', 'empty'), { recursive: true });
  fs.mkdirSync(path.join(dev, 'Personal', 'notes'), { recursive: true });
  fs.writeFileSync(path.join(dev, 'Personal', 'notes', 'a.py'), 'print(1)');
  const list = await projects.scan(dev);
  assert.deepStrictEqual(list.map((p) => p.name).sort(), ['app1', 'notes']);
  const app1 = list.find((p) => p.name === 'app1');
  assert.strictEqual(app1.lang, 'JavaScript'); assert.strictEqual(app1.branch, 'main'); assert.strictEqual(app1.git, true);
  assert.strictEqual(list.find((p) => p.name === 'notes').lang, 'Python');
  assert.match(app1.id, /^[0-9a-f]{12}$/);
  assert.strictEqual((await projects.launchProject('../x')).code, 400);
  assert.strictEqual((await projects.launchProject('0'.repeat(12))).code, 404);
  const r = await call('GET', '/api/projects');
  assert.strictEqual(r.status, 200); assert.ok(Array.isArray(r.json.projects));
});

test('codestats: counts commits, lines, streak and languages from a real throwaway repo', async (t) => {
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { return t.skip('git not installed'); }
  const root = path.join(tmp, 'cs', 'Playground'), repo = path.join(root, 'r1');
  fs.mkdirSync(repo, { recursive: true });
  const g = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { stdio: 'ignore' });
  g('init', '-q');
  fs.writeFileSync(path.join(repo, 'a.js'), 'one\ntwo\n'); g('add', '.'); g('commit', '-q', '-m', 'first');
  fs.writeFileSync(path.join(repo, 'b.py'), 'x\n'); g('add', '.'); g('commit', '-q', '-m', 'second');
  const r = await codestats.compute([root]);
  assert.strictEqual(r.gitFound, true); assert.strictEqual(r.repoCount, 1);
  assert.strictEqual(r.totalCommits, 2); assert.strictEqual(r.linesAdded, 3);
  assert.strictEqual(r.days.length, 365); assert.strictEqual(r.hours.length, 24);
  assert.strictEqual(r.streak.current, 1);
  assert.deepStrictEqual(r.languages.map((l) => l.name).sort(), ['JavaScript', 'Python']);
  assert.strictEqual(r.mostActiveRepo.name, 'r1');
});

test('storage: walks a tree by type, flags partial scans, history gets one row per day', async () => {
  const root = path.join(tmp, 'st'); fs.mkdirSync(path.join(root, 'Models', 'llama'), { recursive: true }); fs.mkdirSync(path.join(root, 'Videos'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Models', 'llama', 'm.gguf'), Buffer.alloc(3000));
  fs.writeFileSync(path.join(root, 'Videos', 'v.mp4'), Buffer.alloc(2000));
  fs.writeFileSync(path.join(root, 'top.js'), Buffer.alloc(10));
  const s = await storage.scan([{ drive: 'C:', name: 'st', path: root, sub: path.join(root, 'Models') }, { drive: 'C:', name: 'missing', path: path.join(tmp, 'nope') }]);
  assert.strictEqual(s.folders.length, 1);
  assert.strictEqual(s.folders[0].bytes, 5010); assert.strictEqual(s.folders[0].files, 3);
  assert.strictEqual(s.folders[0].children[0].name, 'Models');
  assert.deepStrictEqual(s.models, [{ name: 'llama', bytes: 3000 }]);
  assert.strictEqual(s.types.models, 3000); assert.strictEqual(s.types.video, 2000); assert.strictEqual(s.types.code, 10);
  const part = await storage.scan([{ drive: 'C:', name: 'st', path: root }], -1);
  assert.strictEqual(part.partial, true);
  const hf = path.join(tmp, 'sh.csv'), drv = [{ letter: 'C:', freeBytes: 2 * 1024 ** 3, usedBytes: 1024 ** 3 }];
  storage.updateHistory(hf, drv, NOW); const h = storage.updateHistory(hf, drv, NOW);
  assert.strictEqual(h.length, 1); assert.strictEqual(h[0].cFreeGB, 2); assert.strictEqual(h[0].date, '2026-11-30');
  assert.strictEqual(fs.readFileSync(hf, 'utf8').trim().split(/\r?\n/).length, 2);
});

test('cleanup: sizes only; emptying the Recycle Bin always asks first', async () => {
  const d1 = path.join(tmp, 'cl1'); fs.mkdirSync(d1, { recursive: true }); fs.writeFileSync(path.join(d1, 'f'), Buffer.alloc(1048576));
  const r = await cleanup.build({ defs: [['temp', 'Temporary files', d1, 'm', null], ['gone', 'Gone', path.join(tmp, 'zz'), 'm', null]], recycle: { n: 2, b: 2097152 } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.items[0].sizeMB, 1); assert.strictEqual(r.items[1].exists, false);
  assert.strictEqual(r.items.find((i) => i.id === 'recycle').sizeMB, 2);
  assert.strictEqual(r.totalMB, 3);
  assert.ok(/Nothing is deleted unless you confirm/.test(r.note));
  let ran = 0; const run = async () => { ran++; return true; };
  cleanup.setConfirm(null);
  assert.strictEqual((await cleanup.emptyRecycle(run)).needsConfirm, true);   // no dialog registered: refused
  cleanup.setConfirm(async () => false);
  assert.strictEqual((await cleanup.emptyRecycle(run)).cancelled, true);
  assert.strictEqual(ran, 0, 'nothing may run without a yes');
  cleanup.setConfirm(async () => true);
  assert.strictEqual((await cleanup.emptyRecycle(run)).ok, true);
  assert.strictEqual(ran, 1);
  cleanup.setConfirm(null);
});

test('updates: read-only list built from injected facts', async () => {
  const exe = path.join(tmp, 'Fake.exe'); fs.writeFileSync(exe, 'x');
  const b = await updates.base({ apps: [['Fake', [exe], 'https://example.com'], ['Absent', [path.join(tmp, 'no.exe')], 'https://example.com/a']], versions: { [exe]: '1.2.3' }, gpu: { name: 'GPU', driver: '9.9' }, win: ['24H2', '26100', '0x4a2', 'Pro'] });
  assert.deepStrictEqual(b.apps.map((a) => [a.name, a.installed, a.version]), [['Fake', true, '1.2.3'], ['Absent', false, null]]);
  assert.strictEqual(b.windows.build, '26100.1186'); assert.strictEqual(b.nvidia.driver, '9.9');
});

test('games: list, strict launch allow-list, stale stamp, art name checks', async () => {
  const file = path.join(FIX, 'games.json');
  const r = await games.games({ file, noScan: true });
  assert.strictEqual(r.available, true); assert.strictEqual(r.count, 2);
  assert.strictEqual(r.games[0].canLaunch, true); assert.strictEqual(r.games[1].canLaunch, false);
  assert.strictEqual(r.games[0].sizeBytes, 1234); assert.strictEqual(r.games[0].lastPlayed, '2026-11-20T21:00:00');
  assert.strictEqual((await games.games({ file: path.join(tmp, 'none.json'), noScan: true })).available, false);
  assert.strictEqual(games.launchGame({ game: 0 }, { file, dryRun: true }).ok, true);
  assert.strictEqual(games.launchGame({ game: 1 }, { file, dryRun: true }).ok, false);
  assert.strictEqual(games.launchGame({ game: 7 }, { file }).code, 400);
  assert.strictEqual(games.launchGame({ game: '0' }, { file }).code, 400);
  assert.strictEqual(games.launchGame({ game: 0, stamp: 'old' }, { file }).code, 409);
  assert.strictEqual(games.launchTarget({ launch: { kind: 'exe', exe: 'C:\\Windows\\System32\\calc.exe' } }), null);
  assert.strictEqual(games.gameArt('..%2Fx.png').status, 400);
  assert.strictEqual(games.gameArt('a.exe').status, 400);
  assert.strictEqual(games.gameArt('definitely-missing-file.png').status, 404);
});

test('report: zip with text report (user name removed), journal and crash files', async () => {
  const out = path.join(tmp, 'desktop');
  const user = os.userInfo().username;
  const r = await report.build({ health: { checks: [{ status: 'warn', name: 'Disk', value: '90%', fix: 'Free space' }] }, journal: { ok: true, items: [] }, outDir: out, now: NOW,
    events: [{ time: '2026-11-30 09:00', provider: 'Disk', id: 7, message: `bad block for ${user}` }] });
  assert.ok(fs.existsSync(r.zip) && /PC-Health-Report-2026-11-30_1200\.zip$/.test(r.zip));
  const txt = common.zipEntry(r.zip, 'PC-Health-Report-2026-11-30_1200.txt');
  assert.ok(/\[WARN\] Disk: 90%/.test(txt) && /fix: Free space/.test(txt));
  if (user.length > 2) assert.ok(!txt.includes(user + '\r') && txt.includes('<user>'));
  assert.ok(common.zipEntry(r.zip, 'journal.json') && common.zipEntry(r.zip, 'index.json'));
});

test('router: HariAI routes answer 501 with a Get HariAI card; ported routes answer 200', async () => {
  for (const [m, p] of [['GET', '/api/ai/status'], ['POST', '/api/ai/chat'], ['GET', '/api/life/today'], ['GET', '/api/brain/tree'], ['GET', '/api/inbox/list'], ['GET', '/api/voice/status'], ['POST', '/api/askai'], ['POST', '/api/vision/ask']]) {
    const r = await call(m, p, m === 'POST' ? { bodyText: '{}' } : {});
    assert.strictEqual(r.status, 501, p);
    assert.strictEqual(r.json.hariAI, true); assert.strictEqual(r.json.card.title, 'Get HariAI'); assert.ok(r.json.card.url.startsWith('https://'));
  }
  assert.strictEqual(hariai.isHariAi('ai/chat'), true); assert.strictEqual(hariai.isHariAi('history'), false);
  for (const p of ['/api/history', '/api/energy?range=7d', '/api/cleanup/nope']) assert.ok([200, 404].includes((await call('GET', p)).status), p);
  assert.strictEqual((await call('GET', '/api/history')).json.ok, true);
  assert.strictEqual((await call('GET', '/api/game-art/..%2Fx.png')).status, 400);
  const empty = await call('POST', '/api/cleanup/empty-recycle', { bodyText: '{}' });
  assert.strictEqual(empty.json.needsConfirm, true);   // no dialog registered in tests
  assert.strictEqual((await call('POST', '/api/launch-project', { bodyText: JSON.stringify({ id: 'nope' }) })).status, 400);
  assert.strictEqual((await call('POST', '/api/action', { bodyText: JSON.stringify({ id: 'launch-game', game: 99 }) })).status, 404);   // no list in the test userData yet
});

test('theme: Hari Signature v1 tokens and look injected, bundled variable font, no network font link', () => {
  const html = page.build({ file: path.join(__dirname, '../../installer/payload/StartHere/index.html'), token: 'abc', version: '1.2.3', showSplash: false });
  for (const f of ['tokens', 'components', 'pcm-theme']) assert.ok(html.includes(`href="/theme/${f}.css"`), f);
  assert.ok(!/fonts\.googleapis|fonts\.gstatic/.test(html));
  const css = fs.readFileSync(path.join(__dirname, '../theme/tokens.css'), 'utf8');
  for (const tok of ['--bg:#eef1fb', '--bg:#181c3c', '--a:#4257b3', '--a:#86b4e8', '--sf2', '--glow', '--font', '--bd-strong', '--fs-md']) assert.ok(css.includes(tok), tok);
  assert.ok(!/https?:\/\//.test(css));
  assert.ok(fs.existsSync(path.join(__dirname, '../theme/fonts/inter-latin-wght-normal.woff2')));
});
