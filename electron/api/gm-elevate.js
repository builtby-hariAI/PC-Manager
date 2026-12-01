// Built by Hari - MIT License
'use strict';
// Game Mode's ONE elevated step (pause / resume Windows Update, HKLM). Security review 5 (M1): the app no longer sends any code to the elevated process.
// It starts ONE elevated `powershell -File ProgramData\PCManager\trusted\gm-run.ps1 -Action Pause|Resume`. That script lives in an admin-owned folder (see
// trusted-store.js), re-verifies it, checks GameModeUpdates.ps1 against the pin written at setup and runs only that. The action is a two-value enum; no path,
// value or state from the user's profile is passed or read. The "previous values" for the resume live in an admin-owned file written by that script.
// When the anchor is missing or stale this refuses WITHOUT a prompt ({ ok:false, needsSetup:true }); the user runs the one-time admin setup (POST admin/setup).
const ACTIONS = new Set(['Pause', 'Resume']);
const SCRIPT = 'GameModeUpdates.ps1';

// the elevated command line (kept separate so tests can read it without running anything)
function elevateCommand(action, store) {
  if (!ACTIONS.has(action)) throw new Error('bad action');
  return store.runAsCommand(require('path').join(store.root, 'gm-run.ps1'), ['-Action', action]);
}

// Prompt-fatigue limit (security review 5, L9): the local API and a paired phone can switch Game Mode, and each switch may raise a UAC prompt. At most ONE prompt
// per action per MIN_GAP_MS; a request inside the window is refused without a prompt ({ rateLimited:true }) and Game Mode carries on without the Windows Update step.
const MIN_GAP_MS = 60 * 1000;

function createElevator(scriptDir, deps = {}) {
  const store = deps.store || require('./trusted-store').defaultStore(scriptDir);
  const now = deps.now || Date.now;
  const gap = deps.minGapMs == null ? MIN_GAP_MS : deps.minGapMs;
  const last = new Map();
  // action: 'Pause' | 'Resume'  ->  { ok, declined, needsSetup?, rateLimited? }
  return async function elevateUpdates(action) {
    if (!ACTIONS.has(action)) throw new Error('bad action');
    const t = now();
    if (last.has(action) && t - last.get(action) < gap) return { ok: false, rateLimited: true };
    last.set(action, t);
    return store.elevate('gm-run.ps1', ['-Action', action]);
  };
}

module.exports = { elevateCommand, createElevator, SCRIPT, ACTIONS };
