// Built by Hari - MIT License
'use strict';
// The kit local API (127.0.0.1 only, bearer token, discovery file "pcmanager.json" under %LOCALAPPDATA%\HariApps\discovery).
// Lets HariAI and other local apps read stats and drive Game Mode:
//   GET  /v1/system_stats   CPU, GPU, RAM, temps, fans, drives          (shared tool name `system_stats`)
//   GET  /v1/game_mode      { active, since, ai, browsers, windows }
//   POST /v1/game_mode      { active: true|false }   browsers are NOT closed by a remote request unless the user already chose "close"
//   GET  /v1/game_detect    { detected, reason }     fullscreen app or a known game from games.json (HariAI unloads the AI on this)
const path = require('path');
const stats = require('./stats');
const gamemode = require('./gamemode');
const gamedetect = require('./gamedetect');

function build({ createLocalApi, dataDir, version, engine = gamemode.engine, detect = gamedetect.detect, getStats = stats.stats, discoveryFolder }) {
  const api = createLocalApi({ appName: 'pcmanager', appVersion: version, dataDir, discoveryFolder, writeEnabled: true });   // kit is read-only by default; PC Manager's POST /v1/game_mode is token-gated and loopback-only
  api.get('system_stats', async () => getStats());
  api.get('game_detect', async () => detect());
  api.get('game_mode', async () => { const e = engine(); return e ? e.status() : { ok: true, active: false }; });
  api.post('game_mode', async ({ body }) => {
    const e = engine();
    if (!e) return { status: 503, json: { error: 'unavailable' } };
    if (!body || typeof body.active !== 'boolean') return { status: 400, json: { error: 'active_required' } };
    return e.set(body.active, {});   // no browsers choice from a remote caller: the engine uses the remembered choice or leaves them open
  });
  return api;
}

let running = null;
async function start({ userData, version, discoveryFolder }) {
  if (running) return running;
  const kit = require('../../vendor/hari-app-kit/packages/local-api-base');
  const api = build({ createLocalApi: kit.createLocalApi, dataDir: path.join(userData, 'local-api'), version, discoveryFolder });
  await api.start();
  running = api;
  return api;
}
async function stop() { if (running) { const r = running; running = null; await r.stop(); } }

module.exports = { build, start, stop };
