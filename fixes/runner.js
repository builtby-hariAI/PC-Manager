// Built by Hari - MIT License
'use strict';
// Fix runner. Requests carry fix ids only (never a command); the scripts are the fixed files in fixes/ps.
//   preview(ids)  -> runs each script with -WhatIf (never elevates, never changes anything)
//   run(ids)      -> non-admin fixes one by one, all admin fixes in ONE elevated batch (one UAC prompt)
//   undo(runId)   -> restores from the backup folder of that run (reversible-by-script fixes only)
// Every external effect goes through injected functions (exec, elevate, fs), so tests use fakes.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const CATALOG = require('./catalog.json');
const OUT_MAX = 4000;
const ID_RE = /^[a-z0-9-]+$/;
const PARAM_RE = /^[^\r\n\0"`$;|&<>]*$/; // plain values only: paths, names

function defaultExec(file, args, ms) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: ms || 600000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, out, errOut) => resolve({ out: String(out || '') + String(errOut || ''), exit: err ? (typeof err.code === 'number' ? err.code : 1) : 0 }));
  });
}

function createRunner(opts = {}) {
  const win = process.env.WINDIR || 'C:/Windows';
  const o = {
    catalog: CATALOG.fixes,
    platform: process.platform === 'darwin' ? 'mac' : 'windows',
    psPath: path.join(win, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    scriptDir: path.join(__dirname, 'ps'),
    backupRoot: path.join(process.env.LOCALAPPDATA || __dirname, 'PC-Manager', 'fix-backups'),
    logFile: path.join(process.env.LOCALAPPDATA || __dirname, 'PC-Manager', 'actions.log'),
    exec: defaultExec,
    detect: async () => false, // detect('hariai-installed') -> boolean
    now: () => new Date(),
    fs,
    ...opts,
  };
  const byId = new Map(o.catalog.map((f) => [f.id, f]));
  const psArgs = (script, args) => ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(o.scriptDir, script), ...args];
  const clip = (t) => (t.length > OUT_MAX ? t.slice(-OUT_MAX) : t);
  const stamp = () => o.now().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '_');

  // default elevation: ONE Start-Process -Verb RunAs for the whole batch script
  const elevate = opts.elevate || (async (batchPath) => {
    const cmd = `Start-Process -FilePath '${o.psPath}' -Verb RunAs -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','"${batchPath.replace(/'/g, "''")}"'`;   // real double quotes: Start-Process joins ArgumentList with spaces, an unquoted path with a space breaks
    return o.exec(o.psPath, ['-NoProfile', '-Command', cmd], 1800000);
  });

  function log(entry) {
    try {
      o.fs.mkdirSync(path.dirname(o.logFile), { recursive: true });
      o.fs.appendFileSync(o.logFile, JSON.stringify({ ts: o.now().toISOString(), source: 'fixes', ...entry }) + '\n');
    } catch { /* logging must never break a fix */ }
  }

  function paramArgs(fix, params) {
    const out = [];
    for (const p of fix.params || []) {
      const v = params && params[p];
      if (v == null || v === '') return null;
      if (!PARAM_RE.test(String(v))) throw new Error(`bad value for ${p}`);
      out.push('-' + p, String(v));
    }
    return out;
  }

  // sort ids into runnable steps and skipped (with a plain reason)
  async function plan(ids, params) {
    const steps = []; const skipped = [];
    for (const id of ids) {
      const fix = ID_RE.test(String(id)) ? byId.get(id) : null;
      if (!fix) { skipped.push({ id, status: 'unknown', message: 'Not a known fix.' }); continue; }
      if (!fix.platforms.includes(o.platform) || fix.implemented === false) { skipped.push({ id, status: 'unavailable', message: 'Not available on this system yet.' }); continue; }
      if (fix.requires && !(await o.detect(fix.requires))) { skipped.push({ id, status: 'unavailable', message: 'Needs ' + fix.requires.replace(/-/g, ' ') + '.' }); continue; }
      const extra = paramArgs(fix, params && params[id]);
      if (!extra) { skipped.push({ id, status: 'needs-input', message: 'Needs: ' + fix.params.join(', ') + '.' }); continue; }
      steps.push({ fix, script: fix.script, extra });
    }
    return { steps, skipped };
  }

  const list = ({ triggers } = {}) => o.catalog.filter((f) => f.platforms.includes(o.platform) &&
    (!triggers || !triggers.length || f.triggers.some((t) => triggers.includes(t))));

  async function preview(ids, params) {
    const { steps, skipped } = await plan(ids, params);
    const results = [...skipped];
    for (const s of steps) {
      const r = await o.exec(o.psPath, psArgs(s.script, ['-WhatIf', ...s.extra]), 120000);
      results.push({ id: s.fix.id, status: r.exit === 0 ? 'preview' : 'failed', admin: s.fix.admin, output: clip(r.out) });
    }
    return { ok: true, dryRun: true, adminCount: steps.filter((s) => s.fix.admin).length, results };
  }

  // one elevated .ps1 that runs each step, catches errors, and writes result.json
  function batchScript(steps, runDir) {
    const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
    const lines = ['# Built by Hari - MIT License', "$ErrorActionPreference = 'Continue'", '$res = @()'];
    for (const s of steps) {
      const args = [`-BackupDir ${q(s.backupDir)}`, ...s.args.map((a) => (a.startsWith('-') ? a : q(a)))].join(' ');
      lines.push(`try { $o = & ${q(path.join(o.scriptDir, s.script))} ${args} *>&1 | Out-String; $res += [pscustomobject]@{ id = ${q(s.id)}; ok = $true; out = $o } }`,
        `catch { $res += [pscustomobject]@{ id = ${q(s.id)}; ok = $false; out = $_.Exception.Message } }`);
    }
    lines.push(`ConvertTo-Json -InputObject @($res) -Compress | Set-Content -Encoding utf8 -Path ${q(path.join(runDir, 'result.json'))}`);
    return lines.join('\n') + '\n';
  }

  async function runElevated(steps, runDir, name) {
    const batchPath = path.join(runDir, name);
    o.fs.writeFileSync(batchPath, batchScript(steps, runDir));
    await elevate(batchPath);
    const rp = path.join(runDir, 'result.json');
    let rows = null;
    try { rows = JSON.parse(String(o.fs.readFileSync(rp, 'utf8')).replace(/^\uFEFF/, '')); o.fs.rmSync(rp, { force: true }); } catch { /* declined or crashed */ }
    return rows ? [].concat(rows) : null;
  }

  async function run(ids, params) {
    const { steps, skipped } = await plan(ids, params);
    const runId = stamp();
    const runDir = path.join(o.backupRoot, runId);
    o.fs.mkdirSync(runDir, { recursive: true });
    const results = [...skipped];
    const manifest = { runId, fixes: {} };
    for (const s of steps) s.backupDir = path.join(runDir, s.fix.id);

    for (const s of steps.filter((x) => !x.fix.admin)) {
      const r = await o.exec(o.psPath, psArgs(s.script, ['-BackupDir', s.backupDir, ...s.extra]), 1200000);
      results.push({ id: s.fix.id, status: r.exit === 0 ? 'done' : 'failed', admin: false, backupDir: s.backupDir, output: clip(r.out) });
    }
    const adm = steps.filter((x) => x.fix.admin);
    if (adm.length) {
      const rows = await runElevated(adm.map((s) => ({ id: s.fix.id, script: s.script, backupDir: s.backupDir, args: s.extra })), runDir, 'admin-batch.ps1');
      for (const s of adm) {
        const row = rows && rows.find((x) => x.id === s.fix.id);
        if (!rows) results.push({ id: s.fix.id, status: 'cancelled', admin: true, message: 'Administrator permission was not given. Nothing was changed.' });
        else results.push({ id: s.fix.id, status: row && row.ok ? 'done' : 'failed', admin: true, backupDir: s.backupDir, output: clip(String((row && row.out) || '')) });
      }
    }
    for (const r of results) {
      const fix = byId.get(r.id);
      if (r.status === 'done' && fix) manifest.fixes[r.id] = { backupDir: r.backupDir, admin: fix.admin, undo: fix.undo.type };
      log({ action: 'fix', runId, id: r.id, status: r.status, admin: !!(fix && fix.admin), reversible: !!(fix && fix.reversible), backupDir: r.backupDir || null, message: r.message || null });
    }
    o.fs.writeFileSync(path.join(runDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    return { ok: results.every((r) => r.status === 'done'), runId, results };
  }

  // undo = import the saved registry backups / power plan for fixes whose undo.type is 'script'
  async function undo(runId, ids) {
    if (!/^[0-9]{8}_[0-9]{6}$/.test(String(runId))) return { ok: false, message: 'Bad run id.' };
    const runDir = path.join(o.backupRoot, runId);
    let manifest;
    try { manifest = JSON.parse(o.fs.readFileSync(path.join(runDir, 'manifest.json'), 'utf8')); } catch { return { ok: false, message: 'No saved backup for that run.' }; }
    const want = Object.keys(manifest.fixes).filter((id) => !ids || ids.includes(id));
    const results = []; const adm = [];
    for (const id of want) {
      const m = manifest.fixes[id];
      if (m.undo !== 'script') { results.push({ id, status: 'manual', message: byId.get(id).undo.steps }); continue; }
      if (m.admin) { adm.push({ id, script: 'undo-generic.ps1', backupDir: m.backupDir, args: [] }); continue; }
      const r = await o.exec(o.psPath, psArgs('undo-generic.ps1', ['-BackupDir', m.backupDir]), 120000);
      results.push({ id, status: r.exit === 0 ? 'undone' : 'failed', output: clip(r.out) });
    }
    if (adm.length) {
      const rows = await runElevated(adm, runDir, 'admin-undo.ps1');
      for (const s of adm) {
        const row = rows && rows.find((x) => x.id === s.id);
        results.push({ id: s.id, status: !rows ? 'cancelled' : row && row.ok ? 'undone' : 'failed', output: clip(String((row && row.out) || '')) });
      }
    }
    for (const r of results) log({ action: 'undo', runId, id: r.id, status: r.status });
    return { ok: results.every((r) => r.status === 'undone' || r.status === 'manual'), runId, results };
  }

  return { list, preview, run, undo };
}

module.exports = { createRunner };
