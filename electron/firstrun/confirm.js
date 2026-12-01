// Built by Hari - MIT License
'use strict';
// The confirmation window (Hari Signature look, see confirm.html). Returns 'migrate' or 'later'. Closing the window = 'later'.
// Like every window of the app it has no Windows title bar or frame: `chrome` = chrome.windowOptions(...) from electron/chrome.js
// (frameless, pre-filled with the page colour, shown when painted); the page draws the bar with a Close button.
const chromeMain = require('../chrome');
const path = require('node:path');

function ask(view, { BrowserWindow, ipcMain, parent, chrome }) {
  return new Promise((resolve) => {
    let done = false;
    const win = new BrowserWindow({
      ...(chrome || chromeMain.windowOptions({ title: 'PC Manager setup', fixed: true })), width: 560, height: 680, minimizable: false,
      parent: parent || undefined, modal: !!parent,
      webPreferences: { preload: path.join(__dirname, 'confirm-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: false, spellcheck: false },
    });
    chromeMain.watchWindow(win, (ch, state) => { if (!win.isDestroyed()) win.webContents.send(ch, state); });
    const own = (e) => e.sender === win.webContents;
    const finish = (a) => {
      if (done) return;
      done = true;
      ipcMain.removeHandler('firstrun:get'); ipcMain.removeHandler('firstrun:answer');
      if (!win.isDestroyed()) win.destroy();
      resolve(a);
    };
    ipcMain.handle('firstrun:get', (e) => (own(e) ? view : null));
    ipcMain.handle('firstrun:answer', (e, a) => { if (own(e)) finish(a === 'migrate' ? 'migrate' : 'later'); });
    win.on('closed', () => finish('later'));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.once('ready-to-show', () => win.show());
    const dark = (chrome || {}).backgroundColor === chromeMain.BG.dark;
    win.loadFile(path.join(__dirname, 'confirm.html'), { query: { theme: dark ? 'dark' : 'light' } });
  });
}

module.exports = { ask };
