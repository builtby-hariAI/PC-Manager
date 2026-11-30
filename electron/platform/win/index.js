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
  telemetryDirs: paths.telemetryDirs,
};
