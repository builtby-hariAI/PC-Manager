// Built by Hari - MIT License
'use strict';
// Windows platform implementation. See ../index.js for the interface.
const paths = require('./paths');
const sensors = require('./sensors');
const apps = require('./apps');
const actions = require('./actions');

module.exports = {
  name: 'win',
  init(ctx) { paths.init(ctx); },
  startHerePath: () => paths.startHere(),
  readSensors: sensors.readSensors,
  systemStatus: sensors.systemStatus,
  resolveApps: apps.publicList,
  launch: apps.launch,
  runAction: actions.runAction,
  actionAvailability: actions.availability,
  runChild: actions.runChild,
  startCollector: sensors.startCollector,
  stopCollector: sensors.stopCollector,
  reapCollectorOrphan: sensors.reapOrphan,
  hasCollectorTask: sensors.hasTask,
  resetCollectorTask: sensors.resetTaskCache,
  collectorRunning: sensors.collectorRunning,
  telemetryDirs: paths.telemetryDirs,
  ownTelemetryDir: paths.ownTelemetryDir,
  devDir: paths.devDir,
  payload: paths.payload,
  appDir: paths.appDir,
  userData: paths.userData,
};
