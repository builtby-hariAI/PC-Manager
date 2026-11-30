// Built by Hari - MIT License
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');

let ctx = { userData: os.tmpdir(), appRoot: path.resolve(__dirname, '../../..'), resources: null };

function init(c) { ctx = { ...ctx, ...c }; }

// The legacy PowerShell payload (page, GameMode, telemetry scripts). Dev: repo checkout. Packaged: resources/payload (extraResources).
function payload() {
  const cands = [ctx.resources && path.join(ctx.resources, 'payload'), path.join(ctx.appRoot, 'installer', 'payload')].filter(Boolean);
  return cands.find((p) => fs.existsSync(path.join(p, 'StartHere'))) || cands[cands.length - 1];
}
const startHere = () => path.join(payload(), 'StartHere');
const appDir = () => path.join(startHere(), 'app');
const gameModeDir = () => path.join(payload(), 'GameMode');
const userData = () => ctx.userData;
const system32 = (...p) => path.join(process.env.WINDIR || 'C:/Windows', 'System32', ...p);
const devDir = () => process.env.PCM_DEV_DIR || path.join(os.homedir(), 'Developer');
const ownTelemetryDir = () => path.join(ctx.userData, 'telemetry');

// Where the telemetry collector's live.json may be, first match wins. An installed (elevated) collector beats ours.
function telemetryDirs() {
  return [
    process.env.PCM_TELEMETRY_DIR,
    path.join(process.env.ProgramData || 'C:/ProgramData', 'PCManager', 'telemetry'),   // the installed elevated collector writes here (admin-owned)
    path.join(os.homedir(), 'Developer', 'Start Here', 'app', 'telemetry'),
    ownTelemetryDir(),
  ].filter(Boolean);
}

module.exports = { init, payload, startHere, appDir, gameModeDir, userData, system32, telemetryDirs, ownTelemetryDir, devDir };
