// Built by Hari - MIT License
'use strict';
// A running PC Manager window instance leaves <userData>\instance.json ({ pid }) and removes it on quit. `--setup-sensors` (which never takes the
// single-instance lock) reads it: when the app is open, the sensor collector belongs to that app, so setup mode must not end it afterwards.
// alive(pid) is injectable for tests; the real one asks tasklist (absolute System32 path) whether that pid is still a PC Manager process.
const fs = require('fs');
const path = require('path');

const FILE = 'instance.json';

function write(userData, pid, fsx = fs) {
  try { fsx.mkdirSync(userData, { recursive: true }); fsx.writeFileSync(path.join(userData, FILE), JSON.stringify({ pid })); return true; } catch { return false; }
}
function clear(userData, pid, fsx = fs) {
  try { const o = JSON.parse(fsx.readFileSync(path.join(userData, FILE), 'utf8')); if (o.pid === pid) fsx.unlinkSync(path.join(userData, FILE)); } catch { /* nothing to clear */ }
}
function realAlive(pid, exeName) {
  try {
    const sys32 = require('./api/trusted-store').knownFolders().system32;
    const out = require('child_process').execFileSync(path.join(sys32, 'tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    return String(out).toLowerCase().includes(`"${String(exeName).toLowerCase()}","${pid}"`);
  } catch { return false; }
}
/** Is ANOTHER app instance (not selfPid) running? */
function otherRunning({ userData, selfPid = process.pid, exeName = path.basename(process.execPath), alive = realAlive, fsx = fs } = {}) {
  let pid;
  try { pid = Number(JSON.parse(fsx.readFileSync(path.join(userData, FILE), 'utf8')).pid); } catch { return false; }
  if (!Number.isInteger(pid) || pid <= 0 || pid === selfPid) return false;
  return !!alive(pid, exeName);
}

module.exports = { FILE, write, clear, otherRunning };
