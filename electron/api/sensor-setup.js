// Built by Hari - MIT License
'use strict';
// "Turn on detailed sensors" flow (CPU temperature, fans, power need the collector, which needs a one-time admin step).
// Nothing here elevates by itself: it is started only by POST sensors/setup (the button), and the single UAC prompt is raised by the trusted store
// (trusted-store.js -> electron/admin/sensors-run.ps1, run from the admin-owned ProgramData\PCManager\trusted folder).
//
// What the step installs (stated on the card, kept in step with sensors-run.ps1):
//  - a copy of the collector in C:\Program Files\PCManager\telemetry (admin-only) and the scheduled task PCManager-Sensors.
//  - the task has NO trigger: nothing starts at sign-in and nothing runs in the background. The app starts it only while its window is open and ends it when
//    the window is hidden or closed (main.js syncVisibility). It reads hardware sensors only (CPU temperature, fan speeds, power) and writes live.json
//    to ProgramData\PCManager\telemetry. It does not send anything anywhere.
//  - Undo (POST sensors/setup {action:'remove'}) removes the task and the Program Files copy through the same trusted runner. The collected history stays.
const { createLimiter } = require('./prompt-limit');
const { SID_RE } = require('./trusted-store');

// the SID of the person running the app (not elevated), so the task is registered for them even when another admin account approves the prompt
function currentSid(deps) {
  try {
    const raw = deps && deps.sid ? deps.sid() : require('child_process').execFileSync(require('path').join(require('./trusted-store').knownFolders().system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    const m = /S-1-5-21-[0-9]+-[0-9]+-[0-9]+-[0-9]+/.exec(String(raw));
    return m && SID_RE.test(m[0]) ? m[0] : '';
  } catch { return ''; }
}

// is the person running the app an administrator on this PC? (`whoami /groups` lists BUILTIN\Administrators S-1-5-32-544 for an admin, also in the
// filtered UAC token as "Group used for deny only"; a standard user does not have it.) true / false, or null when it cannot be told (then the elevated step decides).
function currentIsAdmin(deps) {
  try {
    const raw = deps && deps.groups ? deps.groups() : require('child_process').execFileSync(require('path').join(require('./trusted-store').knownFolders().system32, 'whoami.exe'), ['/groups', '/fo', 'csv', '/nh'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    const s = String(raw || '');
    if (!/S-1-5-32-545|S-1-1-0/.test(s)) return null;   // not a usable answer (Users / Everyone are always listed)
    return /"S-1-5-32-544"/.test(s);
  } catch { return null; }
}

// the elevated scripts' own log (ProgramData\PCManager\logs\sensor-setup.log, admin-only folder, Users may read): the last ERROR line written since `since`.
function lastLogError(file, since, read) {
  try {
    const lines = String((read || require('fs').readFileSync)(file, 'utf8')).replace(/^\uFEFF/, '').split(/\r?\n/).slice(-200);
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d) ERROR [A-Za-z0-9_.-]+: (.{1,300})/.exec(lines[i]);
      if (!m) continue;
      if (since && new Date(m[1]).getTime() < since - 5000) return '';   // an older run's error, not this one
      return m[2].trim();
    }
  } catch { /* no log */ }
  return '';
}
function adminLogFile() {
  try { return require('path').join(require('./trusted-store').knownFolders().programData, 'PCManager', 'logs', 'sensor-setup.log'); } catch { return ''; }
}

const BUSY = new Set(['running', 'verifying']);
const RESULT = new Set(['done', 'partial', 'failed', 'declined', 'needsPwsh', 'needsAdmin', 'removed']);

// pure: which card does the home page show?  -> 'offer' | 'progress' | 'result' | 'installed' | null
//   offer      sensors are unavailable (no collector reading, or no CPU temperature) and the task is not installed, or it was installed by an older
//              build (installStale: the trusted folder's pins no longer match this build's runner/collector). Turning on again re-registers the task.
//   progress   the flow is running (waiting for the prompt, or verifying)
//   result     the flow just finished (done / partial / failed / declined / removed); stays until dismissed
//   installed  the task exists but sensors are still unavailable: a small line with the Undo button (never shown while sensors work)
function cardMode({ state = 'idle', sensorsAvailable = false, cpuTempC = null, taskInstalled = false, installStale = false, supported = true } = {}) {
  if (!supported) return null;
  if (BUSY.has(state)) return 'progress';
  if (RESULT.has(state)) return 'result';
  if (sensorsAvailable && cpuTempC != null) return null;   // sensors already work: no card (Undo is shown only in the result of a flow run in this session)
  if (taskInstalled && !installStale) return 'installed';   // the task exists but the collector is not answering right now: Undo, not a second install
  // (an older build's task, e.g. the conhost --headless one that never ran on Windows 10: offer the install again, which replaces it)
  return 'offer';
}

// pure: process exit code of the elevated step -> flow result
function mapExit(exit) {
  if (exit === 0) return 'ok';
  if (exit === 1) return 'declined';      // UAC refused (or PowerShell could not start the elevated process)
  if (exit === 7) return 'needsPwsh';     // PowerShell 7 is missing
  if (exit === 8) return 'needsAdmin';    // the person using the app is not an administrator on this PC
  return 'failed';                        // 6 = the admin anchor or a pin did not verify (nothing changed), 5 = the prompt could not be started, 4 = anything else
}

const MESSAGES = {
  idle: '',
  running: 'Waiting for the Windows permission prompt. Choose Yes to continue.',
  verifying: 'Installed. Checking that the sensors answer...',
  done: 'Detailed sensors are on. CPU temperature is now showing.',
  partial: 'Detailed sensors are installed and running, but this PC does not report a CPU temperature. Fans and power may still show.',
  failed: 'That did not finish. Nothing unsafe was left behind. You can try again or undo it.',
  declined: 'No problem, nothing was changed. The permission prompt was closed.',
  needsPwsh: 'The sensor collector needs PowerShell 7, which is not installed. Install it from the Microsoft Store or winget, then try again.',
  needsAdmin: 'Detailed sensors need an administrator account on this PC. Nothing was changed.',
  noPrompt: 'That did not finish: Windows could not show the permission prompt. Nothing was changed.',
  removed: 'Detailed sensors are off and removed. Nothing of it is left running.',
};

function create(deps) {
  const { store, platform } = deps;
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const limiter = deps.limiter || createLimiter();
  const tries = deps.verifyTries == null ? 36 : deps.verifyTries, every = deps.verifyEveryMs == null ? 2500 : deps.verifyEveryMs;
  const supported = deps.supported !== false;
  let state = 'idle', message = '', lastExit = null, running = null;
  const set = (s, m) => { state = s; message = m || MESSAGES[s] || ''; };
  // diagnosis: isAdmin() -> true/false/null; adminLog = the elevated scripts' log (read only); userLog = a per-user copy of what happened (never written elevated)
  const isAdmin = deps.isAdmin || (() => null);
  const writeUserLog = (line) => {
    if (!deps.userLog) return;
    try {
      const fsx = deps.fs || require('fs');
      fsx.mkdirSync(require('path').dirname(deps.userLog), { recursive: true });
      try { if (fsx.statSync(deps.userLog).size > 65536) fsx.unlinkSync(deps.userLog); } catch { /* new file */ }
      fsx.appendFileSync(deps.userLog, new Date().toISOString() + ' ' + line + '\r\n');
    } catch { /* a log is only a convenience */ }
  };

  const cpuTemp = (s) => (s && s.cpu && Number(s.cpu.packageTemp) > 0 ? Math.round(Number(s.cpu.packageTemp)) : null);

  async function status() {
    let sensors = null;
    try { sensors = await platform.readSensors(); } catch { /* shown as unavailable */ }
    let taskInstalled = false;
    try { taskInstalled = !!platform.hasCollectorTask(); } catch { /* unknown = not installed */ }
    const sensorsAvailable = !!(sensors && sensors.available);
    const cpuTempC = cpuTemp(sensors);
    // only asked when it matters (task there, sensors not answering): hashing the shipped files is not free
    let installStale = false;
    if (taskInstalled && !(sensorsAvailable && cpuTempC != null) && !BUSY.has(state) && !RESULT.has(state)) {
      try { installStale = store.status().state === 'stale'; } catch { /* unknown = not stale */ }
    }
    const mode = cardMode({ state, sensorsAvailable, cpuTempC, taskInstalled, installStale, supported });
    return { ok: true, supported, mode, state, message, taskInstalled, sensorsAvailable, cpuTempC, busy: BUSY.has(state), exit: lastExit };
  }

  // elevated step for 'install' | 'remove': ONE prompt. Anchor current -> run sensors-run.ps1 from it; otherwise the one-time setup runs it as its second step.
  async function elevated(action) {
    const s = store.status();
    const sid = currentSid(deps);
    if (s.state === 'ok') {
      const r = await store.elevate('sensors-run.ps1', ['-Action', action === 'install' ? 'Install' : 'Remove', ...(sid ? ['-UserSid', sid] : [])], 300000);
      return { exit: r.ok ? 0 : (r.exit == null ? 1 : r.exit) };
    }
    const r = await store.setup(action === 'install' ? 'SensorsInstall' : 'SensorsRemove', sid);
    return { exit: r.ok ? 0 : (r.exit == null ? (r.declined ? 1 : 4) : r.exit) };
  }

  async function verify() {
    set('verifying');
    try { platform.resetCollectorTask(); } catch { /* ignore */ }
    try { platform.startCollector(); } catch { /* the app starts it again while the window is visible */ }
    let last = null;
    for (let i = 0; i < tries; i++) {
      await sleep(every);
      try { last = await platform.readSensors(); } catch { last = null; }
      if (last && last.available && cpuTemp(last) != null) return 'done';
    }
    return last && last.available ? 'partial' : 'failed';
  }

  async function flow(action) {
    const since = Date.now();
    const end = (s, m) => { set(s, m); writeUserLog(`sensors ${action}: exit ${lastExit == null ? '-' : lastExit} -> ${state}: ${message}`); };
    // the reason the elevated step gave (its log), shown instead of the generic "did not finish"
    const failed = () => {
      const why = deps.adminLog ? lastLogError(deps.adminLog, since, deps.readLog) : '';
      return end('failed', why ? `That did not finish: ${why}. Nothing unsafe was left behind. You can try again or undo it.` : undefined);
    };
    try {
      if (action === 'install' && !store.wanted().some((f) => f.rel === 'telemetry/collector.ps1')) return end('failed', 'This build does not include the sensor collector files.');
      // a standard user: say so up front, no prompt (the collector needs an administrator's rights; sensors-run.ps1 checks it again and exits 8)
      if (action === 'install' && isAdmin() === false) return end('needsAdmin');
      if (action === 'remove') { try { platform.stopCollector(); } catch { /* ignore */ } }
      const r = await elevated(action);
      lastExit = r.exit;
      try { platform.resetCollectorTask(); } catch { /* ignore */ }
      const m = mapExit(r.exit);
      if (m === 'declined') return end('declined');
      if (m === 'needsPwsh') return end('needsPwsh');
      if (m === 'needsAdmin') return end('needsAdmin');
      if (r.exit === 5) return end('failed', MESSAGES.noPrompt);
      if (m === 'failed') return failed();
      if (action === 'remove') {
        let still = false;
        try { still = !!platform.hasCollectorTask(); } catch { /* ignore */ }
        return still ? end('failed', 'The task is still there. Try again.') : end('removed');
      }
      const v = await verify();
      return v === 'failed' ? end('failed', 'Detailed sensors were installed, but the collector did not answer yet. Open PC Manager to check, or undo it.') : end(v);
    } catch (e) { return end('failed', e && e.message ? 'That did not finish: ' + e.message : undefined); }
  }

  // button actions. 'install' | 'remove' start the flow in the background and answer at once; 'dismiss' clears a finished result.
  async function act(action) {
    if (!supported) return { ok: false, message: 'Detailed sensors are for Windows.', code: 400 };
    if (action === 'dismiss') { if (!BUSY.has(state)) set('idle'); return status(); }
    if (action !== 'install' && action !== 'remove') return { ok: false, message: 'Say install, remove or dismiss.', code: 400 };
    if (BUSY.has(state) || running) return { ...(await status()), ok: false, busy: true, message: 'This is already running.' };
    const lim = limiter();
    if (!lim.ok) return { ok: false, ...lim, message: 'The permission prompt was just asked for. Wait ' + lim.retryAfterSec + ' seconds before trying again.' };
    set('running');
    lastExit = null;
    running = flow(action).finally(() => { running = null; });
    return { ...(await status()), started: true };
  }

  return { status, act, whenIdle: () => running || Promise.resolve(), _state: () => ({ state, message, lastExit }) };
}

let shared = null;
function defaults() {
  if (!shared) {
    const local = process.env.LOCALAPPDATA;   // not elevated: the per-user log only
    shared = create({ store: require('./trusted-store').defaultStore(), platform: require('../platform'), isAdmin: () => currentIsAdmin(), adminLog: adminLogFile(),
      userLog: local ? require('path').join(local, 'PC Manager', 'logs', 'sensor-setup.log') : '' });
  }
  return shared;
}

module.exports = { cardMode, mapExit, create, defaults, MESSAGES, currentIsAdmin, lastLogError };
