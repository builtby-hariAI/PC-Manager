// Built by Hari - MIT License
'use strict';
const { app, BrowserWindow, protocol, shell, dialog, ipcMain, Menu } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const platform = require('./platform');
const settings = require('./settings');
const router = require('./api/router');
const page = require('./page');

const SCHEME = 'pcm';
const ORIGIN = `${SCHEME}://app`;
const TOKEN = crypto.randomBytes(16).toString('hex');   // per launch; the page gets it in a <meta>, every /api call must send it

// Why an in-process protocol instead of a 127.0.0.1 HTTP server: no TCP port at all (nothing else on the PC, or any
// browser tab, can reach the API), no port-collision or firewall prompt, and the page's fetch('/api/...') works unchanged.
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// RAM: no GPU-heavy extras, no background networking we do not use
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,MediaRouter,OptimizationHints,Translate');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=192');

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;

function payloadDir() {
  const cands = [path.join(process.resourcesPath || '', 'payload'), path.join(__dirname, '..', 'installer', 'payload')];
  return cands.find((p) => fs.existsSync(path.join(p, 'StartHere', 'index.html'))) || cands[1];
}

const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

function registerProtocol() {
  protocol.handle(SCHEME, async (req) => {
    const u = new URL(req.url);
    if (u.host !== 'app') return json(403, { ok: false, message: 'Forbidden' });
    if (u.pathname.startsWith('/api/')) {
      const bodyText = req.method === 'POST' ? await req.text() : '';
      const r = await router.route({ method: req.method, url: req.url, token: TOKEN, headerToken: req.headers.get('x-hg-token'), bodyText });
      return json(r.status, r.json);
    }
    if (u.pathname === '/' || u.pathname === '/index.html') {
      const html = page.build({ file: path.join(payloadDir(), 'StartHere', 'index.html'), token: TOKEN, version: app.getVersion(), showSplash: settings.showBuiltByHari() });
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': page.CSP, 'x-content-type-options': 'nosniff' } });
    }
    return json(404, { ok: false, message: 'Not found' });
  });
}

// sensors only while the window is visible (opt-in collector child is stopped when hidden or minimised)
function syncVisibility() {
  const visible = win && win.isVisible() && !win.isMinimized();
  if (visible && settings.load().ui['ui.sensorsCollector'] === true) platform.startCollector(); else platform.stopCollector();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 900, minHeight: 600, show: false, backgroundColor: '#0b0f14', title: 'PC Manager', autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
      devTools: !app.isPackaged, backgroundThrottling: true, spellcheck: false,
    },
  });
  win.once('ready-to-show', () => { win.show(); syncVisibility(); });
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

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  settings.init(app.getPath('userData'));
  platform.init({ userData: app.getPath('userData'), appRoot: path.join(__dirname, '..'), resources: process.resourcesPath });
  registerProtocol();
  ipcMain.handle('pcm:about', about);
  createWindow();
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
});

app.on('window-all-closed', () => { platform.stopCollector(); app.quit(); });
