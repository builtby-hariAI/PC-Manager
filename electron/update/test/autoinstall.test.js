// Built by Hari - MIT License
'use strict';
// Review 10 M2: AUTO_INSTALL is on (key set). Install-on-next-launch may only be armed after the vendored kit verifier accepts the signed beta.yml
// (signature, app id, channel, expiry, newer version, checksum) and the downloaded file is the verified one; never while Game Mode is on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const updates = require('..');
const gameMode = require('../game-mode');
const kit = require('../../../vendor/hari-app-kit/packages/updater/src');
const { signManifest } = kit.signature || require('../../../vendor/hari-app-kit/packages/updater/src/signature');

const good = crypto.generateKeyPairSync('ed25519'), other = crypto.generateKeyPairSync('ed25519');
const pem = (k, t) => k.export({ type: t, format: 'pem' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-auto-'));
const settings = { load: () => ({ ui: {} }), onChange() {} };

async function run(over = {}, { gm = false, downloadedSha } = {}) {
  const o = { version: '0.2.1', appId: 'builtby-hariAI/PC-Manager', channel: 'stable', expires: Date.now() + 86400000, signer: good, announcedSha: 'QUJDREVGRw==', ...over };
  const au = new EventEmitter(); au.downloads = 0; au.installs = 0;
  au.checkForUpdates = async () => {}; au.quitAndInstall = () => { au.installs++; };
  au.downloadUpdate = async () => { au.downloads++; au.emit('update-downloaded', { version: o.version, files: [{ sha512: downloadedSha || o.announcedSha }] }); };
  const manifest = ['version: ' + o.version, 'files:', '  - url: PC-Manager-Setup.exe', '    sha512: QUJDREVGRw==', "hariAppId: '" + o.appId + "'", "hariChannel: '" + o.channel + "'", "hariExpires: '" + new Date(o.expires).toISOString() + "'", ''].join('\n');
  const sig = signManifest(manifest, pem(o.signer.privateKey, 'pkcs8'));
  const dir = tmp(); if (gm) fs.writeFileSync(gameMode.flagPath(dir), 'x');
  const c = updates.start({ settings, userData: dir, gameModeDir: dir, autoUpdater: au, version: '0.2.0', publicKey: pem(good.publicKey, 'spki'), env: { PCM_NO_UPDATE_CHECK: '1' }, pollMs: 15,
    createUpdater: (x) => kit.createUpdater({ ...x, fetchManifest: async (u) => (u.endsWith('.sig') ? sig : manifest) }) });
  assert.equal(c.state().autoInstall, true, 'auto-install is allowed because the key is set');
  await sleep(60);
  au.emit('update-available', { version: o.version, files: [{ sha512: o.announcedSha }] });
  await sleep(120);
  const r = { au, state: c.state(), c }; c.stop(); return r;
}

test('a properly signed update (right app, channel, expiry, newer, checksum) is downloaded and armed to install on next launch', async () => {
  const { au, state } = await run();
  assert.equal(au.downloads, 1); assert.equal(au.autoInstallOnAppQuit, true); assert.equal(state.ready, '0.2.1');
});

for (const [name, over, extra] of [
  ['signed with a different key', { signer: other }],
  ['signed for a different app', { appId: 'someone/else' }],
  ['signed for the beta channel while on stable', { channel: 'beta' }],
  ['expired manifest', { expires: Date.now() - 1000 }],
  ['rollback to an older version', { version: '0.1.9' }],
  ['same version as installed', { version: '0.2.0' }],
  ['downloaded file differs from the verified one', {}, { downloadedSha: 'RElGRkVSRU5U' }],
]) {
  test('unverified update is never installed: ' + name, async () => {
    const { au, state } = await run(over, extra);
    assert.equal(au.installs, 0); assert.notEqual(au.autoInstallOnAppQuit, true, 'install-on-quit is not armed'); assert.equal(state.ready, null);
    if (!extra) assert.equal(au.downloads, 0, 'refused before any download');
  });
}

test('never during Game Mode: a verified update is held back, not downloaded, and install-on-quit stays off', async () => {
  const { au, state } = await run({}, { gm: true });
  assert.equal(au.downloads, 0); assert.notEqual(au.autoInstallOnAppQuit, true); assert.equal(au.installs, 0); assert.equal(state.ready, null);
});
