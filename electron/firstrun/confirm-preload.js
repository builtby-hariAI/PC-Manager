// Built by Hari - MIT License
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
// the window has no Windows title bar: the page's own bar carries the Close button (electron/chrome.js)
contextBridge.exposeInMainWorld('pcm', { win: {
  state: () => ipcRenderer.invoke('pcm:win', 'state'),
  minimize: () => ipcRenderer.invoke('pcm:win', 'minimize'),
  toggleMaximize: () => ipcRenderer.invoke('pcm:win', 'toggleMaximize'),
  close: () => ipcRenderer.invoke('pcm:win', 'close'),
  onChange: (cb) => { const f = (_e, s) => cb(s); ipcRenderer.on('pcm:win-changed', f); return () => ipcRenderer.removeListener('pcm:win-changed', f); },
} });
contextBridge.exposeInMainWorld('firstrun', {
  get: () => ipcRenderer.invoke('firstrun:get'),
  answer: (a) => ipcRenderer.invoke('firstrun:answer', a === 'migrate' ? 'migrate' : 'later'),
});
