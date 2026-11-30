// Built by Hari - MIT License
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('firstrun', {
  get: () => ipcRenderer.invoke('firstrun:get'),
  answer: (a) => ipcRenderer.invoke('firstrun:answer', a === 'migrate' ? 'migrate' : 'later'),
});
