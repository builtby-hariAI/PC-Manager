// Built by Hari - MIT License
'use strict';
// "Is Game Mode on?" Game Mode (installer/payload/GameMode/GameMode.ps1) writes ai-hold.flag next to its script when it engages
// and deletes it on Restore. The updater is paused while that file exists. Polling one file every 15 s costs nothing measurable.
const fs = require('node:fs');
const path = require('node:path');

const FLAG_NAME = 'ai-hold.flag';
const flagPath = (gameModeDir) => path.join(gameModeDir, FLAG_NAME);
const isOn = (file) => { try { return typeof file === 'function' ? !!file() : fs.existsSync(file); } catch { return false; } };   // file path, or a function (e.g. the Game Mode engine's state)

/** Calls onChange(isOn) whenever the flag appears or disappears. Returns { stop, isOn }. Does not call onChange for the initial state. */
function watch(file, onChange, intervalMs = 15000) {
  let last = isOn(file);
  const t = setInterval(() => {
    const now = isOn(file);
    if (now !== last) { last = now; try { onChange(now); } catch { /* a listener must not stop the watcher */ } }
  }, intervalMs);
  if (t.unref) t.unref();
  return { stop: () => clearInterval(t), isOn: () => last };
}

module.exports = { FLAG_NAME, flagPath, isOn, watch };
