// Built by Hari - MIT License
'use strict';
// Settings store: JSON file in the app's userData folder. Same shape and validation rules as the old server-ext.ps1
// (Get-HGSettings / Set-HGSettings) so the page's settings code works unchanged. New key: ui["ui.showBuiltByHari"].
const fs = require('fs');
const path = require('path');

const DEFAULT_UI = { 'ui.showBuiltByHari': true };
let file = null;
let cache = null;
let fresh = false;   // true when this launch found no settings file: a brand-new install
const listeners = [];
const onChange = (f) => { listeners.push(f); };

function defaults() {
  return {
    appName: 'PC Manager', iconId: 'gift', theme: 'auto', accent: '#38d0ff', historyDays: 90,
    alerts: { enabled: true, gpuTempC: 84, cpuTempC: 86, diskFreePct: 10 },
    widget: { enabled: false },
    ui: { ...DEFAULT_UI },
  };
}

function init(dir) { file = path.join(dir, 'settings.json'); cache = null; fresh = !fs.existsSync(file); }
const isFresh = () => fresh;

function load() {
  if (cache) return cache;
  const d = defaults();
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const k of ['appName', 'iconId', 'theme', 'accent', 'historyDays']) if (k in s) d[k] = s[k];
    if (s.firstOpenDone !== undefined) d.firstOpenDone = !!s.firstOpenDone;
    if (s.alerts) Object.assign(d.alerts, s.alerts);
    if (s.widget && 'enabled' in s.widget) d.widget.enabled = !!s.widget.enabled;
    if (s.ui && typeof s.ui === 'object') for (const [k, v] of Object.entries(s.ui)) if (v !== null) d.ui[k] = v;
  } catch { /* first run or unreadable: defaults */ }
  cache = d;
  return d;
}

const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
function okVal(x, lvl) {
  if (x === null || typeof x === 'boolean' || typeof x === 'number') return true;
  if (typeof x === 'string') return x.length <= (lvl === 0 ? 200 : 120);
  if (lvl >= 2) return false;
  if (Array.isArray(x)) return x.length <= 40 && x.every((i) => okVal(i, lvl + 1));
  if (typeof x === 'object') {
    const e = Object.entries(x);
    return e.length <= 40 && e.every(([k, v]) => /^[\w .#()+/-]{1,60}$/.test(k) && okVal(v, lvl + 1));
  }
  return false;
}

function save(cur) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cur, null, 2));
  fs.renameSync(tmp, file);
}

// returns { ok, settings, ignored } or { ok:false, errors, code:400 }
function patch(body) {
  if (!body || typeof body !== 'object') return { ok: false, message: 'empty body', code: 400 };
  const cur = JSON.parse(JSON.stringify(load()));
  const err = [], ignored = [];
  for (const [k, v] of Object.entries(body)) {
    switch (k) {
      case 'appName':
        if (typeof v === 'string' && /^[A-Za-z0-9 '-]{1,40}$/.test(v.trim())) cur.appName = v.trim(); else err.push("appName: 1-40 letters, numbers, spaces, ' or -");
        break;
      case 'iconId': if (typeof v === 'string' && /^[a-z0-9-]{1,30}$/.test(v)) cur.iconId = v; else err.push('iconId: unknown icon'); break;
      case 'theme': if (['auto', 'dark', 'light'].includes(v)) { cur.theme = v; if (v !== 'auto') cur.ui['ui.themePicked'] = true; } else err.push('theme: auto, dark or light'); break;
      case 'accent': if (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) cur.accent = v; else err.push('accent: #rrggbb'); break;
      case 'historyDays': if (isInt(v, 0, 36500)) cur.historyDays = v; else err.push('historyDays: whole number 0 (forever) to 36500'); break;
      case 'alerts':
        for (const [q, qv] of Object.entries(v || {})) {
          if (q === 'enabled') { if (typeof qv === 'boolean') cur.alerts.enabled = qv; else err.push('alerts.enabled: true/false'); }
          else if (q === 'gpuTempC' || q === 'cpuTempC') { if (isInt(qv, 50, 110)) cur.alerts[q] = qv; else err.push('alerts.' + q + ': 50-110'); }
          else if (q === 'diskFreePct') { if (isInt(qv, 1, 50)) cur.alerts[q] = qv; else err.push('alerts.diskFreePct: 1-50'); }
          else ignored.push('alerts.' + q);
        }
        break;
      case 'widget':
        for (const [q, qv] of Object.entries(v || {})) {
          if (q !== 'enabled') ignored.push('widget.' + q); else if (typeof qv === 'boolean') cur.widget.enabled = qv; else err.push('widget.enabled: true/false');
        }
        break;
      case 'ui':
        for (const [q, qv] of Object.entries(v || {})) {
          if (!/^[A-Za-z0-9_.-]{1,40}$/.test(q)) { err.push('ui.' + q + ': bad key name'); continue; }
          if (qv === null) { delete cur.ui[q]; continue; }
          if (okVal(qv, 0)) cur.ui[q] = qv; else err.push('ui.' + q + ': text up to 200 chars, number, true/false, or a small list/object');
        }
        if (Object.keys(cur.ui).length > 80) err.push('ui: at most 80 keys');
        break;
      default: ignored.push(k);
    }
  }
  if (err.length) return { ok: false, message: 'Invalid settings', errors: err, ignored, code: 400 };
  save(cur); cache = cur;
  for (const f of listeners) { try { f(cur); } catch { /* a listener must not break saving */ } }
  return { ok: true, settings: cur, ignored };
}

// One time (Beta 3 upgraders): the old page wrote a dark theme for everyone, so a theme nobody hand-picked is cleared and the app follows Windows ("Match Windows").
// A theme counts as picked once the person chose light or dark themselves (ui["ui.themePicked"]). ui["ui.themeFix"] makes this run once.
function migrateTheme() {
  const ui = load().ui;
  if (ui['ui.themeFix'] === 1) return false;
  const body = { ui: { 'ui.themeFix': 1 } };
  if (ui['ui.themePicked'] !== true) { body.theme = 'auto'; body.ui['ui.windowTheme'] = null; }
  return patch(body).ok === true;
}

const showBuiltByHari = () => load().ui['ui.showBuiltByHari'] !== false;

module.exports = { init, load, patch, showBuiltByHari, onChange, isFresh, migrateTheme };
