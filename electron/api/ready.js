// Built by Hari - MIT License
'use strict';
// GET /api/ready and POST /api/ready/fix: the "Is everything ready?" card and the Home pill (its "Reconnecting..." text shows
// when this route fails, which is why a 501 here made the pill look broken). Same row shape as the old PowerShell snippet:
//   { ok, generated, ageSec, summary:{total, ready, needFix, off, starting}, rows:[{ id, name, state, detail, info, fix }] }
// state: ready | starting | missing | off | error. fix.action: fix:<id> | launch:<id> | go:#<view>. Nothing is ever fixed on its own.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const platform = require('../platform');
const { cached } = require('./common');
const ollamaHost = require('./ollama-host');

// ep = { host, port } from ollama-host.js (the same place the Game Mode unload talks to); null = a remote host, refused: never connected to
const portOpen = (ep, ms = 300) => new Promise((resolve) => {
  if (!ep) return resolve(false);
  const s = net.connect({ port: ep.port, host: ep.host });
  const done = (v) => { s.destroy(); resolve(v); };
  s.setTimeout(ms, () => done(false)); s.once('connect', () => done(true)); s.once('error', () => done(false));
});

function ollamaExe(dev = platform.devDir(), env = process.env) {
  const c = [path.join(dev, 'AI', 'Ollama', 'Program', 'ollama.exe'), path.join(env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe')];
  return c.find((p) => fs.existsSync(p)) || null;
}

// pure: inputs gathered by gather(); this is what the tests drive
function assemble({ sensorsAgeSec = null, ollamaUp = false, ollamaInstalled = false, hariaiFound = false, hariaiDetail = '', gameMode = { installed: true, active: false }, now = new Date() }) {
  const rows = [];
  const add = (id, name, state, detail, info, fix) => rows.push({ id, name, state, detail, info, fix: fix || null });
  add('helper', 'Background part', 'ready', 'Running inside the app.', 'PC Manager reads your PC stats and runs the buttons itself. Nothing listens outside this PC.');
  const sinfo = 'The sensor collector writes temperatures, fan speeds and load every 2 seconds, only while PC Manager is open. Without it the stats pages show just CPU and RAM.';
  if (sensorsAgeSec != null && sensorsAgeSec <= 15) add('sensors', 'Sensors', 'ready', `Live readings, updated ${sensorsAgeSec} s ago.`, sinfo);
  else add('sensors', 'Sensors', 'off', 'No live readings right now.', sinfo, { label: 'Start sensors', action: 'fix:start-sensors' });
  const oinfo = 'Ollama runs the local AI model. It starts when you chat and is left off otherwise so games get the whole graphics card.';
  if (ollamaUp) add('ollama', 'Local AI engine', 'ready', 'Ollama is running.', oinfo);
  else if (ollamaInstalled) add('ollama', 'Local AI engine', 'off', 'Ollama is installed and asleep.', oinfo, { label: 'Start Ollama', action: 'fix:start-ollama' });
  else add('ollama', 'Local AI engine', 'missing', 'Ollama is not installed.', oinfo + ' To get it, download Ollama for free from ollama.com. Once it is installed, HariAI starts it for you whenever you chat.');
  const hinfo = 'HariAI is the separate assistant app (chat, voice, notes). It works together with PC Manager, for example it unloads the AI when a game starts.';
  if (hariaiFound) add('hariai', 'HariAI', 'ready', hariaiDetail || 'HariAI is running.', hinfo);
  else add('hariai', 'HariAI', 'off', 'HariAI is not running.', hinfo + ' Open HariAI, or install it from the Help page.');
  if (!gameMode.installed) add('gamemode', 'Game Mode', 'missing', 'Game Mode is not installed.', 'Game Mode closes the AI and browsers and pauses Windows extras while you play.');
  else add('gamemode', 'Game Mode', 'ready', gameMode.active ? 'Game Mode is on.' : 'Ready when you are.', 'Game Mode closes the AI and browsers and pauses Windows extras while you play. Launchers and chat apps stay.');
  const sum = { total: rows.length, ready: 0, needFix: 0, off: 0, starting: 0 };
  for (const r of rows) { if (r.state === 'ready') sum.ready++; else if (r.state === 'starting') sum.starting++; else if (r.state === 'off') sum.off++; else sum.needFix++; }
  return { ok: true, generated: now.toISOString().slice(0, 19), ageSec: 0, checking: false, summary: sum, rows };
}

let inputs = async () => {
  const gm = require('./gamemode').engine();
  const sensors = await platform.readSensors().catch(() => null);
  const kit = (() => { try { return require('../../vendor/hari-app-kit/packages/local-api-base'); } catch { return null; } })();
  const app = kit && kit.findApp('hariai');
  return {
    sensorsAgeSec: sensors && sensors.available !== false && sensors.ageSec != null ? sensors.ageSec : null,
    ollamaUp: await portOpen(ollamaHost.resolve()), ollamaInstalled: !!ollamaExe(),
    hariaiFound: !!app, hariaiDetail: app ? `HariAI ${app.appVersion || ''} is running.`.replace('  ', ' ') : '',
    gameMode: { installed: fs.existsSync(path.join(platform.payload(), 'GameMode', 'GameModeExtras.ps1')), active: !!(gm && gm.isActive()) },
  };
};
const setInputs = (f) => { inputs = f; };

const ready = () => cached('ready', 10000, async () => assemble(await inputs()));

let spawner = (file, args) => { const c = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true }); c.on('error', () => {}); c.unref(); };
const setSpawner = (f) => { spawner = f; };

// whitelist only; the request carries an id, never a command
function fix(id) {
  if (id === 'start-ollama') {
    const exe = ollamaExe();
    if (!exe) return { ok: false, message: 'Ollama is not installed.' };
    spawner(exe, ['serve']);
    return { ok: true, message: 'Starting Ollama...' };
  }
  if (id === 'start-sensors') {
    const r = platform.startCollector();
    return { ok: !!r.ok, message: r.ok ? 'Starting the sensors...' : (r.message || 'The sensors could not start.') };
  }
  return { ok: false, message: 'Unknown fix.', code: 400 };
}

module.exports = { ready, assemble, fix, setInputs, setSpawner, portOpen };
