// Built by Hari - MIT License
'use strict';
// About > Licenses: one window with every third-party notice that ships with the app (the sensor libraries' MPL-2.0/Apache texts, the generated
// notices for the npm packages, the font). Plain text in a sandboxed window with no scripts and no network.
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
function html(text) {
  return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>Licenses</title>'
    + '<style>body{margin:0;padding:16px;background:#181c3c;color:#eceefb;font:13px/1.5 "Segoe UI",system-ui,sans-serif}h1{font-size:16px;margin:0 0 10px}pre{white-space:pre-wrap;word-break:break-word;font:12px/1.45 Consolas,monospace;color:#a5aace}</style>'
    + '<h1>Licenses and third-party notices</h1><pre>' + esc(text) + '</pre>';
}
function open({ BrowserWindow, parent, resources, appRoot }) {
  const w = new BrowserWindow({ width: 760, height: 640, parent: parent || undefined, title: 'Licenses', autoHideMenuBar: true, backgroundColor: '#181c3c', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, devTools: false } });
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html(collect({ resources, appRoot }))));
  return w;
}
module.exports = { collect, html, noticeFiles, open };
