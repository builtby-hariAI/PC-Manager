// Built by Hari - MIT License
'use strict';
// Window chrome: the app draws its own top bar, so there is no Windows title bar and no dark frame around the page.
//   frame: false         -> no native caption, no native border. The page reaches every edge of the window.
//   thickFrame           -> Windows still resizes from the edges, snaps (Win+arrows, drag to an edge) and animates minimise / maximise.
//   -webkit-app-region   -> the top bar is the drag region (electron/chrome/chrome.css); Windows treats it as the caption, so double-click
//                           maximises / restores and a right-click opens the system menu. Alt+Space and Alt+F4 keep working.
// The window buttons are ordinary <button>s in the page (electron/chrome/windowbar.js), wired to act() below through one IPC channel.
// Every window the app owns uses this: the main window (full dashboard, compact view, welcome), the first-launch import window and Licenses.
// No Electron import here: everything takes the window as an argument, so it is unit-tested with a fake window.
const fs = require('node:fs');
const path = require('node:path');

/** Page background per theme. MUST equal --bg in electron/theme/tokens.css (a test checks it). */
const BG = Object.freeze({ light: '#eef1fb', dark: '#181c3c' });
const BRAND = path.join(__dirname, '..', 'assets', 'brand');

/** 'light' | 'dark' from the saved choice ('light' | 'dark' | anything else = follow Windows) and what Windows uses. */
function resolveTheme(theme, systemDark) {
  if (theme === 'light' || theme === 'dark') return theme;
  return systemDark ? 'dark' : 'light';
}

/** The colour the window is filled with before the page paints: the page colour, so opening never flashes dark or white. */
function backgroundFor(theme, systemDark) { return BG[resolveTheme(theme, systemDark)]; }

/** The app icon file (window + taskbar). */
function iconPath() { return path.join(BRAND, 'icon.ico'); }
/** A PNG of the app icon: 16 (tray), 32, 64 (top bar), 256 (notifications). */
function pngPath(size = 256) { return path.join(BRAND, `icon-${[16, 32, 64, 256].includes(size) ? size : 256}.png`); }
/** The small icon for the notification area. */
function trayIconPath() { return pngPath(16); }

/** The window sizes. Full dashboard, compact view, and the two small windows the app owns. */
const SIZES = Object.freeze({
  full: Object.freeze({ width: 1280, height: 860, minWidth: 900, minHeight: 600 }),
  compact: Object.freeze({ width: 480, height: 780, minWidth: 360, minHeight: 520 }),
  welcome: Object.freeze({ width: 1040, height: 760, minWidth: 720, minHeight: 560 }),   // the welcome and the tour: the same gift moment as HariAI's
});

/** BrowserWindow options that make a window frameless and flash-free. The caller adds the size and webPreferences.
 *  fixed: a small dialog-like window (no resize, no maximise); it still has no native frame and still opens in the page colour. */
function windowOptions({ theme = 'system', systemDark = false, title = 'PC Manager', fixed = false } = {}) {
  return {
    show: false,                       // shown on ready-to-show, already painted
    frame: false,                      // no native title bar, no native border
    thickFrame: true,                  // keep Windows resize edges, snap and the window animations
    resizable: !fixed, maximizable: !fixed, minimizable: true, fullscreenable: false,
    hasShadow: true,
    title, autoHideMenuBar: true,
    backgroundColor: backgroundFor(theme, systemDark),
    icon: iconPath(),
  };
}

/** What the top bar needs to draw itself. */
function windowState(win) {
  if (!win || win.isDestroyed()) return { maximized: false, focused: false, fullscreen: false, canMaximize: false, canMinimize: false };
  return { maximized: !!win.isMaximized(), focused: !!win.isFocused(), fullscreen: !!win.isFullScreen(), canMaximize: !!win.isMaximizable(), canMinimize: !!win.isMinimizable() };
}

const ACTIONS = Object.freeze(['state', 'minimize', 'toggleMaximize', 'close']);
/** One window action, asked for by that window's own page. Unknown actions and missing windows do nothing. Returns the new state. */
function act(win, action) {
  const w = win && !win.isDestroyed() ? win : null;
  if (!ACTIONS.includes(action)) return windowState(w);
  if (w && action === 'minimize' && w.isMinimizable()) w.minimize();
  if (w && action === 'toggleMaximize') { if (w.isMaximized()) w.unmaximize(); else if (w.isMaximizable()) w.maximize(); }
  if (w && action === 'close') w.close();
  return windowState(w);
}

const WINDOW_CHANNEL = 'pcm:win';
const THEME_CHANNEL = 'pcm:win-theme';
const WINDOW_EVENT = 'pcm:win-changed';
const STATE_EVENTS = ['maximize', 'unmaximize', 'focus', 'blur', 'enter-full-screen', 'leave-full-screen', 'restore'];

/** Tell the page when the window is maximised, restored, focused or blurred, so the bar can swap its icon and dim. Returns an unsubscribe. */
function watchWindow(win, send) {
  const push = () => { if (!win.isDestroyed()) send(WINDOW_EVENT, windowState(win)); };
  for (const ev of STATE_EVENTS) win.on(ev, push);
  return () => { for (const ev of STATE_EVENTS) win.removeListener(ev, push); };
}

/** Keep the pre-paint colour in step with the theme (the theme button, or Windows switching light / dark). */
function syncBackground(win, theme, systemDark) {
  if (!win || win.isDestroyed()) return null;
  const c = backgroundFor(theme, systemDark);
  win.setBackgroundColor(c);
  return c;
}

/** The theme choice a page reports ('light' | 'dark' | 'system'); anything else is 'system'. */
const cleanTheme = (v) => (v === 'light' || v === 'dark' ? v : 'system');
const THEME_KEY = 'ui.windowTheme';   // remembered so the NEXT launch opens in the right colour before the page has run

/** Wire the two IPC channels once. A page can only act on the window it lives in (BrowserWindow.fromWebContents(sender)).
 *  onTheme(choice, win) is called when a page reports its theme choice. */
function registerIpc({ ipcMain, BrowserWindow, onTheme }) {
  ipcMain.handle(WINDOW_CHANNEL, (e, action) => act(BrowserWindow.fromWebContents(e.sender), String(action)));
  ipcMain.handle(THEME_CHANNEL, (e, choice) => { const t = cleanTheme(choice); if (onTheme) onTheme(t, BrowserWindow.fromWebContents(e.sender)); return t; });
}

// ---- the page side: a few fixed files, served by the main window's pcm: protocol at /chrome/* (popups load them from disk) ----
const DIR = path.join(__dirname, 'chrome');
const FILES = Object.freeze({
  '/chrome/chrome.css': [path.join(DIR, 'chrome.css'), 'text/css; charset=utf-8'],
  '/chrome/windowbar.js': [path.join(DIR, 'windowbar.js'), 'text/javascript; charset=utf-8'],
  '/chrome/about.js': [path.join(DIR, 'about.js'), 'text/javascript; charset=utf-8'],
  '/chrome/theme.js': [path.join(DIR, 'theme.js'), 'text/javascript; charset=utf-8'],
  '/chrome/icon.png': [pngPath(64), 'image/png'],
  '/chrome/icon-256.png': [pngPath(256), 'image/png'],
});
/** -> { status, type, body } or null when the path is not ours. */
function serve(pathname) {
  const f = Object.prototype.hasOwnProperty.call(FILES, pathname) ? FILES[pathname] : null;
  if (!f) return null;
  try { return { status: 200, type: f[1], body: fs.readFileSync(f[0]) }; } catch { return { status: 404, type: 'text/plain', body: 'Not found' }; }
}
/** The top bar every page starts with: the brand on the left; windowbar.js adds the window buttons on the right. */
const BAR_HTML = '<header class="pcm-bar" id="pcm-bar"><span class="pcm-brand"><img src="/chrome/icon.png" alt="" width="20" height="20"><b>PC Manager</b></span><span class="pcm-space"></span></header>';

module.exports = { BG, SIZES, ACTIONS, resolveTheme, backgroundFor, iconPath, pngPath, trayIconPath, windowOptions, windowState, act, watchWindow, syncBackground, cleanTheme, registerIpc, serve, FILES, BAR_HTML, THEME_KEY, WINDOW_CHANNEL, THEME_CHANNEL, WINDOW_EVENT };
