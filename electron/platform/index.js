// Built by Hari - MIT License
'use strict';
// Platform interface. Every platform module exports the same shape; unsupported things return
// { ok:false, unsupported:true, message }. Windows is the only real implementation for now (mac is a stub).
//   init({ userData, appRoot, resources })
//   readSensors()            -> live collector JSON or null           (async)
//   systemStatus(prev)       -> { cpu, ram, gpu, drives, display, uptimeSec }  (async)
//   resolveApps()            -> [{ id, name, group, available, ... }]
//   launch(app)              -> { ok, message }
//   runAction(id, body)      -> { ok, message, ... } | null (null = not a platform action)
//   actionAvailability()     -> { [actionId]: boolean }
//   startCollector()/stopCollector()   sensors collector child process (Windows only)
module.exports = process.platform === 'win32' ? require('./win') : require('./mac');
