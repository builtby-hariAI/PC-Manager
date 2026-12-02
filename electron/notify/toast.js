// Built by Hari - MIT License
'use strict';
// The one place PC Manager shows a Windows toast. Electron has no tag / replace option on Windows, so each channel (temps, disk, crash, update)
// keeps its last toast and closes it before showing the next one: Action Center keeps at most one PC Manager toast per channel, never a stack.
// Notification is injected (Electron's in main.js, a fake in the tests).

function createToaster({ Notification, icon = undefined } = {}) {
  const open = new Map();   // channel -> the toast now on screen / in Action Center
  function close(channel) {
    const old = open.get(channel);
    open.delete(channel);
    if (old) { try { old.close(); } catch { /* already gone */ } }
  }
  function show({ title, body, silent = false, channel = 'other' }) {
    if (!Notification || (typeof Notification.isSupported === 'function' && !Notification.isSupported())) return false;
    close(channel);
    const n = new Notification({ title, body, silent: !!silent, icon });
    open.set(channel, n);
    if (typeof n.on === 'function') n.on('close', () => { if (open.get(channel) === n) open.delete(channel); });
    n.show();
    return true;
  }
  return { show, close, closeAll: () => { for (const c of [...open.keys()]) close(c); }, openCount: () => open.size };
}

module.exports = { createToaster };
