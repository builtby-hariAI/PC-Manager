// Built by Hari - MIT License
'use strict';
// Sandboxed preload: exposes only a tiny, fixed surface to the page. The /api/* calls themselves go through
// the pcm: protocol handler in the main process, so the page's own fetch() works unchanged.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pcm', {
  about: () => ipcRenderer.invoke('pcm:about'),   // { version, license, url }: the About card is drawn in the page (chrome/about.js)
  licenses: () => ipcRenderer.invoke('pcm:licenses'),
  openFull: (href) => ipcRenderer.invoke('pcm:open-full', href),   // compact home -> full dashboard (a path or #view only)
  openCompact: () => ipcRenderer.invoke('pcm:open-compact'),
  showTour: () => ipcRenderer.invoke('pcm:show-tour'),   // Settings > Show the tour again (opens the welcome)
  splash: true,   // whether the splash shows is decided when the page is served (Show Built by Hari setting)
  platform: process.platform,
  // The window has no Windows title bar: the page's top bar carries the window buttons (electron/chrome.js, electron/chrome/windowbar.js).
  win: {
    state: () => ipcRenderer.invoke('pcm:win', 'state'),
    minimize: () => ipcRenderer.invoke('pcm:win', 'minimize'),
    toggleMaximize: () => ipcRenderer.invoke('pcm:win', 'toggleMaximize'),
    close: () => ipcRenderer.invoke('pcm:win', 'close'),
    theme: (choice) => ipcRenderer.invoke('pcm:win-theme', choice),   // 'light' | 'dark' | 'system': the window's own colour follows the page
    onChange: (cb) => { const f = (_e, s) => cb(s); ipcRenderer.on('pcm:win-changed', f); return () => ipcRenderer.removeListener('pcm:win-changed', f); },
  },
  updates: {   // quiet updater: status badge + Beta opt-in (electron/update/badge.js)
    get: () => ipcRenderer.invoke('pcm:update-get'),
    setBeta: (v) => ipcRenderer.invoke('pcm:update-beta', v === true),
    installNow: () => ipcRenderer.invoke('pcm:update-install'),
    onState: (cb) => { ipcRenderer.on('pcm:update-state', (_e, s) => cb(s)); },
  },
});

// A view switch shows the window again only after the new page has drawn (electron/view-switch.js): tell the main process two animation frames after the DOM is ready.
const painted = () => requestAnimationFrame(() => requestAnimationFrame(() => ipcRenderer.send('pcm:painted')));
if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', painted, { once: true }); else painted();
