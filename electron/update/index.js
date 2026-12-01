// Built by Hari - MIT License
'use strict';
// Wires the vendored kit updater into PC Manager: check on launch and daily, quiet download, "Update ready" badge,
// install on the next launch (autoInstallOnAppQuit), paused while Game Mode is on, Beta channel opt-in.
const fs = require('node:fs');
const path = require('node:path');
const { createUpdater, createFileLogger } = require('../../vendor/hari-app-kit/packages/updater/src');
const config = require('./config');
const gameMode = require('./game-mode');
const logs = require('./logs');

/**
 * start(opts) -> controller
 *   settings   { load(), onChange(fn) }            reads ui["ui.updateBeta"]
 *   userData   app data folder (logs go to <userData>/logs/updater.log)
 *   gameModeDir folder holding GameMode.ps1 (the flag file lives there)
 *   onState    (state) => void                      called on every change; the window badge listens
 *   env        process.env (tests pass their own)
 *   autoUpdater / createUpdater   inject fakes (tests)
 *   pollMs     Game Mode flag poll interval
 */
function start(opts) {
  const env = opts.env || process.env;
  const logDir = path.join(opts.userData, 'logs');
  logs.cleanOldLogs(logDir);
  const logFile = path.join(logDir, 'updater.log');
  // An explicit saved choice (true/false) wins; with no choice a pre-release build (version has a '-') follows Beta, a stable build follows Stable.
  const betaOn = () => { const v = opts.settings.load().ui[config.BETA_KEY]; return typeof v === 'boolean' ? v : String(opts.version || '').includes('-'); };

  const state = { ready: null, available: null, checking: false, beta: betaOn(), channel: betaOn() ? 'beta' : 'latest', paused: false, lastCheck: null, error: null, devFeed: null };
  const emit = () => { try { if (opts.onState) opts.onState({ ...state }); } catch { /* UI gone */ } };

  let au = opts.autoUpdater;
  const feed = config.devFeedUrl(env);
  if (!au && feed) {   // local fake-release test only (see config.devFeedUrl)
    au = require('electron-updater').autoUpdater;
    au.setFeedURL({ provider: 'generic', url: feed });
    state.devFeed = feed;
    if (env.PCM_DEV_FAKE_INSTALL === '1') {   // fake-release test: record what the installer WOULD run instead of running it (loopback feed only)
      au.doInstall = (o) => { fs.writeFileSync(path.join(opts.userData, 'fake-install.json'), JSON.stringify({ installerPath: au.installerPath, version: state.ready, silent: o.isSilent, at: new Date().toISOString() })); return true; };
    }
  }
  if (!au && !opts.createUpdater) {   // same instance the kit would build for owner/repo, built here so install-on-quit can be switched off
    const eu = require('electron-updater');
    au = new eu.NsisUpdater({ provider: 'github', owner: config.OWNER, repo: config.REPO });
  }
  createFileLogger(logFile).info('PC Manager', opts.version || '?', 'started; channel', state.channel);
  const publicKey = opts.publicKey !== undefined ? opts.publicKey : config.PUBLIC_KEY;
  if (!publicKey && !feed) {   // no signing key yet: updates stay OFF (the kit fails closed without one)
    state.disabled = 'no update-signing key yet';
    createFileLogger(logFile).info('updates are off:', state.disabled, '(paste the public key into electron/update/config.js)');
    return { kit: null, state: () => ({ ...state }), checkNow: () => Promise.resolve(false), installNow: () => false, stop() {} };
  }
  const kit = (opts.createUpdater || createUpdater)({
    owner: config.OWNER, repo: config.REPO, beta: state.beta, logFile, intervalMs: config.DAILY_MS, autoUpdater: au,
    publicKey, currentVersion: opts.version, keysFile: path.join(opts.userData, 'update-keys.json'), insecureAllowUnsigned: !!feed,   // unsigned ONLY for the loopback dev feed (PCM_DEV=1 + http://127.0.0.1): the fake-release test; a real install never has a feed
  });

  // Install only when the user presses "Install now" (kit.installNow) unless auto-install is allowed (config.js). The kit turns install-on-quit
  // on at creation and on every un-pause, so both are overridden.
  const allowAuto = config.autoInstall(env, feed);
  if (au && !allowAuto) {
    au.autoInstallOnAppQuit = false;
    const sp = kit.setPaused;
    kit.setPaused = (v) => { sp(v); au.autoInstallOnAppQuit = false; };
  }
  state.autoInstall = allowAuto;
  kit.on('checking', () => { state.checking = true; emit(); });
  kit.on('update-available', (i) => { state.available = (i && i.version) || true; emit(); });
  kit.on('up-to-date', () => { state.checking = false; state.lastCheck = new Date().toISOString(); state.error = null; emit(); });
  kit.on('update-ready', (i) => {
    state.checking = false; state.ready = i.version; state.lastCheck = new Date().toISOString(); emit();
    try { require('../notify').updateReady(i.version); } catch { /* notifier not ready (tests) */ }   // "Update ready" toast, held back while a game runs
  });
  kit.on('error', (e) => { state.checking = false; state.error = String((e && e.message) || e).slice(0, 200); emit(); });

  const flag = gameMode.flagPath(opts.gameModeDir);
  const applyPause = (on) => { state.paused = on; kit.setPaused(on); if (au && !allowAuto) au.autoInstallOnAppQuit = false; emit(); };
  const gmOn = () => gameMode.isOn(flag) || !!(opts.isGameModeOn && opts.isGameModeOn());   // legacy flag OR the new in-process engine
  const watcher = gameMode.watch(gmOn, applyPause, opts.pollMs || 15000);
  if (watcher.isOn()) { state.paused = true; kit.setPaused(true); }
  if (au && !allowAuto) au.autoInstallOnAppQuit = false;

  // Beta opt-in follows the setting
  opts.settings.onChange(() => {
    const b = betaOn();
    if (b !== state.beta) { state.beta = b; kit.setBeta(b); state.channel = kit.getChannel(); emit(); }
  });

  if (!env.PCM_NO_UPDATE_CHECK) kit.start();   // PCM_NO_UPDATE_CHECK=1: no network at all (RAM gate, offline tests)
  return {
    kit, state: () => ({ ...state }),
    checkNow: () => (env.PCM_NO_UPDATE_CHECK ? Promise.resolve(false) : kit.check()),
    installNow: () => kit.installNow(),
    stop: () => { watcher.stop(); kit.stop(); },
  };
}

module.exports = { start, ...config };
