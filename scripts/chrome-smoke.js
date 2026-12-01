// Built by Hari - MIT License
'use strict';
// A dry run of the REAL main process with NO visible window, to prove the frameless chrome works end to end:
// the window is created through electron/chrome.js, the top bar's buttons reach the main process, the window colour follows the theme,
// switching to the compact view and opening About > Licenses work, and Close closes.
//   node_modules/.bin/electron scripts/chrome-smoke.js
// Safe next to a running PC Manager: its own throw-away data folder (so its own single-instance lock), no first-run import, no local API,
// no notifications, no tray, and the sensor task is never started, stopped or "reaped" (those three calls are switched off here).
// Nothing is ever shown, focused, maximised or minimised. Prints one line per check and exits 0 when all pass.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, dialog, Notification, Tray } = require('electron');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-smoke-'));
const data = path.join(tmp, 'data');
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ alerts: { enabled: false }, ui: { 'ui.localApi': false, 'ui.firstRunDone': true, 'ui.welcomed': true, 'tour.done': true, showNote: false } }));
process.env.PCM_USER_DATA = data;
process.env.PCM_SKIP_FIRSTRUN = '1';

// Never on screen, never touching the shared sensor task.
for (const m of ['show', 'showInactive', 'focus', 'maximize', 'minimize', 'restore', 'moveTop', 'center']) BrowserWindow.prototype[m] = function () {};
Notification.prototype.show = function () {};
Tray.prototype.setContextMenu = function () {};
const platform = require('../electron/platform');
Object.assign(platform, { reapCollectorOrphan: () => false, startCollector: () => ({ ok: false }), stopCollector: () => {}, hasCollectorTask: () => false });
let asked = 0;
dialog.showMessageBox = async () => { asked++; return { response: 1, checkboxChecked: false }; };   // About -> "Licenses..."
app.commandLine.appendSwitch('force-device-scale-factor', '1');

require('../electron/main.js');
const chrome = require('../electron/chrome');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what, ms = 20000) { const end = Date.now() + ms; for (;;) { let v = null; try { v = await fn(); } catch { v = null; } if (v) return v; if (Date.now() > end) throw new Error('timed out: ' + what); await sleep(150); } }
let failed = 0;
const check = (name, ok, extra) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? '  (' + extra + ')' : ''}`); };
const saved = () => JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8'));

app.whenReady().then(async () => {
  const win = await waitFor(() => BrowserWindow.getAllWindows()[0], 'the main window');
  const wc = win.webContents;
  const js = (code) => wc.executeJavaScript(`(async () => { ${code} })()`, true);
  await waitFor(() => js(`return !!document.querySelector('#pcm-bar .pcm-wc-close')`), 'the window buttons');

  check('the window was never shown', !win.isVisible());
  check('resizable, maximisable, minimisable (snap and resize kept)', win.isResizable() && win.isMaximizable() && win.isMinimizable());
  check('not always on top, not full screen', !win.isAlwaysOnTop() && !win.isFullScreen());
  check('opens on the full dashboard', wc.getURL() === 'pcm://app/', wc.getURL());
  const b = win.getBounds();
  check('full size', b.width === chrome.SIZES.full.width && b.height === chrome.SIZES.full.height, `${b.width}x${b.height}`);
  check('content fills the whole window: no caption, no frame', win.getContentBounds().width === b.width && win.getContentBounds().height === b.height, JSON.stringify(win.getContentBounds()));
  const st = await js(`return await window.pcm.win.state()`);
  check('the page can ask for the window state', st && st.maximized === false && st.canMaximize === true, JSON.stringify(st));
  const labels = await js(`return [...document.querySelectorAll('#pcm-bar .pcm-wc button')].map((b) => b.getAttribute('aria-label')).join(',')`);
  check('three window buttons', labels === 'Minimize,Maximize,Close', labels);
  const geo = await js(`const h = document.getElementById('pcm-bar').getBoundingClientRect(), c = document.querySelector('.pcm-wc-close').getBoundingClientRect(); return { top: h.top, h: h.height, right: Math.round(innerWidth - c.right), cTop: c.top, cw: c.width, ch: c.height, drag: getComputedStyle(document.getElementById('pcm-bar')).webkitAppRegion, bg: getComputedStyle(document.getElementById('pcm-bar')).backgroundColor, scrollDoc: document.documentElement.scrollHeight <= innerHeight, mainScroll: getComputedStyle(document.getElementById('main')).overflowY }`);
  check('the bar is the top 48 px of the window and is the drag region', geo.top === 0 && geo.h === 48 && geo.drag === 'drag', JSON.stringify(geo));
  check('Close sits flush in the top right corner, 46 x 48', geo.right === 0 && geo.cTop === 0 && geo.cw === 46 && geo.ch === 48);
  check('the bar has no fill of its own', geo.bg === 'rgba(0, 0, 0, 0)', geo.bg);
  check('the window does not scroll as a whole; the content area does', geo.scrollDoc && geo.mainScroll === 'auto');

  // theme: the window's own colour follows the page
  for (const t of ['dark', 'light']) {
    await js(`localStorage.setItem('hg-theme-v2', '${t}'); document.documentElement.setAttribute('data-theme', '${t}')`);
    await waitFor(() => saved().ui[chrome.THEME_KEY] === t, 'theme ' + t + ' saved');
    await sleep(150);
    check(`window colour follows the ${t} theme`, win.getBackgroundColor().toLowerCase() === chrome.BG[t], win.getBackgroundColor());
  }

  // compact view: same window, new size, same bar
  await js(`window.pcm.openCompact()`);
  await waitFor(() => wc.getURL() === 'pcm://app/home' && js(`return !!document.querySelector('#pcm-bar .pcm-wc-close') && !!document.getElementById('gm-btn')`), 'the compact view');
  check('compact view: size and bar', win.getBounds().width === chrome.SIZES.compact.width && win.getBounds().height === chrome.SIZES.compact.height, JSON.stringify(win.getBounds()));
  check('compact view remembered', saved().ui['ui.startView'] === 'compact');
  check('compact view keeps the chosen theme', await js(`return document.documentElement.getAttribute('data-theme')`) === 'light');
  await js(`window.pcm.openFull('/')`);
  await waitFor(() => wc.getURL() === 'pcm://app/' && js(`return !!document.querySelector('#pcm-bar .pcm-wc-close')`), 'back to the dashboard');
  check('back to the full dashboard', win.getBounds().width === chrome.SIZES.full.width);

  // About > Licenses: its own small window, also frameless, scripts off
  js(`window.pcm.about()`).catch(() => {});
  const lic = await waitFor(() => BrowserWindow.getAllWindows().find((w) => w !== win), 'the Licenses window');
  await waitFor(() => lic.webContents.getURL() === 'pcm://app/licenses' && !lic.webContents.isLoading(), 'the Licenses page');
  check('About asked in a system dialog, then Licenses opened', asked === 1 && lic.getTitle() === 'Licenses', lic.getTitle());
  check('Licenses: no frame, page colour, never shown', lic.getContentBounds().width === lic.getBounds().width && lic.getBackgroundColor().toLowerCase() === chrome.BG.light && !lic.isVisible(), lic.getBackgroundColor());
  lic.close();
  await waitFor(() => BrowserWindow.getAllWindows().length === 1, 'Licenses closed');

  // Close from the page's own button closes the window (and, with tray mode off, quits)
  const quit = new Promise((r) => app.once('will-quit', r));
  await js(`document.querySelector('#pcm-bar .pcm-wc-close').click()`).catch(() => {});
  await Promise.race([quit, sleep(8000)]);
  check('the Close button closes the window', BrowserWindow.getAllWindows().length === 0);
  console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* temp folder */ }
  app.exit(failed ? 1 : 0);
}).catch((e) => { console.error('FAIL', e && e.message); app.exit(1); });
setTimeout(() => { console.error('gave up after 90 s'); app.exit(1); }, 90000);
