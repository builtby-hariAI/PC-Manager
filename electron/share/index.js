// Built by Hari - MIT License
'use strict';
// Glue: follows the setting "ui.shareStats" (default OFF) and runs the share server only while PC Manager is open.
// ui keys: ui.shareStats (bool), ui.shareStatsApps (bool, default true; false = top apps and the game name are left out), ui.shareStatsPort (1024-65535), ui.shareStatsAllow (list of node ids / full MagicDNS names / "user:<login>"; default = same tailnet user only, never a shared-in node).
const server = require('./server');
const tailscale = require('./tailscale');
const os = require('os');
const { buildHubSnapshot, buildGameFeed, createGameTracker } = require('./hubfeed');
const procs = require('./procs');

// getSensors / getStatus: full sensor + basic status readers; getGame: () => { detected, name } (the Game Mode detector); getFps: () => number | null (no safe FPS source yet)
function create({ settings, getSensors, getStatus, getGame, getFps = () => null, getProcs = procs.create(), host = () => os.hostname(), tailscale: ts = tailscale.create(), allowLoopbackForTests = false }) {
  const cfg = () => { const ui = settings.load().ui || {}; return { on: ui['ui.shareStats'] === true, port: ui['ui.shareStatsPort'], allow: ui['ui.shareStatsAllow'], names: ui['ui.shareStatsApps'] !== false }; };
  const tracker = createGameTracker({ detectNamed: getGame, fps: getFps });
  const srv = server.create({
    tailscale: ts, allowLoopbackForTests, getSettings: cfg,
    getSnapshot: async (meta) => {
      const [sensors, status, top, game] = await Promise.all([Promise.resolve().then(getSensors).catch(() => null), Promise.resolve().then(getStatus).catch(() => null), Promise.resolve().then(getProcs).catch(() => null), tracker().catch(() => null)]);
      return buildHubSnapshot({ sensors, status, procs: top, game, host: host(), hideNames: !cfg().names }, meta);
    },
    getGame: async (meta) => buildGameFeed(await tracker().catch(() => null), meta, { hideNames: !cfg().names }),
  });
  let chain = Promise.resolve(), lastKey = '';
  // serialized so a quick on/off/on never leaves two servers
  const sync = () => (chain = chain.then(async () => {
    const c = cfg();
    const key = c.on ? `on:${c.port}` : 'off';
    if (key === lastKey && srv.running() === c.on) return;
    lastKey = key;
    await srv.stop();
    if (c.on) await srv.start();
  }).catch(() => {}));
  const stop = () => { lastKey = 'off'; chain = chain.then(() => srv.stop()).catch(() => {}); return chain; };
  return { sync, stop, server: srv };
}
module.exports = { create };
