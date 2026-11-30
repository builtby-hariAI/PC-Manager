// Built by Hari - MIT License
'use strict';
// Platform interface (Windows only: the Mac app is native Swift now). The win module exports:
//   init({ userData, appRoot, resources })
//   readSensors() / systemStatus()      live collector JSON or a Node-only fallback            (async)
//   resolveApps() / launch(id)          launch pad
//   runAction(id, body)                 -> { ok, message, ... } | null (null = not a platform action)
//   actionAvailability()                -> { [actionId]: boolean }
//   startCollector() / stopCollector()  sensor collector, on demand while the window is visible
//   runChild(what)                      short-lived read-only PowerShell children (health, components)
//   telemetryDirs() / ownTelemetryDir() / devDir() / payload() / appDir() / userData()
if (process.platform !== 'win32') throw new Error('PC Manager (Electron) supports Windows only.');
module.exports = require('./win');
