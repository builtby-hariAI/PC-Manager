// Built by Hari - MIT License
'use strict';
// GET /api/codestats (port of the old Get-HGCodeStats): commits per day for a year, hours, streaks, lines, languages.
// Read-only and offline. Runs nothing but git, with a 5 s timeout per call. Cached 5 minutes.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const platform = require('../platform');
const { cached, ymd, isoLocal } = require('./common');

const SKIP = new Set(['node_modules', '.venv', 'venv', '__pycache__', 'bin', 'obj', 'dist', 'build', '.next', 'target']);
const LANG = {};
for (const [name, exts] of Object.entries({
  JavaScript: 'js mjs cjs jsx', TypeScript: 'ts tsx', Python: 'py', Jupyter: 'ipynb', Java: 'java', Kotlin: 'kt kts', C: 'c h', 'C++': 'cpp cc cxx hpp hh', 'C#': 'cs',
  Go: 'go', Rust: 'rs', Ruby: 'rb', PHP: 'php', Swift: 'swift', Dart: 'dart', Lua: 'lua', HTML: 'html htm', CSS: 'css scss sass less', PowerShell: 'ps1 psm1 psd1',
  Shell: 'sh bash zsh', Batch: 'bat cmd', SQL: 'sql', R: 'r', Docs: 'md markdown txt rst', Config: 'json yaml yml toml xml ini cfg', Vue: 'vue', Svelte: 'svelte',
  Haskell: 'hs', Scala: 'scala', MATLAB: 'm', Julia: 'jl', Assembly: 'asm s',
})) for (const e of exts.split(' ')) LANG[e] = name;

function git(repo, args, ms = 5000) {
  return new Promise((resolve) => {
    execFile('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=NUL', '-c', 'protocol.file.allow=never', '-C', repo, '-c', 'core.quotepath=off', '--no-pager', ...args],
      { timeout: ms, windowsHide: true, maxBuffer: 128 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1' } },
      (err, out) => resolve(err ? null : String(out)));
  });
}
const gitFound = () => new Promise((resolve) => execFile('git', ['--version'], { timeout: 4000, windowsHide: true }, (e) => resolve(!e)));

function findRepos(roots, maxDepth = 3) {
  const found = [];
  for (const root of roots) {
    const q = [[root, 0]];
    while (q.length) {
      const [dir, depth] = q.shift();
      if (!fs.existsSync(dir)) continue;
      if (fs.existsSync(path.join(dir, '.git'))) { found.push(dir); continue; }
      if (depth >= maxDepth) continue;
      let subs; try { subs = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const s of subs) if (s.isDirectory() && !s.name.startsWith('.') && !SKIP.has(s.name)) q.push([path.join(dir, s.name), depth + 1]);
    }
  }
  return found;
}

async function compute(roots, now = new Date()) {
  const hasGit = await gitFound();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(today); start.setDate(today.getDate() - 364);
  const dayCount = {}, weekAdd = {}, weekDel = {}, hours = new Array(24).fill(0), langFiles = {}, seen = new Set(), repoCommits = [], skipped = [];
  let total = 0, totalAdd = 0, totalDel = 0;
  const repos = hasGit ? findRepos(roots, 3) : [];
  const weekOf = (d) => { const w = new Date(d.getFullYear(), d.getMonth(), d.getDate()); w.setDate(w.getDate() - w.getDay()); return ymd(w); };
  for (const repo of repos) {
    const name = path.basename(repo);
    const log = await git(repo, ['log', '--all', '--since=1.year', '--pretty=format:%H|%ct|%s', '--numstat', '--no-renames']);
    if (log === null) skipped.push(name);
    let n = 0, wk = null, counted = false;
    for (const raw of (log || '').split('\n')) {
      const line = raw.replace(/\r$/, '');
      if (!line) continue;
      let m = /^([0-9a-f]{40})\|(\d+)\|/.exec(line);
      if (m) {
        counted = !seen.has(m[1]); seen.add(m[1]); wk = null;
        if (!counted) continue;
        const t = new Date(+m[2] * 1000), day = new Date(t.getFullYear(), t.getMonth(), t.getDate());
        if (day < start || day > today) { counted = false; continue; }
        const k = ymd(t);
        dayCount[k] = (dayCount[k] || 0) + 1; hours[t.getHours()]++; wk = weekOf(t); n++; total++;
      } else if (counted && wk && (m = /^(\d+|-)\t(\d+|-)\t/.exec(line))) {
        const a = m[1] === '-' ? 0 : +m[1], d = m[2] === '-' ? 0 : +m[2];
        weekAdd[wk] = (weekAdd[wk] || 0) + a; weekDel[wk] = (weekDel[wk] || 0) + d; totalAdd += a; totalDel += d;
      }
    }
    repoCommits.push({ name, commits: n });
    const lf = await git(repo, ['ls-files']);
    for (const f of (lf || '').split('\n')) {
      const t = f.trim(); if (!t) continue;
      const l = LANG[path.extname(t).slice(1).toLowerCase()] || 'Other';
      langFiles[l] = (langFiles[l] || 0) + 1;
    }
  }
  const days = []; let longest = 0, run = 0;
  for (let i = 0; i < 365; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const k = ymd(d), c = dayCount[k] || 0;
    days.push({ date: k, count: c });
    if (c > 0) { run++; longest = Math.max(longest, run); } else run = 0;
  }
  let current = 0, j = 364;
  if (days[j].count === 0) j--;
  while (j >= 0 && days[j].count > 0) { current++; j--; }
  const weeks = [];
  const w0 = new Date(start); w0.setDate(w0.getDate() - w0.getDay());
  for (let w = w0; w <= today; w = new Date(w.getFullYear(), w.getMonth(), w.getDate() + 7)) { const k = ymd(w); weeks.push({ week: k, added: weekAdd[k] || 0, removed: weekDel[k] || 0 }); }
  const repoList = repoCommits.sort((a, b) => b.commits - a.commits);
  return {
    ok: true, gitFound: hasGit, generatedAt: isoLocal(now), roots, repoCount: repos.length, repos: repoList, skipped, totalCommits: total, linesAdded: totalAdd, linesRemoved: totalDel,
    days, weeks, hours, busiestHour: total > 0 ? hours.indexOf(Math.max(...hours)) : null, streak: { current, longest },
    mostActiveRepo: repoList.length && repoList[0].commits > 0 ? repoList[0] : null,
    languages: Object.entries(langFiles).sort((a, b) => b[1] - a[1]).map(([name, f]) => ({ name, files: f })),
  };
}

const roots = () => ['Playground', 'Personal'].map((n) => path.join(platform.devDir(), n));
const codestats = () => cached('codestats|' + platform.devDir(), 300000, () => compute(roots()));

module.exports = { codestats, compute, findRepos };
