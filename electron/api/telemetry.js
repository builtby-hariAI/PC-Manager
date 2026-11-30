// Built by Hari - MIT License
'use strict';
// Read-only views of the collector's JSON files (sessions.json, records.json, crashes/). Same shapes as the old server-ext.ps1.
const fs = require('fs');
const path = require('path');
const platform = require('../platform');

function readJson(rel) {
  for (const dir of platform.telemetryDirs()) {
    try { return JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8')); } catch { /* try the next folder */ }
  }
  return null;
}

// no game titles ever leave the main process: only a launcher id or 'game'
const OK_GAME = new Set(['steam', 'epic', 'xbox', 'ea', 'ubisoft', 'battlenet', 'gog', 'riot', 'game', 'unknown', 'minecraft', 'rockstar']);
function noTitle(o) {
  if (!o || typeof o !== 'object') return o;
  const c = { ...o };
  for (const k of ['gameTitle', 'title', 'name', 'exe', 'process']) delete c[k];
  for (const k of ['game', 'value']) if (c[k] && !OK_GAME.has(String(c[k]).toLowerCase())) c[k] = 'game';
  return c;
}

function sessions() {
  const s = readJson('sessions.json'), live = readJson('live.json');
  const list = Array.isArray(s) ? s.map(noTitle) : [];
  const key = (x) => String(x.start || x.startTime || '');
  return { ok: true, sessions: list.slice(-200).sort((a, b) => key(b).localeCompare(key(a))), current: live ? noTitle(live.session) : null, count: list.length };
}

function records() {
  const r = readJson('records.json');
  if (!r) return { ok: false, available: false, message: 'No records yet.' };
  for (const k of ['mostPlayedGame', 'longestSession']) if (r[k]) r[k] = noTitle(r[k]);
  delete r.games;
  return r;
}

// /api/crashes (index) and /api/crashes?id=<id> (one report). The Windows event-log summary is not ported yet: events is [].
function crashes(query) {
  const id = query.get('id');
  if (id) {
    if (!/^[A-Za-z0-9_.-]{1,80}$/.test(id) || id.includes('..')) return { ok: false, message: 'bad id', code: 400 };
    return readJson(path.join('crashes', id + '.json')) || { ok: false, message: 'crash not found', code: 404 };
  }
  const ix = readJson(path.join('crashes', 'index.json'));
  let items = [];
  if (ix) items = Array.isArray(ix.crashes) ? ix.crashes : Array.isArray(ix.items) ? ix.items : Array.isArray(ix) ? ix : [];
  items = items.slice().sort((a, b) => String(b.time || '').localeCompare(String(a.time || '')));
  return { ok: true, generated: new Date().toISOString(), crashes: items, counts: {}, events: [], days: 7, collector: !!readJson('live.json') };
}

module.exports = { sessions, records, crashes };
