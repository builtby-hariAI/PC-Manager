// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const updates = require('..');
const gameMode = require('../game-mode');
const logs = require('../logs');

const { publicKey: PUB, privateKey: PRIV } = require('node:crypto').generateKeyPairSync('ed25519');   // test key; the real public key lives in config.js
const KEY = PUB.export({ type: 'spki', format: 'pem' });
const { signManifest } = require('../../../vendor/hari-app-kit/packages/updater/src/signature');
const start = (o) => updates.start({ publicKey: KEY, version: '0.2.0', ...o });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-upd-'));
function fakeAu() {
  const au = new EventEmitter(); au.checks = 0; au.checkForUpdates = async () => { au.checks++; }; au.quitAndInstall = () => {}; return au;
}
function fakeSettings(initial = {}) {
  const ui = { ...initial }; const ls = [];
  return { load: () => ({ ui }), onChange: (f) => ls.push(f), set: (k, v) => { ui[k] = v; ls.forEach((f) => f()); } };
}
// A signed update the way the release script makes it: manifest bytes + signature, served through the kit's fetchManifest hook.
function signedUpdate(au, version, { channel = 'stable' } = {}) {
  const sha = 'QUJD' + version.replace(/[^0-9a-z]/gi, 'x') + '=='; const info = { version, files: [{ sha512: sha }] };
  const manifest = ['version: ' + version, 'files:', '  - url: PC-Manager-Setup.exe', '    sha512: ' + sha, "hariAppId: 'builtby-hariAI/PC-Manager'", "hariChannel: '" + channel + "'", "hariExpires: '" + new Date(Date.now() + 86400000).toISOString() + "'", ''].join('\n');
  const sig = signManifest(manifest, PRIV.export({ type: 'pkcs8', format: 'pem' }));
  au.downloadUpdate = async () => { au.emit('update-downloaded', info); };
  const fetchManifest = async (url) => (url.endsWith('.sig') ? sig : manifest);
  const cu = (o) => require('../../../vendor/hari-app-kit/packages/updater/src').createUpdater({ ...o, fetchManifest });
  const announce = async () => { au.emit('update-available', info); await sleep(40); };
  return { cu, announce };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('config: owner/repo and the daily interval', () => {
  assert.equal(updates.OWNER, 'builtby-hariAI'); assert.equal(updates.REPO, 'PC-Manager'); assert.equal(updates.DAILY_MS, 86400000);
});

test('devFeedUrl: only PCM_DEV=1 + http + 127.0.0.1/localhost', () => {
  const u = updates.devFeedUrl;
  assert.equal(u({ PCM_DEV: '1', PCM_DEV_UPDATE_URL: 'http://127.0.0.1:8123' }), 'http://127.0.0.1:8123/');
  assert.equal(u({ PCM_DEV: '1', PCM_DEV_UPDATE_URL: 'http://localhost:9/x/' }), 'http://localhost:9/x/');
  assert.equal(u({ PCM_DEV_UPDATE_URL: 'http://127.0.0.1:8123' }), null, 'needs PCM_DEV=1');
  assert.equal(u({ PCM_DEV: '1', PCM_DEV_UPDATE_URL: 'https://127.0.0.1' }), null, 'https refused');
  assert.equal(u({ PCM_DEV: '1', PCM_DEV_UPDATE_URL: 'http://example.com/' }), null, 'other hosts refused');
  assert.equal(u({ PCM_DEV: '1', PCM_DEV_UPDATE_URL: 'http://127.0.0.1.evil.com/' }), null);
  assert.equal(u({ PCM_DEV: '1', PCM_DEV_UPDATE_URL: 'garbage' }), null);
});

test('start: checks on launch, daily interval, quiet defaults, stable channel', () => {
  const au = fakeAu(); const dir = tmp(); let opt;
  const real = require('../../../vendor/hari-app-kit/packages/updater/src').createUpdater;
  const c = start({ settings: fakeSettings(), userData: dir, gameModeDir: dir, autoUpdater: au, env: {}, createUpdater: (o) => { opt = o; return real(o); } });
  assert.equal(opt.owner, 'builtby-hariAI'); assert.equal(opt.repo, 'PC-Manager'); assert.equal(opt.intervalMs, 86400000);
  assert.equal(au.checks, 1); assert.equal(au.channel, 'latest'); assert.equal(au.autoDownload, false, 'signed mode: the kit downloads only after the manifest signature is verified'); assert.equal(au.autoInstallOnAppQuit, false, 'signed mode: install-on-quit is switched on only once the downloaded file is confirmed to be the verified one');
  c.stop();
});

test('Game Mode on: no check, no install-on-quit; off: the deferred check runs', async () => {
  const au = fakeAu(); const dir = tmp();
  fs.writeFileSync(gameMode.flagPath(dir), '2026-11-30T10:00:00');
  const c = start({ settings: fakeSettings(), userData: dir, gameModeDir: dir, autoUpdater: au, env: {}, pollMs: 15 });
  assert.equal(au.checks, 0, 'no check while Game Mode is on');
  assert.equal(au.autoInstallOnAppQuit, false, 'no install while Game Mode is on');
  assert.equal(c.state().paused, true);
  fs.unlinkSync(gameMode.flagPath(dir));
  await sleep(120);
  assert.equal(c.state().paused, false);
  assert.equal(au.checks, 1, 'deferred check ran after Game Mode ended');
  assert.equal(au.autoInstallOnAppQuit, true, 'install-on-quit returns after Game Mode ends');
  // and back on while running
  fs.writeFileSync(gameMode.flagPath(dir), 'x'); await sleep(120);
  assert.equal(au.autoInstallOnAppQuit, false);
  c.stop();
});

test('Beta opt-in setting switches the channel', async () => {
  const au = fakeAu(); const dir = tmp(); const s = fakeSettings();
  const c = start({ settings: s, userData: dir, gameModeDir: dir, autoUpdater: au, env: {} });
  assert.equal(au.channel, 'latest');
  s.set(updates.BETA_KEY, true);
  assert.equal(au.channel, 'beta'); assert.equal(au.allowPrerelease, true); assert.equal(c.state().channel, 'beta');
  s.set(updates.BETA_KEY, false);
  assert.equal(au.channel, 'latest');
  c.stop();
  const au2 = fakeAu();
  start({ settings: fakeSettings({ [updates.BETA_KEY]: true }), userData: dir, gameModeDir: dir, autoUpdater: au2, env: {} }).stop();
  assert.equal(au2.channel, 'beta', 'saved opt-in applies at launch');
});

test('update-ready reaches the badge state only through a verified signed update; PCM_NO_UPDATE_CHECK makes no check', async () => {
  const au = fakeAu(); const dir = tmp(); const seen = []; const su = signedUpdate(au, '0.2.1');
  const c = start({ settings: fakeSettings(), userData: dir, gameModeDir: dir, autoUpdater: au, env: { PCM_NO_UPDATE_CHECK: '1' }, onState: (s) => seen.push(s), createUpdater: su.cu });
  assert.equal(au.checks, 0);
  au.emit('update-downloaded', { version: '0.2.1' });   // not announced and verified: refused, never "ready"
  assert.equal(c.state().ready, null);
  await su.announce();
  assert.equal(c.state().ready, '0.2.1'); assert.equal(seen.at(-1).ready, '0.2.1');
  c.stop();
});

test('logs: files older than 30 days are removed, newer logs and other files stay', () => {
  const dir = tmp(); const now = Date.now(); const day = 86400000;
  const mk = (n, ageDays) => { const f = path.join(dir, n); fs.writeFileSync(f, 'x'); const t = new Date(now - ageDays * day); fs.utimesSync(f, t, t); };
  mk('updater.log', 1); mk('updater.log.1', 31); mk('old.log', 45); mk('keep.json', 99); mk('edge.log', 29);
  assert.equal(logs.cleanOldLogs(dir, { now }), 2);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['edge.log', 'keep.json', 'updater.log']);
  assert.equal(logs.cleanOldLogs(path.join(dir, 'nope')), 0);
});

test('auto-install follows the signing key: on with a key; with no key only the loopback dev feed + PCM_DEV_AUTO_INSTALL can turn it on', () => {
  const c = require('../config');
  assert.equal(c.autoInstall({}, null), !!c.PUBLIC_KEY);
  assert.equal(Buffer.from(c.PUBLIC_KEY, 'base64').length, 32, 'the embedded key is a raw 32-byte Ed25519 public key');
  assert.equal(c.autoInstall({ PCM_DEV: '1', PCM_DEV_AUTO_INSTALL: '1' }, 'http://127.0.0.1:1/'), true);
});

test('Install now: refused while Game Mode is on, runs when ready', async () => {
  const au = fakeAu(); au.installs = 0; au.quitAndInstall = () => { au.installs++; }; const dir = tmp(); const su = signedUpdate(au, '0.2.1');
  const c = start({ settings: fakeSettings(), userData: dir, gameModeDir: dir, autoUpdater: au, env: { PCM_NO_UPDATE_CHECK: '1' }, pollMs: 15, createUpdater: su.cu });
  assert.equal(c.installNow(), false, 'nothing downloaded yet');
  await su.announce();
  fs.writeFileSync(gameMode.flagPath(dir), 'x'); await sleep(120);
  assert.equal(c.installNow(), false, 'paused in Game Mode');
  fs.unlinkSync(gameMode.flagPath(dir)); await sleep(120);
  assert.equal(c.installNow(), true); assert.equal(au.installs, 1);
  c.stop();
});

test('no signing key yet: updates are OFF (nothing is checked, downloaded or installed)', () => {
  const au = fakeAu(); const dir = tmp();
  const c = updates.start({ settings: fakeSettings(), userData: dir, gameModeDir: dir, autoUpdater: au, env: {}, version: '0.2.0', publicKey: '' });
  assert.equal(c.state().disabled, 'no update-signing key yet');
  assert.equal(au.checks, 0); assert.equal(c.installNow(), false);
  assert.match(fs.readFileSync(path.join(dir, 'logs', 'updater.log'), 'utf8'), /updates are off/);
});

test('Game Mode state from the new engine pauses the updater too (not only the legacy flag)', async () => {
  const au = fakeAu(); const dir = tmp(); let on = true;
  const c = start({ settings: fakeSettings(), userData: dir, gameModeDir: dir, autoUpdater: au, env: {}, pollMs: 15, isGameModeOn: () => on });
  assert.equal(c.state().paused, true); assert.equal(au.checks, 0);
  on = false; await sleep(120);
  assert.equal(c.state().paused, false); assert.equal(au.checks, 1);
  c.stop();
});

test('logs: the 30-day cleanup covers every log folder (userData/logs, Game Mode, helper, collector, phone), nothing else', () => {
  const ud = tmp(); const pl = tmp(); const now = Date.now(); const old = new Date(now - 40 * 86400000); const fresh = new Date(now - 2 * 86400000);
  const put = (dir, name, when) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, name); fs.writeFileSync(f, 'x'); fs.utimesSync(f, when, when); return f; };
  const olds = [put(path.join(ud, 'logs'), 'updater.log', old), put(path.join(pl, 'GameMode'), 'gamemode.log.1', old), put(path.join(pl, 'StartHere', 'app'), 'server.log', old),
    put(path.join(pl, 'StartHere', 'app'), 'install-20260101.log', old), put(path.join(pl, 'StartHere', 'app', 'telemetry'), 'collector.log', old), put(path.join(pl, 'StartHere', 'app', 'phone'), 'phone.log', old), put(path.join(ud, 'logs'), 'actions.log', old)];
  const keep = [put(path.join(ud, 'logs'), 'new.log', fresh), put(path.join(pl, 'GameMode'), 'GameMode.ps1', old), put(ud, 'settings.json', old), put(path.join(pl, 'StartHere', 'app'), 'server.ps1', old)];
  assert.equal(logs.cleanAll({ userData: ud, payload: pl }, { now }), olds.length);
  for (const f of olds) assert.ok(!fs.existsSync(f), f);
  for (const f of keep) assert.ok(fs.existsSync(f), f);
});

test('default channel: pre-release version with no saved choice follows Beta; an explicit choice always wins', () => {
  const run = (version, initial) => { const au = fakeAu(); const dir = tmp(); const c = start({ version, settings: fakeSettings(initial), userData: dir, gameModeDir: dir, autoUpdater: au, env: {} }); const st = c.state(); c.stop(); return { au, st }; };
  let r = run('0.2.0-beta.1', {});
  assert.equal(r.au.channel, 'beta'); assert.equal(r.st.channel, 'beta'); assert.equal(r.st.beta, true);
  r = run('0.2.0', {});
  assert.equal(r.au.channel, 'latest'); assert.equal(r.st.beta, false);
  r = run('0.2.0-beta.1', { [updates.BETA_KEY]: false });
  assert.equal(r.au.channel, 'latest'); assert.equal(r.st.beta, false);
  r = run('0.2.0', { [updates.BETA_KEY]: true });
  assert.equal(r.au.channel, 'beta'); assert.equal(r.st.beta, true);
});
