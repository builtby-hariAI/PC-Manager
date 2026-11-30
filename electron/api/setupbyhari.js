// Built by Hari - MIT License
'use strict';
// "Set up by Hari" mode: a note from Hari, before/after tables and a changelog of what he changed on this PC.
// Hidden until unlocked with 5 quick taps on the app name (the page counts the taps and calls POST /api/setupbyhari/unlock).
// The content is a file Hari's setup writes: <userData>/set-up-by-hari.json
//   { "note": "text", "beforeAfter": { "intro": "...", "sections": [ {title, columns, rows} | {title, before, after} ] },
//     "changes": [ { date, area, what, where, undo } ] }
// (the same shapes as installer/before-after.example.json and installer/changes.example.json). Read-only: nothing here changes the PC.
const fs = require('fs');
const path = require('path');
const platform = require('../platform');
const settings = require('../settings');

const KEY = 'ui.setByHari';
const str = (v, n) => String(v == null ? '' : v).slice(0, n);
const arr = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);

// pure: shrink untrusted JSON to the shapes the page draws
function clean(j) {
  j = j && typeof j === 'object' ? j : {};
  const ba = j.beforeAfter && typeof j.beforeAfter === 'object' ? j.beforeAfter : {};
  const sections = arr(ba.sections, 20).map((s) => ({
    title: str(s && s.title, 80),
    columns: arr(s && s.columns, 6).map((c) => str(c, 40)),
    rows: arr(s && s.rows, 60).map((r) => arr(r, 6).map((c) => str(c, 120))),
    before: arr(s && s.before, 40).map((c) => str(c, 120)),
    after: arr(s && s.after, 40).map((c) => str(c, 120)),
  })).filter((s) => s.title || s.rows.length || s.before.length);
  const changes = arr(j.changes, 200).map((c) => ({ date: str(c && c.date, 10), area: str(c && c.area, 40), what: str(c && c.what, 200), where: str(c && c.where, 120), undo: str(c && c.undo, 160) })).filter((c) => c.what);
  return { note: str(j.note, 2000), beforeAfter: { intro: str(ba.intro, 300), sections }, changes };
}

const file = () => path.join(platform.userData(), 'set-up-by-hari.json');
function read() { try { return clean(JSON.parse(fs.readFileSync(file(), 'utf8').replace(/^﻿/, ''))); } catch { return clean(null); } }

const unlocked = () => settings.load().ui[KEY] === true;
function info() {
  const has = fs.existsSync(file());
  if (!unlocked()) return { ok: true, unlocked: false, hasContent: has };
  return { ok: true, unlocked: true, hasContent: has, ...read() };
}
function unlock(body) {
  const on = !(body && body.unlocked === false);
  const r = settings.patch({ ui: { [KEY]: on } });
  return r.ok ? { ok: true, unlocked: on } : r;
}

const note = () => (fs.existsSync(file()) ? read().note : '');   // Hari's note for the first-run welcome (shown even before the panel is unlocked)

module.exports = { info, unlock, clean, note, KEY };
