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
const HASHES = require('./hashes.json');   // SHA-256 of every fix script, baked into the app (node scripts/fix-hashes.js); the elevated side verifies against these
const OUT_MAX = 4000;
const ID_RE = /^[a-z0-9-]+$/;
const PARAM_RE = /^[^\r\n\0"`$;|&<>]*$/; // plain values only: paths, names
const PARAM_NAME_RE = /^[A-Za-z][A-Za-z0-9]*$/;   // parameter NAMES come from the catalog only
const RUN_RE = /^[0-9]{8}_[0-9]{6}$/;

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
    backupRoot: path.join(process.env.LOCALAPPDATA || __dirname, 'PC-Manager', 'fix-backups'),   // user-level fixes only
    // Admin fixes keep their backups/undo data and results HERE: created by the elevated side, writable by Administrators/SYSTEM only (Users: read).
    adminRoot: path.join(process.env.ProgramFiles || 'C:/Program Files', 'PCManager', 'fix-runs'),
    hashes: HASHES,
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

  // default elevation: ONE Start-Process -Verb RunAs, running an IN-MEMORY script (-EncodedCommand). There is no batch file, no manifest and no
  // script path that a same-user process could swap while the UAC prompt is open.
  const elevate = opts.elevate || (async ({ script }) => {
    const enc = Buffer.from(script, 'utf16le').toString('base64');
    if (enc.length > 30000) throw new Error('The admin batch is too large.');
    const cmd = `Start-Process -FilePath '${o.psPath}' -Verb RunAs -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${enc}'`;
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

  const pairsOf = (flat) => { const r = []; for (let i = 0; i < flat.length; i += 2) r.push([flat[i].slice(1), flat[i + 1]]); return r; };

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
      steps.push({ fix, script: fix.script, extra, pairs: pairsOf(extra) });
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

  // The elevated bootstrap (a string, never a file):
  //  1. fresh admin-only stage folder + admin-only run folder under Program Files\\PCManager (Users: read the results only),
  //  2. COPY each needed script (and _common.ps1) from the app into the stage, hash the COPIES against the baked SHA-256 table, refuse on mismatch,
  //  3. run only the staged copies; every BackupDir / undo data is inside the admin-only run folder (derived here, never taken from a manifest),
  //  4. write the result file, remove the stage.
  //  Undo mode additionally requires every undo folder to exist, be NO link and be owned by Administrators/SYSTEM before a script may read it.
  function bootstrap(steps, runId, resultFile, mode = 'run') {
    if (!RUN_RE.test(String(runId))) throw new Error('bad run id');
    const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
    for (const s of steps) {
      if (!ID_RE.test(String(s.id)) || !byId.has(s.id)) throw new Error('bad fix id');   // the id becomes a folder name: only catalog ids, never anything else
      for (const [n] of s.pairs || []) if (!PARAM_NAME_RE.test(n)) throw new Error('bad parameter name');
    }
    const need = [...new Set(['_common.ps1', ...steps.map((s) => s.script)])];
    const table = need.map((n) => { const h = o.hashes[n]; if (!h) throw new Error('No baked hash for ' + n + ': run node scripts/fix-hashes.js'); return `${q(n)} = ${q(h)}`; }).join('; ');
    const L = ['# Built by Hari - MIT License', "$ErrorActionPreference = 'Stop'",
      "$pcm = Join-Path $env:ProgramFiles 'PCManager'",
      "$stage = Join-Path $pcm ('.stage\\' + [guid]::NewGuid().ToString('N'))",
      `$run = Join-Path $pcm ('fix-runs\\' + ${q(runId)})`,
      `$src = ${q(o.scriptDir)}`,
      `$want = @{ ${table} }`,
      "$res = @()",
      "function Test-AdminDir($d) { $i = Get-Item -LiteralPath $d -Force -ErrorAction Stop; if (-not $i.PSIsContainer -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }; $sid = (Get-Acl -LiteralPath $d).GetOwner([Security.Principal.SecurityIdentifier]).Value; return (@('S-1-5-32-544', 'S-1-5-18') -contains $sid) }",
      "try {",
      "  if (-not ([IO.Path]::GetFullPath($run)).StartsWith($pcm + '\\fix-runs\\', [StringComparison]::OrdinalIgnoreCase)) { throw 'run folder is outside fix-runs' }",
      mode === 'undo' ? "  if (-not (Test-AdminDir $run)) { throw 'no admin-owned fix-run folder for this run: nothing was undone' }" : "  New-Item -ItemType Directory -Force -Path $run | Out-Null",
      "  New-Item -ItemType Directory -Force -Path $stage | Out-Null",
      "  icacls.exe $stage /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' /C /Q | Out-Null",
      mode === 'undo' ? '' : "  icacls.exe $run /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /C /Q | Out-Null",
      "  foreach ($n in $want.Keys) {",
      "    $d = Join-Path $stage $n; Copy-Item -LiteralPath (Join-Path $src $n) -Destination $d -Force",
      "    $b = [IO.File]::ReadAllBytes($d); $lat = [Text.Encoding]::GetEncoding(28591); $b = $lat.GetBytes($lat.GetString($b).Replace([string][char]13 + [string][char]10, [string][char]10))",
      "    $h = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-', '')",
      "    if ($h -ne $want[$n]) { throw ('hash mismatch: ' + $n + ' (the script was changed); nothing was run') }",
      "  }"];
    for (const s of steps) {
      // parameter names come from the catalog, values are ALWAYS quoted (a value that starts with '-' or holds '(' is never code)
      const args = [`-BackupDir $bd`, ...(s.pairs || []).map(([n, v]) => `-${n} ${q(v)}`)].join(' ');
      const guard = `$bd = [IO.Path]::GetFullPath((Join-Path $run ${q(s.id)})); if (-not $bd.StartsWith($run.TrimEnd('\\') + '\\', [StringComparison]::OrdinalIgnoreCase)) { throw 'undo folder is outside the run folder' }; ` +
        (mode === 'undo' ? `if (-not (Test-AdminDir $bd)) { throw 'no admin-owned undo data for this fix' }; ` : '');
      L.push(`  try { ${guard}$o = & (Join-Path $stage ${q(s.script)}) ${args} *>&1 | Out-String; $res += [pscustomobject]@{ id = ${q(s.id)}; ok = $true; out = $o } }`,
        `  catch { $res += [pscustomobject]@{ id = ${q(s.id)}; ok = $false; out = $_.Exception.Message } }`);
    }
    L.push("} catch { $res += [pscustomobject]@{ id = '*'; ok = $false; out = $_.Exception.Message } }",
      `finally { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue; if (Test-Path -LiteralPath $run) { ConvertTo-Json -InputObject @($res) -Compress | Set-Content -Encoding utf8 -LiteralPath (Join-Path $run ${q(resultFile)}) } }`);
    return L.join('\n') + '\n';
  }

  async function runElevated(steps, runId, resultFile, mode = 'run') {
    const runDir = path.join(o.adminRoot, runId);
    await elevate({ script: bootstrap(steps, runId, resultFile, mode), runDir, runId, resultFile });
    const rp = path.join(runDir, resultFile);
    let rows = null;
    try { rows = JSON.parse(String(o.fs.readFileSync(rp, 'utf8')).replace(/^\uFEFF/, '')); } catch { /* declined or crashed */ }
    if (rows) rows = [].concat(rows);
    if (rows && rows.some((r) => r.id === '*')) return { rows: [], batchError: String(rows.find((r) => r.id === '*').out || '') };
    return rows ? { rows } : null;
  }

  async function run(ids, params) {
    const { steps, skipped } = await plan(ids, params);
    const runId = stamp();
    const runDir = path.join(o.backupRoot, runId);
    o.fs.mkdirSync(runDir, { recursive: true });
    const results = [...skipped];
    const manifest = { runId, fixes: {} };
    for (const s of steps) s.backupDir = s.fix.admin ? path.join(o.adminRoot, runId, s.fix.id) : path.join(runDir, s.fix.id);   // admin fixes: admin-only folder

    for (const s of steps.filter((x) => !x.fix.admin)) {
      const r = await o.exec(o.psPath, psArgs(s.script, ['-BackupDir', s.backupDir, ...s.extra]), 1200000);
      results.push({ id: s.fix.id, status: r.exit === 0 ? 'done' : 'failed', admin: false, backupDir: s.backupDir, output: clip(r.out) });
    }
    const adm = steps.filter((x) => x.fix.admin);
    if (adm.length) {
      const er = await runElevated(adm.map((s) => ({ id: s.fix.id, script: s.script, pairs: s.pairs })), runId, 'result.json');
      for (const s of adm) {
        const row = er && er.rows.find((x) => x.id === s.fix.id);
        if (!er) results.push({ id: s.fix.id, status: 'cancelled', admin: true, message: 'Administrator permission was not given. Nothing was changed.' });
        else results.push({ id: s.fix.id, status: row && row.ok ? 'done' : 'failed', admin: true, backupDir: s.backupDir, output: clip(String((row && row.out) || er.batchError || '')) });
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

  // undo = import the saved registry backups / power plan for fixes whose undo.type is 'script'.
  // The manifest sits in a user-writable folder, so it is only an INDEX of which ids ran: an id counts only when it is a catalog id (strict regex), and
  // admin / undo type / every path are taken from the catalog and derived here. The elevated side reads only the admin-owned fix-runs\<runId>\<id> folders.
  async function undo(runId, ids) {
    if (!RUN_RE.test(String(runId))) return { ok: false, message: 'Bad run id.' };
    const runDir = path.join(o.backupRoot, runId);
    let manifest;
    try { manifest = JSON.parse(o.fs.readFileSync(path.join(runDir, 'manifest.json'), 'utf8')); } catch { return { ok: false, message: 'No saved backup for that run.' }; }
    const claimed = manifest && manifest.fixes && typeof manifest.fixes === 'object' ? Object.keys(manifest.fixes) : [];
    const only = Array.isArray(ids) ? ids.map(String) : null;
    const want = claimed.filter((id) => ID_RE.test(id) && byId.has(id) && (!only || only.includes(id)));
    const results = []; const adm = [];
    for (const id of want) {
      const fix = byId.get(id);
      if (fix.undo.type !== 'script') { results.push({ id, status: 'manual', message: fix.undo.steps }); continue; }
      if (fix.admin) { adm.push({ id, script: 'undo-generic.ps1', pairs: [] }); continue; }   // its data is in adminRoot/<runId>/<id>, derived by the elevated side
      const r = await o.exec(o.psPath, psArgs('undo-generic.ps1', ['-BackupDir', path.join(runDir, id)]), 120000);
      results.push({ id, status: r.exit === 0 ? 'undone' : 'failed', output: clip(r.out) });
    }
    if (adm.length) {
      const er = await runElevated(adm, runId, 'result-undo.json', 'undo');
      for (const s of adm) {
        const row = er && er.rows.find((x) => x.id === s.id);
        results.push({ id: s.id, status: !er ? 'cancelled' : row && row.ok ? 'undone' : 'failed', output: clip(String((row && row.out) || (er && er.batchError) || '')) });
      }
    }
    for (const r of results) log({ action: 'undo', runId, id: r.id, status: r.status });
    return { ok: results.every((r) => r.status === 'undone' || r.status === 'manual'), runId, results };
  }

  return { list, preview, run, undo };
}

module.exports = { createRunner };
