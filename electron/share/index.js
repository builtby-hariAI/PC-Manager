// Built by Hari - MIT License
'use strict';
// Glue: follows the setting "ui.shareStats" (default OFF) and runs the share server only while PC Manager is open.
// ui keys: ui.shareStats (bool), ui.shareStatsPort (1024-65535), ui.shareStatsAllow (list of node ids / full MagicDNS names / "user:<login>"; default = same tailnet user only, never a shared-in node).
const server = require('./server');
const tailscale = require('./tailscale');
const { buildSnapshot } = require('./snapshot');

function create({ settings, getStats, getGameMode, getGaming, tailscale: ts = tailscale.create(), allowLoopbackForTests = false }) {
  const cfg = () => { const ui = settings.load().ui || {}; return { on: ui['ui.shareStats'] === true, port: ui['ui.shareStatsPort'], allow: ui['ui.shareStatsAllow'] }; };
  const srv = server.create({
    tailscale: ts, allowLoopbackForTests, getSettings: cfg,
    getSnapshot: async (meta) => {
      const [st, gm, det] = await Promise.all([getStats().catch(() => null), Promise.resolve().then(getGameMode).catch(() => null), Promise.resolve().then(getGaming).catch(() => null)]);
      return buildSnapshot({ stats: st, gameMode: gm, detect: det }, meta);
    },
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
