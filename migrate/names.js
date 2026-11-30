// Built by Hari - MIT License
// Every name the old "Hari's Gift" / early PC Manager / HariAI-add-on builds used. Read-only knowledge: nothing here is ever created.
'use strict';

module.exports = {
  taskPrefixes: ['HarisGift-', 'PCManager-', 'HariAI-'],
  knownTasks: ['HarisGift-Sensors', 'HarisGift-Helper', 'HarisGift-Memory', 'HarisGift-Weekly', 'HarisGift-Phone',
    'PCManager-Sensors', 'PCManager-Helper', 'PCManager-Memory', 'HariAI-Weekly', 'HariAI-Memory', 'HariAI-Phone'],
  programFilesDirs: ['HarisGift', 'PCManager'],
  startHereName: 'Start Here',
  gameModeName: 'Game Mode',
  shortcutRegex: /^(Hari'?s Gift|PC Manager|HariAI)( \(offline\))?\.lnk$/i,
  gameModeShortcut: 'Game Mode.lnk',
  startMenuFolders: ["Hari's Gift", 'HarisGift', 'PC Manager'],
  localStorageKeyRegex: /^harisGift\./,
  exportedSettingsRegex: /^(harisGift|haris-gift|hari-?gift)[-_ ]?(settings|export|backup)[^\\/]*\.json$/i,
  // data (never code) inside the old telemetry folder
  telemetryDataFiles: ['settings.json', 'state.json', 'live.json', 'sessions.json', 'records.json', 'heat-alerts.json', 'storage-history.csv'],
  telemetryDataDirs: ['history', 'crashes'],
};
