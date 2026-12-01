// Built by Hari - MIT License
'use strict';
// Review 10 M3: program names and the game name are shared only when ui.shareStatsApps is not false; the Settings text and docs say so.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { buildHubSnapshot, buildGameFeed } = require('../hubfeed');
const share = require('../index');
const SRC = { sensors: {}, procs: [{ name: 'chrome.exe', cpu: 5, ramMB: 100 }], game: { game: 'Secret Game', since: 'x', fps: null }, host: 'pc' };

test('names on (default): top apps and the game name are in the feed', () => {
  const s = buildHubSnapshot(SRC, { ts: 1 });
  assert.strictEqual(s.topApps[0].name, 'chrome.exe'); assert.strictEqual(s.game.name, 'Secret Game');
  assert.strictEqual(buildGameFeed(SRC.game, { ts: 1 }).game.game, 'Secret Game');
});
test('names off: no program names, game shows only as Game, start time stays', () => {
  const s = buildHubSnapshot({ ...SRC, hideNames: true }, { ts: 1 });
  assert.deepStrictEqual(s.topApps, []); assert.strictEqual(s.game.name, 'Game'); assert.strictEqual(s.game.since, 'x');
  assert.ok(!JSON.stringify(s).includes('chrome') && !JSON.stringify(s).includes('Secret'));
  const g = buildGameFeed(SRC.game, { ts: 1 }, { hideNames: true }); assert.strictEqual(g.game.game, 'Game');
});
const http = require('http');
const get = (port, p) => new Promise((resolve, reject) => { http.get({ host: '127.0.0.1', port, path: p, headers: { connection: 'close' } }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve(JSON.parse(b))); }).on('error', reject); });
test('share glue over HTTP: ui.shareStatsApps false hides the names; unset keeps them', async () => {
  for (const [extra, expectNames] of [[{}, true], [{ 'ui.shareStatsApps': false }, false]]) {
    const ui = { 'ui.shareStats': true, 'ui.shareStatsPort': 0, ...extra };
    const svc = share.create({ settings: { load: () => ({ ui }) }, getSensors: async () => ({}), getStatus: async () => null, getGame: async () => ({ detected: true, name: 'Secret Game' }), getProcs: async () => [{ name: 'chrome.exe', cpu: 1, ramMB: 1 }], host: () => 'pc', tailscale: { ip4: async () => '127.0.0.1', whois: async () => ({ user: 'u1', name: 'pc', tagged: false }) }, allowLoopbackForTests: true });
    await svc.sync();
    try {
      const { port } = svc.server.address();
      const snap = await get(port, '/stats'); await new Promise((r) => setTimeout(r, 1100));
      const g = await get(port, '/stats/game');
      assert.strictEqual(snap.topApps.length > 0, expectNames);
      assert.strictEqual(JSON.stringify([snap, g]).includes('Secret Game') || JSON.stringify([snap, g]).includes('chrome'), expectNames);
    } finally { await svc.stop(); }
  }
});
test('Settings text and docs say program and game names are shared, with the sub-option', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', '..', 'page.js'), 'utf8');
  assert.match(page, /names of the 3 busiest programs, and the name of the game/); assert.match(page, /pcm-share-apps/); assert.match(page, /sa\.disabled=!share/);
  for (const f of ['hub-pc-feed.md', 'share-stats.md']) assert.match(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'docs', f), 'utf8'), /shareStatsApps/);
});
