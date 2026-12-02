// Built by Hari - MIT License
'use strict';
// Desktop notifications. Exactly three kinds (Hari's answers): update ready, high temperatures, problems (low disk space, a new crash).
// NO file-arrival notifications, ever. Thresholds are the existing settings.alerts block (gpuTempC, cpuTempC, diskFreePct), all configurable.
// One mute switch (ui["ui.muted"]) silences every sound cue: the toast sound here and the soft cues in the pages.
// Everything outside (the toast itself, sensor reads, the state file, quiet hours) is injected, so the tests run without Electron.
//
// Calm rules (Hari: "the notifications are way too much"):
//  - The APP is the only thing that shows toasts. The sensor collector only records (alerts.json, crashes/); it never toasts.
//  - Never history or backlog: the first time this runs on a PC it takes a baseline (time + every crash already on file). Only crashes that
//    happen AFTER the baseline and were not seen before can notify. Coming back after a gap gives at most ONE toast for everything new.
//  - Only real crashes (Kernel-Power 41 / EventLog 6008 / BugCheck 1001, see api/crashclass.js) notify. Disk / NTFS / USB warnings never do.
//  - Grouped: one crash toast per batch, however many records the batch holds.
//  - Rate limited: at most one toast per channel (temps, disk, crash, update) every 10 minutes, and DAILY_CAP toasts a day in all.
//    A crash or update that is held back waits (still one toast); a temperature keeps being checked and shows once it is allowed.
//  - Quiet: nothing is shown while Windows says the user should not be disturbed (Focus Assist quiet hours, presentation, full-screen game,
//    locked); crash / update wait for the quiet time to end. Windows Focus Assist also hides app toasts on its own.
//  - Low disk space: once per drive until it recovers, at most once a day per drive.
//  - The toast itself replaces the previous one of the same channel (see toast.js), so they never stack.
const crashclass = require('../api/crashclass');

const KINDS = ['update', 'temps', 'problems'];
const CHANNELS = ['temps', 'disk', 'crash', 'update'];
const COOLDOWN_MS = 10 * 60 * 1000;   // one toast per channel per 10 minutes
const DAILY_CAP = 6;                  // toasts per local day, all channels together
const DISK_REPEAT_MS = 24 * 60 * 60 * 1000;
const DISK_REARM_PCT = 2;             // a low-disk alert re-arms once free space is 2 points above the limit
const REARM_C = 3;                    // a temperature alert re-arms once the reading is 3 C below the limit
const SUSTAIN = 2;                    // two readings in a row over the limit (about a minute) before a temperature alert
const SEEN_MAX = 500;
// SHQueryUserNotificationState: 1 not present (locked / screen saver), 2 busy (full screen), 3 D3D full screen, 4 presentation mode,
// 5 accepts notifications, 6 quiet time (Focus Assist / first hour after setup), 7 a full-screen Store app
const QUIET_QUNS = new Set([1, 2, 3, 4, 6, 7]);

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

const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const timeOf = (c) => { const t = Date.parse(c && c.time); return Number.isFinite(t) ? t : null; };

// persisted part of the state (baseline, crashes already seen, rate limits). Anything unreadable starts fresh = a new baseline.
function restore(saved, nowMs) {
  const s = saved && typeof saved === 'object' && Number.isFinite(saved.baselineAt) ? saved : null;
  if (!s) return { v: 1, baselineAt: nowMs, seen: [], lastByChannel: {}, day: dayOf(nowMs), dayCount: 0, disk: {}, lastUpdateVersion: null, firstRun: true };
  return {
    v: 1, baselineAt: s.baselineAt, seen: Array.isArray(s.seen) ? s.seen.map(String).slice(-SEEN_MAX) : [],
    lastByChannel: s.lastByChannel && typeof s.lastByChannel === 'object' ? { ...s.lastByChannel } : {},
    day: typeof s.day === 'string' ? s.day : dayOf(nowMs), dayCount: Number.isFinite(s.dayCount) ? s.dayCount : 0,
    disk: s.disk && typeof s.disk === 'object' ? { ...s.disk } : {},
    lastUpdateVersion: typeof s.lastUpdateVersion === 'string' ? s.lastUpdateVersion : null, firstRun: false,
  };
}

/** pure: the crash entries that may notify now. Real crashes only (crashclass), at or after the baseline, not seen before. */
function newCrashes(list, persist) {
  const seen = new Set(persist.seen);
  return (Array.isArray(list) ? list : []).filter((c) => {
    if (!c || c.simulated || c.id == null || seen.has(String(c.id))) return false;
    const t = timeOf(c);
    return t != null && t >= persist.baselineAt && crashclass.category(c) === 'crash';
  });
}

/** pure-ish: may a toast on this channel go out now? (per-channel cooldown + daily cap; rolls the day counter over) */
function allowed(channel, persist, nowMs) {
  if (persist.day !== dayOf(nowMs)) { persist.day = dayOf(nowMs); persist.dayCount = 0; }
  if (persist.dayCount >= DAILY_CAP) return false;
  const last = persist.lastByChannel[channel];
  return !(Number.isFinite(last) && nowMs >= last && nowMs - last < COOLDOWN_MS);
}
function spend(channel, persist, nowMs) { persist.lastByChannel[channel] = nowMs; persist.dayCount += 1; }

function crashToast(n) {
  return { title: 'Your PC shut down unexpectedly',
    body: n === 1 ? 'Windows recorded an unexpected shutdown. Open Diagnostics to see what happened.'
      : `Windows recorded ${n} unexpected shutdowns. Open Diagnostics to see what happened.` };
}

function create({ settings, notify, getReading, isGaming = () => false, isQuiet = async () => false, store = null, now = Date.now, setTimer = setInterval, clearTimer = clearInterval }) {
  let saved = null; if (store) { try { saved = store.load(); } catch { saved = null; } }
  const persist = restore(saved, now());
  const state = { streak: {}, hot: {}, pendingUpdate: null, persist, primed: false };
  let timer = null;
  const cur = () => prefs(settings());
  const save = () => { if (!store) return; try { const { firstRun, ...keep } = persist; store.save(keep); } catch { /* an unwritable state file must not break the app */ } };
  const send = (n) => { try { notify({ title: n.title, body: n.body, kind: n.kind, channel: n.channel, silent: cur().muted }); } catch { /* a failed toast must not break the app */ } };
  const quietNow = async () => { try { const q = await isQuiet(); return q === true || QUIET_QUNS.has(Number(q)); } catch { return false; } };

  // the first reading ever on this PC (no state file): every crash already on file is history, never a toast
  function prime(reading) {
    if (state.primed) return;
    state.primed = true;
    if (!persist.firstRun) return;
    for (const c of (reading && reading.crashes) || []) if (c && c.id != null) persist.seen.push(String(c.id));
    persist.seen = persist.seen.slice(-SEEN_MAX);
    persist.firstRun = false;
    save();
  }

  // Each evaluate* returns candidates; nothing is spent or marked until commit(), which runs only when the toast really goes out.
  function evaluateTemps(reading, p, cand) {
    for (const [k, label, limit, v] of [['cpu', 'CPU', p.cpuTempC, reading.cpuTempC], ['gpu', 'Graphics card', p.gpuTempC, reading.gpuTempC]]) {
      if (!Number.isFinite(v)) continue;
      if (v >= limit) {
        state.streak[k] = (state.streak[k] || 0) + 1;
        if (state.streak[k] >= SUSTAIN && !state.hot[k]) {
          cand.push({ key: 't-' + k, kind: 'temps', channel: 'temps', title: `${label} is hot`, body: `${label} is at ${Math.round(v)} °C (limit ${limit} °C). Check the fans and airflow.`,
            commit: () => { state.hot[k] = true; } });
        }
      } else { state.streak[k] = 0; if (v <= limit - REARM_C) state.hot[k] = false; }
    }
  }

  function evaluateDisk(reading, p, t, cand) {
    for (const d of reading.drives || []) {
      if (!d || !(d.totalGB > 0) || !d.letter) continue;
      const pct = 100 * d.freeGB / d.totalGB, k = String(d.letter).toUpperCase(), told = persist.disk[k];
      if (pct >= p.diskFreePct + DISK_REARM_PCT) { if (told) delete persist.disk[k]; continue; }
      if (pct >= p.diskFreePct) continue;
      if (Number.isFinite(told) && t >= told && t - told < DISK_REPEAT_MS) continue;   // told once: waits until it recovers or a day passes
      cand.push({ key: 'd-' + k, kind: 'problems', channel: 'disk', title: `Drive ${k} is almost full`, body: `Only ${Math.round(pct)}% (${Math.round(d.freeGB)} GB) is free. Open Cleanup to make room.`,
        commit: () => { persist.disk[k] = t; } });
    }
  }

  function evaluateCrashes(reading, cand) {
    const batch = newCrashes(reading.crashes, persist);                    // held back below = still unseen, so it shows (once) later
    if (!batch.length) return;
    cand.push({ key: 'crash', kind: 'problems', channel: 'crash', count: batch.length, ...crashToast(batch.length),
      commit: () => { for (const c of batch) persist.seen.push(String(c.id)); persist.seen = persist.seen.slice(-SEEN_MAX); } });
  }

  async function poll() {
    const p = cur();
    if (!p.temps && !p.problems) return [];
    let r; try { r = await getReading(); } catch { return []; }
    if (!r) return [];
    prime(r);
    const t = now(), cand = [];
    if (p.temps) evaluateTemps(r, p, cand);
    if (p.problems) { evaluateDisk(r, p, t, cand); evaluateCrashes(r, cand); }
    const due = cand.filter((c) => allowed(c.channel, persist, t));
    if (!due.length) return [];
    if (await quietNow()) return [];                                         // asked only when something is due; nothing shows in quiet time
    const out = [];
    for (const c of due) {
      if (!allowed(c.channel, persist, t)) continue;                         // one per channel per poll, and the daily cap
      c.commit(); spend(c.channel, persist, t);
      const { commit, ...toast } = c; out.push(toast);
    }
    save();
    out.forEach(send);
    return out;
  }

  // "update ready" is never shown during a game: it waits and shows on the next poll or call afterwards. Once per version.
  function updateReady(version) {
    if (!cur().update) return false;
    if (isGaming()) { state.pendingUpdate = version; return false; }
    if (persist.lastUpdateVersion === version) { state.pendingUpdate = null; return false; }
    const t = now();
    if (!allowed('update', persist, t)) { state.pendingUpdate = version; return false; }
    spend('update', persist, t); persist.lastUpdateVersion = version; save();
    send({ kind: 'update', channel: 'update', title: 'Update ready', body: `PC Manager ${version} is ready. It installs the next time you start the app.` });
    state.pendingUpdate = null;
    return true;
  }
  const flushUpdate = () => (state.pendingUpdate && !isGaming() ? updateReady(state.pendingUpdate) : false);
  async function tick() { await poll(); if (state.pendingUpdate && !(await quietNow())) flushUpdate(); }
  return {
    poll, tick, updateReady, flushUpdate, prefs: cur, state,
    start(ms = 30000) { if (!timer) { timer = setTimer(() => { tick().catch(() => {}); }, ms); if (timer && timer.unref) timer.unref(); } },
    stop() { if (timer) { clearTimer(timer); timer = null; } },
  };
}

/** JSON file store for the persisted state (main.js passes <userData>/notify-state.json). */
function fileStore(file, fs = require('fs')) {
  return {
    load: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    save: (o) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(o)); fs.renameSync(tmp, file); },
  };
}

module.exports = { create, prefs, newCrashes, allowed, fileStore, KINDS, CHANNELS, COOLDOWN_MS, DAILY_CAP, QUIET_QUNS };
