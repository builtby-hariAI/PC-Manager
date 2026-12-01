// Built by Hari - MIT License
'use strict';
// About > Licenses: one window with every third-party notice that ships with the app (the sensor libraries' MPL-2.0/Apache texts, the generated
// notices for the npm packages, the font). Plain text in a sandboxed window with no scripts and no network, in the app's own look.
const fs = require('fs');
const path = require('path');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function noticeFiles(resources, appRoot) {
  const dirs = [resources && path.join(resources, 'licenses'), path.join(appRoot, 'installer', 'payload', 'licenses'), path.join(appRoot, 'build')].filter(Boolean);
  const out = [];
  for (const d of dirs) { try { for (const f of fs.readdirSync(d).sort()) if (/\.txt$/i.test(f) && !out.some((x) => path.basename(x) === f)) out.push(path.join(d, f)); } catch { /* no such folder */ } }
  return out;
}
/** Text of every notice, one after the other. Pure enough to test. */
function collect({ resources, appRoot }) {
  const parts = noticeFiles(resources, appRoot).map((f) => '#'.repeat(78) + '\n# ' + path.basename(f) + '\n' + '#'.repeat(78) + '\n' + fs.readFileSync(f, 'utf8'));
  return parts.join('\n\n') || 'No notice files were found next to the app.';
}
// The page: served by the main process at pcm://app/licenses (main.js), with the app's own theme and top bar. Scripts stay off in this
// window, so the Close button is a plain link that the window itself turns into "close" (see open()).
const CSP = "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'";
const CLOSE = '/licenses/close';
function html(text, theme) {
  return '<!doctype html><html lang="en" class="pcm-shell" data-theme="' + (theme === 'light' ? 'light' : 'dark') + '"><head><meta charset="utf-8"><title>Licenses</title>'
    + '<link rel="stylesheet" href="/theme/tokens.css"><link rel="stylesheet" href="/chrome/chrome.css">'
    + '<style>.lic{padding:var(--s-2) var(--s-6) var(--s-6)}.lic h1{margin:0 0 var(--s-4);font-size:var(--fs-2xl);font-weight:var(--fw-b);letter-spacing:var(--tr-2xl);line-height:var(--lh-tight)}'
    + '.lic pre{margin:0;padding:var(--pad-lg);background:var(--sf);border-radius:var(--r);box-shadow:var(--e-card);white-space:pre-wrap;overflow-wrap:anywhere;font:var(--fs-xs)/1.5 var(--mono);color:var(--mu);user-select:text}'
    + 'a.pcm-wc-btn{text-decoration:none}</style></head><body>'
    + '<header class="pcm-bar" id="pcm-bar"><span class="pcm-brand"><img src="/chrome/icon.png" alt="" width="20" height="20"><b>PC Manager</b></span><span class="pcm-space"></span>'
    + '<div class="pcm-wc"><a class="pcm-wc-btn pcm-wc-close" href="' + CLOSE + '" aria-label="Close" title="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 7.5l9 9M16.5 7.5l-9 9"/></svg></a></div></header>'
    + '<main class="lic" data-pcm-scroll><h1>Licenses and third-party notices</h1><pre>' + esc(text) + '</pre></main></body></html>';
}
/** What the main process serves for /licenses: -> { status, type, body, csp } or null. */
function serve(pathname, { resources, appRoot, theme }) {
  if (pathname !== '/licenses') return null;
  return { status: 200, type: 'text/html; charset=utf-8', body: html(collect({ resources, appRoot }), theme), csp: CSP };
}
// chrome = chrome.windowOptions(...) from electron/chrome.js: no Windows title bar or frame, pre-filled with the page colour, shown when painted.
function open({ BrowserWindow, parent, chrome, origin }) {
  const w = new BrowserWindow({ ...(chrome || {}), width: 760, height: 640, minWidth: 420, minHeight: 320, parent: parent || undefined, title: 'Licenses', maximizable: false, minimizable: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, devTools: false } });
  w.webContents.on('will-navigate', (e, url) => { e.preventDefault(); if (url === origin + CLOSE) w.close(); });   // the only link is Close
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.once('ready-to-show', () => w.show());
  w.loadURL(origin + '/licenses');
  return w;
}
module.exports = { collect, html, noticeFiles, open, serve, CSP, CLOSE };
