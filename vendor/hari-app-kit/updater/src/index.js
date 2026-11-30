// Built by Hari - MIT License
'use strict';
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { createFileLogger } = require('./logger');

const SIX_HOURS = 6 * 60 * 60 * 1000;

/**
 * @typedef {Object} UpdaterOptions
 * @property {string} [owner]        GitHub owner of the release repo (needed for add-ons / a second instance).
 * @property {string} [repo]         GitHub repo name. Omit to use the app's own electron-builder publish config.
 * @property {boolean} [beta]        Start on the Beta channel (a saved setting overrides it).
 * @property {string} [settingsFile] JSON file used to remember the beta opt-in.
 * @property {string} [logFile]      Rotating log file path. No file logging when omitted.
 * @property {number} [intervalMs]   Re-check interval, default 6 hours.
 * @property {Object} [autoUpdater]  Inject an electron-updater instance (tests).
 * @property {Object} [logger]       Custom logger with info/warn/error.
 */

/** Build the electron-updater instance. A repo gets its own instance (add-ons); otherwise the shared singleton. */
function defaultFactory({ owner, repo }) {
  const eu = require('electron-updater');
  if (!repo) return eu.autoUpdater;
  const options = { provider: 'github', owner, repo };
  if (process.platform === 'win32') return new eu.NsisUpdater(options);
  if (process.platform === 'darwin') return new eu.MacUpdater(options);
  return new eu.AppImageUpdater(options);
}

/**
 * Create an updater. Quiet by design: downloads in the background, announces
 * 'update-ready', installs on the next app launch, never interrupts the user.
 * Events: 'checking', 'update-available', 'up-to-date', 'update-ready' ({version}), 'error' (Error).
 * @param {UpdaterOptions} [options]
 */
function createUpdater(options = {}) {
  const emitter = new EventEmitter();
  const intervalMs = options.intervalMs ?? SIX_HOURS;
  const log = options.logger
    || (options.logFile ? createFileLogger(options.logFile) : { info() {}, warn() {}, error() {} });
  const au = options.autoUpdater || defaultFactory(options);

  let beta = !!options.beta;
  if (options.settingsFile) {
    try { beta = !!JSON.parse(fs.readFileSync(options.settingsFile, 'utf8')).beta; } catch { /* first run */ }
  }
  let paused = false;
  let checking = false;
  let timer = null;
  let readyVersion = null;
  let deferredCheck = false;

  function applyChannel() {
    au.channel = beta ? 'beta' : 'latest';
    au.allowPrerelease = beta;
  }

  au.logger = log;
  au.autoDownload = true;
  au.autoInstallOnAppQuit = true; // installs when the app closes, so the new version is there on next launch
  au.allowDowngrade = false;
  applyChannel();

  au.on('checking-for-update', () => emitter.emit('checking'));
  au.on('update-available', (i) => {
    log.info('update available', i && i.version);
    emitter.emit('update-available', { version: i && i.version });
  });
  au.on('update-not-available', () => emitter.emit('up-to-date'));
  au.on('error', (e) => { log.error('updater error', e); emitter.emit('error', e); });
  au.on('update-downloaded', (i) => {
    readyVersion = (i && i.version) || null;
    log.info('update downloaded', readyVersion);
    emitter.emit('update-ready', { version: readyVersion });
  });

  /** Check now (no-op while paused or already checking). Resolves to true if a check ran. */
  async function check() {
    if (paused) { deferredCheck = true; log.info('check skipped: paused'); return false; }
    if (checking) return false;
    checking = true;
    try {
      await au.checkForUpdates();
      return true;
    } catch (e) {
      log.error('check failed', e);
      emitter.emit('error', e);
      return false;
    } finally {
      checking = false;
    }
  }

  /** Check on launch, then every `intervalMs`. */
  function start() {
    if (timer) return;
    check();
    timer = setInterval(check, intervalMs);
    if (timer.unref) timer.unref();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  /** Game Mode hook: while paused there is no new download and no install. */
  function setPaused(value) {
    paused = !!value;
    au.autoInstallOnAppQuit = !paused;
    log.info('paused', paused);
    if (!paused && deferredCheck) { deferredCheck = false; check(); }
  }

  /** Opt in/out of Beta. Persists to settingsFile if given, then re-checks. */
  function setBeta(value) {
    beta = !!value;
    applyChannel();
    if (options.settingsFile) {
      try { fs.writeFileSync(options.settingsFile, JSON.stringify({ beta })); } catch (e) { log.warn('settings not saved', e); }
    }
    log.info('channel', au.channel);
    check();
  }

  /** Optional "Restart to update" button. Refused while paused. The normal path is the next launch. */
  function installNow() {
    if (paused || !readyVersion) return false;
    au.quitAndInstall(false, true);
    return true;
  }

  return {
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
    start, stop, check, setPaused, setBeta, installNow,
    isPaused: () => paused,
    getChannel: () => au.channel,
    getReadyVersion: () => readyVersion,
  };
}

module.exports = { createUpdater, createFileLogger, SIX_HOURS };
