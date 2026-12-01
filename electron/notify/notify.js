// Built by Hari - MIT License
'use strict';
// Desktop notifications. Exactly three kinds (Hari's answers): update ready, high temperatures, problems (low disk space, a new crash).
// NO file-arrival notifications, ever. Thresholds are the existing settings.alerts block (gpuTempC, cpuTempC, diskFreePct), all configurable.
// One mute switch (ui["ui.muted"]) silences every sound cue: the toast sound here and the soft cues in the pages.
// Everything outside (the toast itself, sensor reads) is injected, so the tests run without Electron.
const KINDS = ['update', 'temps', 'problems'];
const COOLDOWN_MS = 10 * 60 * 1000;   // the same alert is not repeated within 10 minutes
const REARM_C = 3;                    // a temperature alert re-arms once the reading is 3 C below the limit
const SUSTAIN = 2;                    // two readings in a row over the limit (about a minute) before a temperature alert

// ui settings -> what is switched on (all on by default)
function prefs(s) {
  const ui = (s && s.ui) || {}, a = (s && s.alerts) || {};
  return {
    temps: a.enabled !== false && ui['ui.notify.temps'] !== false,
    problems: a.enabled !== false && ui['ui.notify.problems'] !== false,
    update: ui['ui.notify.update'] !== false,
    muted: ui['ui.muted'] === true,
    cpuTempC: Number.isFinite(a.cpuTempC) ? a.cpuTempC : 86,
    gpuTempC: Number.isFinite(a.gpuTempC) ? a.gpuTempC : 84,
    diskFreePct: Number.isFinite(a.diskFreePct) ? a.diskFreePct : 10,
  };
}

// pure: one reading -> alerts that are due (state remembers streaks and cooldowns)
function evaluate(reading, p, state, nowMs) {
  const out = [];
  const due = (key) => !(state.last[key] && nowMs - state.last[key] < COOLDOWN_MS);
  const fire = (key, kind, title, body) => { state.last[key] = nowMs; out.push({ key, kind, title, body }); };
  if (p.temps) {
    for (const [k, label, limit, v] of [['cpu', 'CPU', p.cpuTempC, reading.cpuTempC], ['gpu', 'Graphics card', p.gpuTempC, reading.gpuTempC]]) {
      if (!Number.isFinite(v)) continue;
      if (v >= limit) {
        state.streak[k] = (state.streak[k] || 0) + 1;
        if (state.streak[k] >= SUSTAIN && !state.hot[k] && due('t-' + k)) { state.hot[k] = true; fire('t-' + k, 'temps', `${label} is hot`, `${label} is at ${Math.round(v)} °C (limit ${limit} °C). Check the fans and airflow.`); }
      } else { state.streak[k] = 0; if (v <= limit - REARM_C) state.hot[k] = false; }
    }
  }
  if (p.problems) {
    for (const d of reading.drives || []) {
      if (!d || !(d.totalGB > 0)) continue;
      const pct = 100 * d.freeGB / d.totalGB;
      if (pct < p.diskFreePct && due('d-' + d.letter)) fire('d-' + d.letter, 'problems', `Drive ${d.letter} is almost full`, `Only ${Math.round(pct)}% (${Math.round(d.freeGB)} GB) is free. Open Cleanup to make room.`);
    }
    if (Number.isFinite(reading.crashCount)) {
      if (state.crashes != null && reading.crashCount > state.crashes) fire('crash', 'problems', 'Your PC had a problem', 'A crash or unexpected shutdown was recorded. Open the Health check to see what happened.');
      state.crashes = reading.crashCount;
    }
  }
  return out;
}

function create({ settings, notify, getReading, isGaming = () => false, now = Date.now, setTimer = setInterval, clearTimer = clearInterval }) {
  const state = { last: {}, streak: {}, hot: {}, crashes: null, pendingUpdate: null };
  let timer = null;
  const cur = () => prefs(settings());
  const send = (n) => { try { notify({ title: n.title, body: n.body, kind: n.kind, silent: cur().muted }); } catch { /* a failed toast must not break the app */ } };

  async function poll() {
    const p = cur();
    if (!p.temps && !p.problems) return [];
    let r; try { r = await getReading(); } catch { return []; }
    if (!r) return [];
    const alerts = evaluate(r, p, state, now());
    alerts.forEach(send);
    return alerts;
  }
  // "update ready" is never shown during a game: it waits and shows on the next poll or call after the game
  function updateReady(version) {
    if (!cur().update) return false;
    if (isGaming()) { state.pendingUpdate = version; return false; }
    send({ kind: 'update', title: 'Update ready', body: `PC Manager ${version} is ready. It installs the next time you start the app.` });
    state.pendingUpdate = null;
    return true;
  }
  const flushUpdate = () => (state.pendingUpdate && !isGaming() ? updateReady(state.pendingUpdate) : false);
  return {
    poll, updateReady, flushUpdate, prefs: cur, state,
    start(ms = 30000) { if (!timer) { timer = setTimer(() => { poll().then(flushUpdate, () => {}); }, ms); if (timer && timer.unref) timer.unref(); } },
    stop() { if (timer) { clearTimer(timer); timer = null; } },
  };
}

module.exports = { create, evaluate, prefs, KINDS, COOLDOWN_MS };
