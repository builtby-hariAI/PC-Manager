// Built by Hari - MIT License
'use strict';
const { app, BrowserWindow, protocol, shell, dialog, ipcMain, Menu, Tray, nativeImage } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

if (process.platform !== 'win32') {   // the Mac app is native Swift now; this shell is Windows only
  app.whenReady().then(() => { dialog.showErrorBox('PC Manager', 'This build is for Windows. On a Mac, use the native PC Manager app.'); app.quit(); });
  return;
}
const platform = require('./platform');
const cleanup = require('./api/cleanup');
const settings = require('./settings');
const router = require('./api/router');
const page = require('./page');
const updates = require('./update');
const updateBadge = require('./update/badge');
const logs = require('./update/logs');
const firstrun = require('./firstrun');
const firstrunWindow = require('./firstrun/confirm');

const SCHEME = 'pcm';
const ORIGIN = `${SCHEME}://app`;
const TOKEN = crypto.randomBytes(16).toString('hex');   // per launch; the page gets it in a <meta>, every /api call must send it

// Why an in-process protocol instead of a 127.0.0.1 HTTP server: no TCP port at all (nothing else on the PC, or any
// browser tab, can reach the API), no port-collision or firewall prompt, and the page's fetch('/api/...') works unchanged.
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// RAM: no GPU-heavy extras, no background networking we do not use
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,MediaRouter,OptimizationHints,Translate');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=192');
// Software rendering: measured on this PC, it cuts private memory by about 100 MB (window open 167 vs 266 MB, tray 104 vs 208 MB) because the
// GPU process stays tiny. The dashboard is charts and cards, not 3D. PCM_GPU=on turns hardware acceleration back on.
if (process.env.PCM_GPU !== 'on') app.disableHardwareAcceleration();

// Test/dev hook: a separate data folder (RAM gate, fake-release test) so a run never touches the real settings or first-run state.
if (process.env.PCM_USER_DATA) app.setPath('userData', path.resolve(process.env.PCM_USER_DATA));

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;
let updater = null;
let badge = null;

function payloadDir() {
  const cands = [path.join(process.resourcesPath || '', 'payload'), path.join(__dirname, '..', 'installer', 'payload')];
  return cands.find((p) => fs.existsSync(path.join(p, 'StartHere', 'index.html'))) || cands[1];
}

const THEME_FILES = /^\/theme\/(?:pcm-theme\.css|fonts\/inter-latin-(?:400|500|600|700)\.woff2)$/;
const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

function registerProtocol() {
  protocol.handle(SCHEME, async (req) => {
    const u = new URL(req.url);
    if (u.host !== 'app') return json(403, { ok: false, message: 'Forbidden' });
    if (u.pathname.startsWith('/api/')) {
      const bodyText = req.method === 'POST' ? await req.text() : '';
      const r = await router.route({ method: req.method, url: req.url, token: TOKEN, headerToken: req.headers.get('x-hg-token'), bodyText });
      if (r.raw) return new Response(r.raw, { status: r.status, headers: { 'content-type': r.type, 'cache-control': 'max-age=3600', 'x-content-type-options': 'nosniff' } });
      return json(r.status, r.json);
    }
    const t = THEME_FILES.exec(u.pathname);   // Hari Signature theme: one stylesheet + bundled Inter (no network fonts)
    if (t) {
      try { return new Response(fs.readFileSync(path.join(__dirname, u.pathname)), { status: 200, headers: { 'content-type': u.pathname.endsWith('.woff2') ? 'font/woff2' : 'text/css; charset=utf-8', 'cache-control': 'max-age=3600', 'x-content-type-options': 'nosniff' } }); } catch { return json(404, { ok: false, message: 'Not found' }); }
    }
    if (u.pathname === '/' || u.pathname === '/index.html') {
      const html = page.build({ file: path.join(payloadDir(), 'StartHere', 'index.html'), token: TOKEN, version: app.getVersion(), showSplash: settings.showBuiltByHari() });
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': page.CSP, 'x-content-type-options': 'nosniff' } });
    }
    return json(404, { ok: false, message: 'Not found' });
  });
}

// Sensors only while the window exists and is visible (the collector is started on demand and stopped when hidden/closed).
// "Tray mode" is a setting (ui["ui.trayMode"], default OFF = closing the window quits the app). When ON, closing the window
// DESTROYS it (its renderer process goes away, no hidden page keeps running) and a tray icon stays; clicking it opens a fresh window.
const trayOn = () => settings.load().ui['ui.trayMode'] === true;
function syncVisibility() {
  const visible = win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  const want = visible && (settings.load().ui['ui.sensorsCollector'] === true || platform.hasCollectorTask());
  if (want) platform.startCollector(); else platform.stopCollector();
}

let tray = null;
function syncTray() {
  if (trayOn() && !tray) {
    let img = nativeImage.createFromPath(path.join(platform.appDir(), 'icons', 'PCManager-gift-256.png'));
    if (!img.isEmpty()) img = img.resize({ width: 16, height: 16 });
    tray = new Tray(img);
    tray.setToolTip('PC Manager');
    tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open PC Manager', click: showWindow }, { type: 'separator' }, { label: 'Quit', click: () => app.quit() }]));
    tray.on('click', showWindow);
  } else if (!trayOn() && tray) { tray.destroy(); tray = null; if (!win) app.quit(); }
}

function showWindow() {
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } else createWindow();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 900, minHeight: 600, show: false, backgroundColor: '#181c3c', title: 'PC Manager', autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
      devTools: !app.isPackaged, backgroundThrottling: true, spellcheck: false,
    },
  });
  win.once('ready-to-show', () => { win.show(); syncVisibility(); });
  win.webContents.on('did-finish-load', () => { if (badge) badge.inject(win); });
  for (const ev of ['show', 'hide', 'minimize', 'restore']) win.on(ev, syncVisibility);
  win.on('closed', () => { win = null; platform.stopCollector(); });
  // the window shows only our page; everything else goes to the default browser (https only) or is refused
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN + '/')) { e.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  win.loadURL(ORIGIN + '/');
}

function about() {
  dialog.showMessageBox(win, {
    type: 'info', title: 'About PC Manager', message: `PC Manager ${app.getVersion()}`,
    detail: 'Built by Hari\nMIT License\nhttps://github.com/builtby-hariAI/PC-Manager', buttons: ['OK'],
  });
}

// First launch: an old Hari's Gift install is found, confirmed on screen, imported and retired (one admin prompt). Later launches: one file read.
async function runFirstRun() {
  if (process.env.PCM_SKIP_FIRSTRUN === '1') return;
  const r = await firstrun.run({
    userData: app.getPath('userData'), env: require('../migrate').realEnv(),
    confirm: (view) => firstrunWindow.ask(view, { BrowserWindow, ipcMain, parent: null }),
    log: (m) => console.log('[firstrun]', m),
  });
  console.log('[firstrun]', r.status);
}

// Quiet updates: check on launch and daily, download in the background, install on the next launch, paused while Game Mode is on.
function startUpdates() {
  if (!app.isPackaged && process.env.PCM_DEV !== '1') return;   // running from source: nothing to update
  badge = updateBadge.register({
    api: { state: () => (updater ? updater.state() : {}), installNow: () => (updater ? updater.installNow() : false) },
    settings, getWin: () => win, origin: ORIGIN, betaKey: updates.BETA_KEY,
  });
  updater = updates.start({ settings, version: app.getVersion(), userData: app.getPath('userData'), gameModeDir: path.join(platform.payload(), 'GameMode'), onState: (s) => badge.push(s) });
  const daily = setInterval(() => logs.cleanOldLogs(path.join(app.getPath('userData'), 'logs')), 24 * 60 * 60 * 1000);
  daily.unref();
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  settings.init(app.getPath('userData'));
  platform.init({ userData: app.getPath('userData'), appRoot: path.join(__dirname, '..'), resources: process.resourcesPath });
  registerProtocol();
  ipcMain.handle('pcm:about', about);
  // emptying the Recycle Bin always asks first, in a native dialog the page cannot click
  cleanup.setConfirm(async ({ title, detail, ok }) => (await dialog.showMessageBox(win && !win.isDestroyed() ? win : null, { type: 'warning', title, message: title, detail, buttons: [ok, 'Cancel'], defaultId: 1, cancelId: 1, noLink: true })).response === 0);
  settings.onChange(syncTray);
  try { await runFirstRun(); } catch (e) { console.error('first run:', e && e.message); }   // never blocks the app
  createWindow();
  syncTray();
  app.on('second-instance', showWindow);
  startUpdates();
});

// default: closing the window quits. Tray mode: the window is gone (renderer destroyed) but the app and its tray icon stay.
app.on('window-all-closed', () => { platform.stopCollector(); if (!trayOn()) app.quit(); });
app.on('before-quit', () => platform.stopCollector());
