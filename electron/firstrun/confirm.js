// Built by Hari - MIT License
'use strict';
// the window colour before first paint follows Windows (read from the one token file)
const windowBg = () => { const bg = require('../theme/bg'); try { return bg.windowBg(require('electron').nativeTheme.shouldUseDarkColors); } catch { return bg.FALLBACK.dark; } };
// The confirmation window (Hari Signature look, see confirm.html). Returns 'migrate' or 'later'. Closing the window = 'later'.
const path = require('node:path');

function ask(view, { BrowserWindow, ipcMain, parent }) {
  return new Promise((resolve) => {
    let done = false;
    const win = new BrowserWindow({
      width: 560, height: 640, show: false, resizable: false, minimizable: false, maximizable: false, autoHideMenuBar: true,
      parent: parent || undefined, modal: !!parent, backgroundColor: windowBg(), title: 'PC Manager setup',
      webPreferences: { preload: path.join(__dirname, 'confirm-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: false, spellcheck: false },
    });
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
    win.loadFile(path.join(__dirname, 'confirm.html'));
  });
}

module.exports = { ask };
