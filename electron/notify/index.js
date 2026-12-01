// Built by Hari - MIT License
'use strict';
// The app-wide notifier. main.js creates it (set); other modules only call the small functions below, so they never need Electron:
//   require('./notify').updateReady('0.3.0')   -> "Update ready" toast (held back while a game is running)
const notify = require('./notify');

let inst = null;
module.exports = {
  ...notify,
  set(i) { inst = i; },
  get: () => inst,
  updateReady: (version) => (inst ? inst.updateReady(String(version)) : false),
};
