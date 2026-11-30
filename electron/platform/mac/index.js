// Built by Hari - MIT License
'use strict';
// macOS stub for v1 of the Electron shell. Live stats, storage, battery, cleanup, login items and launch pad come in later PRs.
const unsupported = (what) => ({ ok: false, unsupported: true, message: (what || 'This') + ' is not supported on macOS yet.' });
module.exports = {
  name: 'mac',
  init() {},
  async readSensors() { return null; },
  async systemStatus() { return { unsupported: true }; },
  resolveApps() { return []; },
  launch() { return unsupported('Launch pad'); },
  runAction() { return unsupported('This action'); },
  actionAvailability() { return {}; },
  startCollector() { return unsupported('Sensors'); },
  stopCollector() {},
  async runChild() { return unsupported('This check'); },
  telemetryDirs() { return []; },
  unsupported,
};
