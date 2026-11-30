// Built by Hari - MIT License
'use strict';
// GET /api/bench/status: the saved benchmark results (bench/results.json) and the last run. Running a new benchmark is not in the
// Electron app yet, so `available` is false and nothing is ever "running"; the page then shows the saved results only.
const fs = require('fs');
const path = require('path');
const platform = require('../platform');
const { readJson, readText } = require('./common');

function lastJson(txt) { const l = String(txt || '').split(/\r?\n/).filter((x) => x.trim().startsWith('{')).pop(); try { return l ? JSON.parse(l) : null; } catch { return null; } }

function status(dir = path.join(platform.appDir(), 'bench')) {
  const res = readJson(path.join(dir, 'results.json'));
  const results = res ? (Array.isArray(res.results) ? res.results : Array.isArray(res) ? res : [res]) : [];
  const lastRun = lastJson(readText(path.join(dir, 'last-run.log')));
  return { ok: true, available: false, running: false, startedAt: null, exitCode: null, progress: null, lastRun, results, message: 'Running a new benchmark is not in the new app yet. Saved results are shown.' };
}

module.exports = { status, lastJson };
