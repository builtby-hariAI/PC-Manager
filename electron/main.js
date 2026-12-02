// Built by Hari - MIT License
'use strict';
const { app, BrowserWindow, protocol, shell, dialog, ipcMain, Menu, Tray, nativeImage, Notification, nativeTheme } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

if (process.platform !== 'win32') {   // the Mac app is native Swift now; this shell is Windows only
  app.whenReady().then(() => { dialog.showErrorBox('PC Manager', 'This build is for Windows. On a Mac, use the native PC Manager app.'); app.quit(); });
  return;
}
// Modules only needed late (updater, local API, sharing, about box, welcome) load on first use: a Proxy that requires on first property access.
const lazy = (file) => { let m = null; return new Proxy({}, { get: (_t, k) => (m || (m = require(file)))[k] }); };
const platform = require('./platform');
const cleanup = require('./api/cleanup');
const settings = require('./settings');
const router = require('./api/router');
const page = require('./page');
const updates = lazy('./update');
const updateBadge = lazy('./update/badge');
const logs = lazy('./update/logs');
const licenses = lazy('./licenses');
const firstrun = require('./firstrun');
const firstrunWindow = lazy('./firstrun/confirm');
const home = require('./home/home');
const chrome = require('./chrome');
const welcome = lazy('./welcome');
const setupbyhari = require('./api/setupbyhari');
const gamemode = require('./api/gamemode');
const localapi = lazy('./api/localapi');
const stats = require('./api/stats');
const telemetry = lazy('./api/telemetry');
const notify = require('./notify');
const shareStats = lazy('./share');

// https only, no embedded credentials, a real DNS name (no IP literal, localhost or single-label name), a sane length (security review 5, L8)
function safeExternal(u) {
  try {
    const x = new URL(String(u));
    return String(u).length <= 2048 && x.protocol === 'https:' && !x.username && !x.password && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(x.hostname) && !/^[0-9.]+$/.test(x.hostname) && !/\.(local|localhost|internal|lan)$/i.test(x.hostname);
  } catch { return false; }
}
const SCHEME = 'pcm';
const ORIGIN = `${SCHEME}://app`;
const TOKEN = crypto.randomBytes(16).toString('hex');   // per launch; the page gets it in a <meta>, every /api call must send it

// Why an in-process protocol instead of a 127.0.0.1 HTTP server: no TCP port at all (nothing else on the PC, or any
// browser tab, can reach the API), no port-collision or firewall prompt, and the page's fetch('/api/...') works unchanged.
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// RAM: no GPU-heavy extras, no background networking we do not use
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,MediaRouter,OptimizationHints,Translate');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=192 --max-semi-space-size=1');
// Software rendering: measured on this PC, it cuts private memory by about 100 MB (window open 167 vs 266 MB, tray 104 vs 208 MB) because the
// GPU process stays tiny. The dashboard is charts and cards, not 3D. PCM_GPU=on turns hardware acceleration back on.
if (process.env.PCM_GPU !== 'on') app.disableHardwareAcceleration();

// Test/dev hook: a separate data folder (RAM gate, fake-release test) so a run never touches the real settings or first-run state.
if (process.env.PCM_USER_DATA) app.setPath('userData', path.resolve(process.env.PCM_USER_DATA));
// Toasts: the installed shortcuts carry this AppUserModelID (scripts/nsis/pcm-shortcuts.nsh, appId in electron-builder.yml). Without it the
// toasts were posted under Electron's generic id. The portable build has no shortcut, so it keeps the default.
if (app.isPackaged && !process.env.PORTABLE_EXECUTABLE_DIR) app.setAppUserModelId('com.builtbyhari.pcmanager');

// `--setup-sensors`: run the trusted sensor set-up (one Windows prompt) with no window, print the result, exit 0 / 1223 (declined) / 1 (error). The USB launcher uses it.
// It does not take the single-instance lock, so it also works while the app is open.
const SETUP_SENSORS = require('./setup-sensors').hasSwitch(process.argv);
if (!SETUP_SENSORS && !app.requestSingleInstanceLock()) { app.quit(); }

let win = null;
let updater = null;
let badge = null;

function payloadDir() {
  const cands = [path.join(process.resourcesPath || '', 'payload'), path.join(__dirname, '..', 'installer', 'payload')];
  return cands.find((p) => fs.existsSync(path.join(p, 'StartHere', 'index.html'))) || cands[1];
}

const THEME_FILES = /^\/theme\/(?:(?:pcm-theme|tokens|components)\.css|fonts\/inter-latin-wght-normal\.woff2)$/;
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
    const c = chrome.serve(u.pathname);   // the top bar every page shares: chrome.css, windowbar.js, the small app icon
    if (c) return new Response(c.body, { status: c.status, headers: { 'content-type': c.type, 'cache-control': 'max-age=3600', 'x-content-type-options': 'nosniff' } });
    if (u.pathname === '/licenses') {   // About > Licenses (its own small window, scripts off)
      const l = licenses.serve(u.pathname, { resources: process.resourcesPath, appRoot: path.join(__dirname, '..'), theme: chrome.resolveTheme(themeChoice(), nativeTheme.shouldUseDarkColors) });
      return new Response(l.body, { status: l.status, headers: { 'content-type': l.type, 'cache-control': 'no-store', 'content-security-policy': l.csp, 'x-content-type-options': 'nosniff' } });
    }
    const t = THEME_FILES.exec(u.pathname);   // Hari Signature theme: one stylesheet + bundled Inter (no network fonts)
    if (t) {
      try { return new Response(fs.readFileSync(path.join(__dirname, u.pathname)), { status: 200, headers: { 'content-type': u.pathname.endsWith('.woff2') ? 'font/woff2' : 'text/css; charset=utf-8', 'cache-control': 'max-age=3600', 'x-content-type-options': 'nosniff' } }); } catch { return json(404, { ok: false, message: 'Not found' }); }
    }
    if (u.pathname === '/welcome' || u.pathname.startsWith('/welcome/')) {   // first-run welcome (kit UI firstrun module)
      const w = welcome.serve(u.pathname, { token: TOKEN, note: setupbyhari.note, prefill: () => require('./api/username').welcomeName() });
      if (!w) return json(404, { ok: false, message: 'Not found' });
      const headers = { 'content-type': w.type, 'cache-control': w.noStore ? 'no-store' : 'max-age=3600', 'x-content-type-options': 'nosniff' };
      if (w.csp) headers['content-security-policy'] = w.csp;
      return new Response(w.body, { status: w.status, headers });
    }
    if (u.pathname === '/home' || u.pathname.startsWith('/home/')) {   // compact home view (the window's default page)
      const h = home.serve(u.pathname, { token: TOKEN, version: app.getVersion() });
      if (!h) return json(404, { ok: false, message: 'Not found' });
      const headers = { 'content-type': h.type, 'cache-control': h.noStore ? 'no-store' : 'max-age=3600', 'x-content-type-options': 'nosniff' };
      if (h.csp) headers['content-security-policy'] = h.csp;
      return new Response(h.body, { status: h.status, headers });
    }
    if (u.pathname === '/' || u.pathname === '/index.html') {
      const html = page.build({ file: path.join(payloadDir(), 'StartHere', 'index.html'), token: TOKEN, version: app.getVersion(), isGameModeOn: () => { const e = gamemode.engine(); return !!(e && e.status && e.status().active); }, showSplash: settings.showBuiltByHari() });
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
    const img = nativeImage.createFromPath(chrome.trayIconPath());   // the app icon drawn for 16 px (the *Template PNGs in assets/brand are for the Mac menu bar)
    tray = new Tray(img);
    tray.setToolTip('PC Manager');
    tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open PC Manager', click: showWindow }, { type: 'separator' }, { label: 'Quit', click: () => app.quit() }]));
    tray.on('click', showWindow);
  } else if (!trayOn() && tray) { tray.destroy(); tray = null; if (!win) app.quit(); }
}

function showWindow() {
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } else createWindow();
}

// First launch (after the migration confirmation): the welcome opens in the window instead of the home view, once. It sets ui["ui.firstRunDone"].
let welcomePending = false;
function createWindow() {
  welcomePending = welcome.needsWelcome(settings.load());
  // No Windows title bar and no frame: the page draws the top bar (drag region + window buttons). See electron/chrome.js.
  win = new BrowserWindow({
    ...chrome.windowOptions({ theme: themeChoice(), systemDark: nativeTheme.shouldUseDarkColors }), ...(welcomePending ? WELCOME : startFull() ? FULL : COMPACT), center: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
      devTools: !app.isPackaged, backgroundThrottling: true, spellcheck: false,
    },
  });
  const w = win;
  w.once('ready-to-show', () => { w.show(); syncVisibility(); });   // shown only when painted, in the page colour: no dark or white flash
  chrome.watchWindow(w, (ch, state) => { if (!w.isDestroyed()) w.webContents.send(ch, state); });
  win.webContents.on('did-finish-load', () => { if (badge) badge.inject(win); });
  for (const ev of ['show', 'hide', 'minimize', 'restore']) win.on(ev, syncVisibility);
  win.on('closed', () => { win = null; platform.stopCollector(); });
  // the window shows only our page; everything else goes to the default browser (https only) or is refused
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN + '/')) { e.preventDefault(); if (safeExternal(url)) shell.openExternal(url); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (safeExternal(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  win.loadURL(ORIGIN + (welcomePending ? '/welcome' : startFull() ? '/' : '/home'));
}

// 1.0: the window opens to the full dashboard; the compact view is one click away. The last choice is remembered (ui["ui.startView"] = 'full' | 'compact').
const FULL = chrome.SIZES.full;
const COMPACT = chrome.SIZES.compact;
const WELCOME = chrome.SIZES.welcome;
// The theme the page last reported ('light' | 'dark' | 'system'): the window is filled with that page colour before the page paints.
const themeChoice = () => chrome.cleanTheme(settings.load().ui[chrome.THEME_KEY]);
const syncWindowColours = () => { try { if (nativeTheme.themeSource !== themeChoice()) nativeTheme.themeSource = themeChoice(); } catch { /* keep going */ }
   for (const w of BrowserWindow.getAllWindows()) chrome.syncBackground(w, themeChoice(), nativeTheme.shouldUseDarkColors); };
// switching between the full dashboard, the compact view and the tour: one invisible transition (electron/view-switch.js), never a re-layout or a blank flash
const views = require('./view-switch').create({
  getWin: () => win,
  reducedMotion: () => { try { return !!require('electron').systemPreferences.getAnimationSettings().prefersReducedMotion; } catch { return false; } },
  syncBackground: (w) => chrome.syncBackground(w, themeChoice(), nativeTheme.shouldUseDarkColors),
});
ipcMain.on('pcm:painted', (e) => views.onPainted(e.sender));   // the preload: the new page has drawn its first frames
const startFull = () => settings.load().ui['ui.startView'] !== 'compact';
function switchView(full, hash) {
  if (!win || win.isDestroyed()) return false;
  if (views.busy()) return true;   // a switch is already running: a second click is ignored (and the page must not navigate on its own)
  try { settings.patch({ ui: { 'ui.startView': full ? 'full' : 'compact' } }); } catch { /* the choice is only a convenience */ }
  views.switchTo(ORIGIN + (full ? '/' : '/home') + (full && /^#[a-z0-9-]{1,30}$/.test(hash || '') ? hash : ''), full ? FULL : COMPACT).catch(() => {});
  return true;
}

// Game Mode engine, kit local API (stats / Game Mode / game detect for HariAI) and notifications.
const uiSet = (patch) => settings.patch({ ui: patch });
let shareSvc = null;
function startServices() {
  try { platform.reapCollectorOrphan(); } catch { /* best effort */ }   // end a sensor task a crashed/killed run left behind
  require('./api/gamedetect').setCacheDir(app.getPath('userData'));   // event-driven fullscreen/game detection: helper compiled once into <userData>/bin
  gamemode.init({
    userData: app.getPath('userData'), payload: platform.payload(), settings: { get: () => settings.load().ui, set: uiSet },
    onChange: () => notify.get() && notify.get().flushUpdate(),
    // asked once, with the list; "Remember my choice" is the checkbox. Native dialog: page code cannot click it.
    confirmBrowsers: async ({ browsers }) => {
      const list = browsers.map((b) => `${b.label} (${b.count} process${b.count === 1 ? '' : 'es'})`).join('\n');
      const r = await dialog.showMessageBox(win && !win.isDestroyed() ? win : null, {
        type: 'question', title: 'Game Mode', message: 'Close your browsers for Game Mode?', detail: `These are open now:\n\n${list}\n\nThey are closed politely, so they can bring your tabs back. Launchers and chat apps stay open.`,
        buttons: ['Close them', 'Leave them open'], defaultId: 0, cancelId: 1, noLink: true, checkboxLabel: 'Remember my choice', checkboxChecked: false,
      });
      return { close: r.response === 0, remember: r.checkboxChecked };
    },
  });
  if (settings.load().ui['ui.localApi'] !== false) setTimeout(() => localapi.start({ userData: app.getPath('userData'), version: app.getVersion() }).catch(() => {}), 8000);   // after first paint; no API, no problem: the app still works
  // The app is the ONLY toast owner (the collector just records). notify.js decides what may show; toast.js replaces instead of stacking.
  const toaster = require('./notify/toast').createToaster({ Notification, icon: nativeImage.createFromPath(chrome.pngPath(256)) });
  const n = notify.create({
    settings: () => settings.load(),
    store: notify.fileStore(path.join(app.getPath('userData'), 'notify-state.json')),
    notify: (x) => { try { toaster.show(x); } catch { /* no toast */ } },
    isGaming: () => !!(gamemode.engine() && gamemode.engine().isActive()),
    isQuiet: () => require('./api/gamedetect').notificationState(),   // Focus Assist quiet time, presentation, full screen, locked
    getReading: async () => {
      const visible = win && !win.isDestroyed() && win.isVisible();
      const s = await stats.stats();
      if (!visible && s.source === 'basic') return null;   // hidden in the tray and no collector: do not spend anything on guessing
      let crashes = []; try { crashes = telemetry.crashes(new URLSearchParams()).crashes; } catch { /* none */ }
      return { cpuTempC: s.cpu.tempC, gpuTempC: s.gpu && s.gpu.tempC, drives: s.drives, crashes };
    },
  });
  notify.set(n); n.start();
  // opt-in "share live stats with my devices (Tailscale only)": off by default; runs only while the app is open
  const sh = shareStats.create({ settings, getSensors: () => platform.readSensors(), getStatus: () => platform.systemStatus(), getGame: () => require('./api/gamedetect').detectNamed() });
  shareSvc = sh; sh.sync(); settings.onChange(() => sh.sync());
}

// About is an in-app card (electron/chrome/about.js); this only tells it the version. Licenses still opens its own small window.
function about() { return { version: app.getVersion(), license: 'MIT', url: 'https://github.com/builtby-hariAI/PC-Manager' }; }
function openLicenses() { licenses.open({ BrowserWindow, parent: win && !win.isDestroyed() ? win : null, origin: ORIGIN, chrome: chrome.windowOptions({ theme: themeChoice(), systemDark: nativeTheme.shouldUseDarkColors, title: 'Licenses' }) }); return true; }

// First launch: an old Hari's Gift install is found, confirmed on screen, imported and retired (one admin prompt). Later launches: one file read.
async function runFirstRun() {
  if (process.env.PCM_SKIP_FIRSTRUN === '1') return;
  const r = await firstrun.run({
    userData: app.getPath('userData'), env: require('../migrate').realEnv(),
    confirm: (view) => firstrunWindow.ask(view, { BrowserWindow, ipcMain, parent: null, chrome: chrome.windowOptions({ theme: themeChoice(), systemDark: nativeTheme.shouldUseDarkColors, title: 'PC Manager setup', fixed: true }) }),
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
  const sweep = () => logs.cleanAll({ userData: app.getPath('userData'), payload: platform.payload() });   // 30 days, every log folder
  sweep();
  const daily = setInterval(sweep, 24 * 60 * 60 * 1000);
  daily.unref();
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  platform.init({ userData: app.getPath('userData'), appRoot: path.join(__dirname, '..'), resources: process.resourcesPath });
  if (SETUP_SENSORS) {
    // setup mode touches nothing of the app's own: no settings.json (a fresh profile must still get the welcome), no window. The trusted store finds the packaged payload itself.
    const ss = require('./setup-sensors');
    require('./api/trusted-store').defaultStore(path.join(platform.payload(), 'GameMode'));
    const code = await ss.run({ svc: require('./api/sensor-setup').defaults(), print: (l) => { try { process.stdout.write(String(l) + '\n'); } catch { /* no console */ } } });
    // never leave the elevated collector running, UNLESS the app is open: then the collector is that app's (it starts/ends it with its window)
    if (!require('./instance-marker').otherRunning({ userData: app.getPath('userData') })) {
      try { platform.stopCollector({ sync: true }); platform.reapCollectorOrphan(); } catch { /* nothing left running */ }
    }
    app.exit(code);
    return;
  }
  require('./instance-marker').write(app.getPath('userData'), process.pid);   // tells a `--setup-sensors` run that this window instance owns the collector
  app.on('will-quit', () => require('./instance-marker').clear(app.getPath('userData'), process.pid));
  settings.init(app.getPath('userData'));
  try { settings.migrateTheme(); } catch { /* only a convenience */ }
  nativeTheme.themeSource = themeChoice();   // light / dark / system from the saved choice, so every page's prefers-color-scheme matches before it paints
  welcome.markFresh(settings);   // a brand-new install sees the one-screen welcome once; an existing install never does
  registerProtocol();
  // window buttons (each page acts on its own window only) and the page's theme choice (the window colour follows it)
  chrome.registerIpc({ ipcMain, BrowserWindow, onTheme: (choice) => {
    if (settings.load().ui[chrome.THEME_KEY] !== choice && !(choice === 'system' && settings.load().ui[chrome.THEME_KEY] === undefined)) { try { settings.patch({ ui: { [chrome.THEME_KEY]: choice } }); } catch { /* only a convenience */ } }
    syncWindowColours();
  } });
  nativeTheme.on('updated', syncWindowColours);   // Windows switched light / dark
  ipcMain.handle('pcm:about', about);
  ipcMain.handle('pcm:licenses', openLicenses);
  ipcMain.handle('pcm:open-full', (_e, href) => { const m = /^\/(#[a-z0-9-]{1,30})?$/.exec(String(href || '/')); return m ? switchView(true, m[1]) : false; });
  ipcMain.handle('pcm:open-compact', () => switchView(false));
  ipcMain.handle('pcm:show-tour', () => {   // Settings > "Show the tour again"
    if (!win || win.isDestroyed()) return false;
    if (views.busy()) return true;
    settings.patch({ ui: { 'ui.firstRunDone': false } });
    views.switchTo(ORIGIN + '/welcome', WELCOME).catch(() => {});
    return true;
  });
  // emptying the Recycle Bin always asks first, in a native dialog the page cannot click
  cleanup.setConfirm(async ({ title, detail, ok }) => (await dialog.showMessageBox(win && !win.isDestroyed() ? win : null, { type: 'warning', title, message: title, detail, buttons: [ok, 'Cancel'], defaultId: 1, cancelId: 1, noLink: true })).response === 0);
  settings.onChange(syncTray);
  try { await runFirstRun(); } catch (e) { console.error('first run:', e && e.message); }   // never blocks the app
  startServices();
  createWindow();
  syncTray();
  app.on('second-instance', showWindow);
  setTimeout(startUpdates, 15000);   // after first paint: the updater (electron-updater + kit) is a big load and nothing needs it sooner
});

// default: closing the window quits. Tray mode: the window is gone (renderer destroyed) but the app and its tray icon stay.
app.on('window-all-closed', () => { platform.stopCollector(); if (!trayOn()) app.quit(); });
app.on('before-quit', () => { platform.stopCollector({ sync: true }); require('./api/gamedetect').stopWatcher(); try { localapi.stop().catch(() => {}); } catch { /* never started */ } if (shareSvc) shareSvc.stop(); });
