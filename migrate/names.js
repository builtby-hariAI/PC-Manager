// Built by Hari - MIT License
// Every name the old "Hari's Gift" / early PC Manager / HariAI-add-on builds used. Read-only knowledge: nothing here is ever created.
'use strict';

module.exports = {
  taskPrefixes: ['HarisGift-', 'PCManager-', 'HariAI-'],
  // HarisGift-* is always old. PCManager-* / HariAI-* are also names the NEW apps use (PCManager-Sensors is the new on-demand task), so they count
  // as old only when the task has a logon trigger or runs something under the old "Start Here" folder (see detect.js listTasks).
  alwaysOldTaskPrefix: 'HarisGift-',
  knownTasks: ['HarisGift-Sensors', 'HarisGift-Helper', 'HarisGift-Memory', 'HarisGift-Weekly', 'HarisGift-Phone',
    'PCManager-Sensors', 'PCManager-Helper', 'PCManager-Memory', 'HariAI-Weekly', 'HariAI-Memory', 'HariAI-Phone'],
  programFilesDirs: ['HarisGift'],   // NOT 'PCManager': the CURRENT installer puts the new app there
  startHereName: 'Start Here',
  gameModeName: 'Game Mode',
  shortcutRegex: /^(Hari'?s Gift)( \(offline\))?\.lnk$/i,
  gameModeShortcut: 'Game Mode.lnk',
  startMenuFolders: ["Hari's Gift", 'HarisGift'],
  localStorageKeyRegex: /^harisGift\./,
  exportedSettingsRegex: /^(harisGift|haris-gift|hari-?gift)[-_ ]?(settings|export|backup)[^\\/]*\.json$/i,
  // data (never code) inside the old telemetry folder
  telemetryDataFiles: ['settings.json', 'state.json', 'sessions.json', 'records.json', 'heat-alerts.json', 'storage-history.csv'],
  telemetryDataDirs: ['history', 'crashes'],
};
