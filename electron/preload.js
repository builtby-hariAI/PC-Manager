// Built by Hari - MIT License
'use strict';
// Sandboxed preload: exposes only a tiny, fixed surface to the page. The /api/* calls themselves go through
// the pcm: protocol handler in the main process, so the page's own fetch() works unchanged.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pcm', {
  about: () => ipcRenderer.invoke('pcm:about'),
  openFull: (href) => ipcRenderer.invoke('pcm:open-full', href),   // compact home -> full dashboard (a path or #view only)
  openCompact: () => ipcRenderer.invoke('pcm:open-compact'),
  splash: true,   // whether the splash shows is decided when the page is served (Show Built by Hari setting)
  platform: process.platform,
});
