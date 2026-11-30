// Built by Hari - MIT License
'use strict';
// Uses a fake PowerShell + fake elevation. Nothing here runs a real fix.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createRunner } = require('../runner');
const { fixes } = require('../catalog.json');

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-fixes-'));
  const calls = []; const elevated = [];
  const exec = async (file, args) => { calls.push({ file, args }); return { out: 'What if: ok', exit: 0 }; };
  const elevate = async ({ script, runDir, resultFile }) => {
    elevated.push(script);
    if (extra.decline) return;
    const ids = [...script.matchAll(/id = '([a-z0-9-]+)'; ok = \$true/g)].map((m) => m[1]);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, resultFile), JSON.stringify([...new Set(ids)].map((id) => ({ id, ok: true, out: 'fine' }))));
  };
  const r = createRunner({ exec, elevate, platform: 'windows', backupRoot: path.join(dir, 'bk'), adminRoot: path.join(dir, 'admin-runs'), logFile: path.join(dir, 'actions.log'),
    detect: async (n) => !!extra.hariai && n === 'hariai-installed', now: () => new Date('2026-11-30T10:00:00Z') });
  return { r, dir, calls, elevated };
}
const logLines = (dir) => fs.readFileSync(path.join(dir, 'actions.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const bdir = (c) => c.args[c.args.indexOf('-BackupDir') + 1];

test('catalog is complete and every script exists with a header', () => {
  const ids = new Set();
  for (const f of fixes) {
    assert.ok(!ids.has(f.id), 'duplicate ' + f.id); ids.add(f.id);
    for (const k of ['title', 'what', 'why', 'risk', 'platforms', 'triggers', 'undo']) assert.ok(f[k], f.id + ' missing ' + k);
    assert.ok(['low', 'medium', 'high'].includes(f.risk));
    assert.strictEqual(typeof f.admin, 'boolean'); assert.strictEqual(typeof f.reversible, 'boolean');
    assert.ok(f.undo.steps, f.id + ' needs undo steps');
    if (f.platforms.includes('windows')) {
      const t = fs.readFileSync(path.join(__dirname, '..', 'ps', f.script), 'utf8');
      assert.ok(t.startsWith('# Built by Hari - MIT License'));
      assert.ok(/SupportsShouldProcess/.test(t), f.id + ' must support -WhatIf');
    } else assert.strictEqual(f.implemented, false);
    if (f.undo.type === 'script') assert.ok(fs.existsSync(path.join(__dirname, '..', 'ps', f.undo.script)));
  }
  assert.ok(fixes.length >= 10);
});

test('list filters by platform and trigger', () => {
  const { r } = setup();
  assert.ok(r.list().every((f) => f.platforms.includes('windows')));
  assert.deepStrictEqual(r.list({ triggers: ['dns'] }).map((f) => f.id), ['flush-dns']);
});

test('preview passes -WhatIf, never elevates, never writes the log or backups', async () => {
  const { r, calls, elevated, dir } = setup();
  const out = await r.preview(['startup-apps-off', 'sfc-scan']);
  assert.strictEqual(out.dryRun, true); assert.strictEqual(out.adminCount, 1);
  assert.strictEqual(calls.length, 2); assert.strictEqual(elevated.length, 0);
  assert.ok(calls.every((c) => c.args.includes('-WhatIf')));
  assert.ok(!fs.existsSync(path.join(dir, 'actions.log')));
  assert.ok(!fs.existsSync(path.join(dir, 'bk')));
});

test('run: user fixes run directly, admin fixes share ONE elevation, all logged', async () => {
  const { r, calls, elevated, dir } = setup();
  const out = await r.run(['flush-dns', 'sfc-scan', 'dism-restorehealth', 'windows-update-reset']);
  assert.strictEqual(out.ok, true);
  assert.strictEqual(calls.length, 1);
  assert.ok(!calls[0].args.includes('-WhatIf'));
  assert.strictEqual(elevated.length, 1);
  const batch = elevated[0];   // the in-memory elevated script
  for (const s of ['sfc-scan', 'dism-restorehealth', 'windows-update-reset']) assert.ok(batch.includes(s + '.ps1'));
  assert.ok(batch.includes('-BackupDir'));
  const log = logLines(dir);
  assert.strictEqual(log.length, 4); assert.ok(log.every((l) => l.status === 'done' && l.action === 'fix'));
  assert.ok(fs.existsSync(path.join(dir, 'bk', out.runId, 'manifest.json')));
});

test('run: every script gets its own BackupDir inside the run folder', async () => {
  const { r, calls } = setup();
  const out = await r.run(['startup-apps-off', 'game-bar-capture-off']);
  for (const c of calls) assert.ok(bdir(c).includes(out.runId));
  assert.notStrictEqual(bdir(calls[0]), bdir(calls[1]));
});

test('declined UAC: admin fixes are cancelled, others still run', async () => {
  const { r, dir } = setup({ decline: true });
  const out = await r.run(['flush-dns', 'sfc-scan']);
  assert.strictEqual(out.results.find((x) => x.id === 'sfc-scan').status, 'cancelled');
  assert.strictEqual(out.results.find((x) => x.id === 'flush-dns').status, 'done');
  assert.ok(logLines(dir).some((l) => l.status === 'cancelled'));
});

test('unknown, mac, gated and incomplete fixes are skipped, not run', async () => {
  const { r, calls, elevated } = setup();
  const out = await r.run(['rm -rf', 'nope', 'flush-dns-mac', 'ollama-folder-fix']);
  assert.deepStrictEqual(out.results.map((x) => x.status), ['unknown', 'unknown', 'unavailable', 'unavailable']);
  assert.strictEqual(calls.length + elevated.length, 0);
  const g = setup({ hariai: true });
  assert.strictEqual((await g.r.run(['ollama-folder-fix'])).results[0].status, 'needs-input');
  const o3 = await g.r.run(['ollama-folder-fix'], { 'ollama-folder-fix': { ModelsDir: 'D:\\Models', ToolkitScript: 'C:\\t\\ollama-db-set.py' } });
  assert.strictEqual(o3.results[0].status, 'done');
  assert.ok(g.calls[0].args.includes('D:\\Models'));
});

test('parameter values cannot smuggle commands', async () => {
  const g = setup({ hariai: true });
  await assert.rejects(() => g.r.run(['ollama-folder-fix'], { 'ollama-folder-fix': { ModelsDir: 'D:\\x"; calc;"', ToolkitScript: 'a' } }));
});

test('failed script is reported as failed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-fixes-'));
  const bad = createRunner({ exec: async () => ({ out: 'boom', exit: 1 }), platform: 'windows', backupRoot: path.join(dir, 'bk'), logFile: path.join(dir, 'a.log') });
  const out = await bad.run(['flush-dns']);
  assert.strictEqual(out.ok, false); assert.strictEqual(out.results[0].status, 'failed');
});

test('undo: script fixes restore from backup, manual ones return steps, admin undo is one elevation', async () => {
  const { r, calls, elevated, dir } = setup();
  const run = await r.run(['startup-apps-off', 'delivery-optimization-lan', 'temp-cleanup-recycle']);
  calls.length = 0;
  const u = await r.undo(run.runId);
  assert.strictEqual(u.ok, true);
  const by = Object.fromEntries(u.results.map((x) => [x.id, x]));
  assert.strictEqual(by['startup-apps-off'].status, 'undone');
  assert.strictEqual(by['temp-cleanup-recycle'].status, 'manual');
  assert.strictEqual(by['delivery-optimization-lan'].status, 'undone');
  assert.ok(calls[0].args.some((a) => a.endsWith('undo-generic.ps1')));
  assert.strictEqual(elevated.length, 2);
  assert.ok(logLines(dir).some((l) => l.action === 'undo'));
  assert.strictEqual((await r.undo('../x')).ok, false);
});

test('every Windows fix script really changes something, is complete, and parses (a truncated script must fail the build)', () => {
  const CHANGE = /(Set-RegDwordSafe|New-ItemProperty|Set-ItemProperty|Remove-ItemProperty|Remove-Item|Clear-DnsClientCache|Clear-RecycleBin|powercfg|\bsfc\b|DISM|Stop-Service|Start-Service|Restart-Service|Set-Service|Disable-|Enable-|Rename-Item|Move-Item|Set-NetFirewall|netsh|reg\s+(add|import|delete)|DeleteFile|DeleteDirectory|python|Register-|Unregister-|Set-ExecutionPolicy|Invoke-)/i;
  const { execFileSync } = require('child_process');
  const dir = path.join(__dirname, '..', 'ps');
  const scripts = new Set(fixes.filter((f) => f.platforms.includes('windows')).map((f) => f.script).filter(Boolean));
  assert.ok(scripts.size >= 8);
  for (const s of scripts) {
    const t = fs.readFileSync(path.join(dir, s), 'utf8');
    const body = t.replace(/<#[\s\S]*?#>/g, '').split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
    assert.ok(CHANGE.test(body.join('\n')), s + ' has no change step: it would report success without changing anything');
    assert.ok(!/BackupDir\s*$/.test(body[body.length - 1]), s + ' ends mid-statement (truncated)');
    for (const m of t.matchAll(/^Backup-RegKey\s+(.*)$/gm)) assert.ok((m[1].match(/'[^']*'|\$\w+/g) || []).length >= 3, s + ': Backup-RegKey needs key, dir and name: ' + m[0]);
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', `$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${path.join(dir, s).replace(/'/g, "''")}',[ref]$null,[ref]$e);$e.Count`], { encoding: 'utf8' }).trim();
    assert.strictEqual(out, '0', s + ' does not parse');
  }
});

test('default elevation: an in-memory -EncodedCommand (no -File, no batch file), hashes of the scripts baked in, admin-only stage and run folders', async () => {
  const seen = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm fixes sp-'));   // a path WITH a space
  const r = createRunner({ exec: async (file, args) => { seen.push(args.join(' ')); return { out: '', exit: 0 }; }, platform: 'windows', backupRoot: path.join(dir, 'bk dir'), adminRoot: path.join(dir, 'admin runs'), logFile: path.join(dir, 'actions.log'), detect: async () => false });
  await r.run(['sfc-scan']);
  const cmd = seen.find((s) => /RunAs/.test(s)) || '';
  assert.ok(/-EncodedCommand/.test(cmd) && !/'-File'/.test(cmd), 'no -File: nothing on disk for a same-user process to swap');
  const enc = /'-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(cmd)[1];
  const script = Buffer.from(enc, 'base64').toString('utf16le');
  const hashes = require('../hashes.json');
  assert.ok(script.includes(hashes['sfc-scan.ps1']) && script.includes(hashes['_common.ps1']), 'baked SHA-256 values are embedded');
  assert.match(script, /\.stage/); assert.match(script, /S-1-5-32-544/); assert.match(script, /hash mismatch/);
  assert.ok(!/\$env:TEMP|LOCALAPPDATA|fix-backups/.test(script), 'nothing from a user-writable location is used for the elevated run');
  assert.match(script, /\$bd = \[IO\.Path\]::GetFullPath\(\(Join-Path \$run 'sfc-scan'\)\)[\s\S]*-BackupDir \$bd/, 'undo/backup data lives in the admin-only run folder');
});

test('baked fix hashes are up to date (run: node scripts/fix-hashes.js)', () => {
  const g = require('../../scripts/fix-hashes');
  assert.ok(g.check().ok, 'fixes/hashes.json is stale');
  for (const n of Object.keys(g.compute())) assert.ok(/^[0-9A-F]{64}$/.test(g.compute()[n]));
});

test('elevated bootstrap, really executed (throw-away folders): verifies the COPIES, runs them, refuses a changed script', () => {
  const { spawnSync } = require('child_process');
  const ps = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const crypto = require('crypto');
  const mk = (tamper) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm boot fx-'));
    const src = path.join(dir, 'src'); fs.mkdirSync(src);
    const common = '# common\r\n'; const fix = "[CmdletBinding(SupportsShouldProcess)]\r\nparam([string]$BackupDir)\r\nNew-Item -ItemType Directory -Force -Path $BackupDir | Out-Null; Set-Content (Join-Path $BackupDir 'ran.txt') 'ok'\r\n";
    const h = (t) => crypto.createHash('sha256').update(Buffer.from(t.replace(/\r/g, ''))).digest('hex').toUpperCase();
    fs.writeFileSync(path.join(src, '_common.ps1'), common); fs.writeFileSync(path.join(src, 'fake-fix.ps1'), tamper ? fix + 'Start-Process calc.exe\r\n' : fix);
    const catalog = [{ id: 'fake-fix', title: 't', admin: true, reversible: false, undo: { type: 'manual', steps: '' }, platforms: ['windows'], triggers: [], script: 'fake-fix.ps1', params: [] }];
    let script = null;
    const r = createRunner({ exec: async () => ({ out: '', exit: 0 }), elevate: async ({ script: sc }) => { script = sc; }, platform: 'windows', catalog, scriptDir: src, hashes: { '_common.ps1': h(common), 'fake-fix.ps1': h(fix) }, backupRoot: path.join(dir, 'bk'), adminRoot: path.join(dir, 'ar'), logFile: path.join(dir, 'a.log'), detect: async () => false });
    return { dir, r, getScript: () => script };
  };
  const exec = (m) => {
    return m.r.run(['fake-fix']).then(() => {
      let sc = m.getScript().split('\n').filter((l) => !/^\s*icacls\.exe/.test(l)).join('\n').split('$env:ProgramFiles').join('$env:PCM_TEST_PF');
      const f = path.join(m.dir, 'boot.ps1'); fs.writeFileSync(f, sc);
      const pf = path.join(m.dir, 'Program Files'); fs.mkdirSync(pf);
      spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8', env: { ...process.env, PCM_TEST_PF: pf } });
      const runDirs = fs.existsSync(path.join(pf, 'PCManager', 'fix-runs')) ? fs.readdirSync(path.join(pf, 'PCManager', 'fix-runs')) : [];
      const rd = path.join(pf, 'PCManager', 'fix-runs', runDirs[0] || 'none');
      return { res: JSON.parse(fs.readFileSync(path.join(rd, 'result.json'), 'utf8').replace(/^\uFEFF/, '')), ran: fs.existsSync(path.join(rd, 'fake-fix', 'ran.txt')), stageGone: !fs.existsSync(path.join(pf, 'PCManager', '.stage')) || fs.readdirSync(path.join(pf, 'PCManager', '.stage')).length === 0 };
    });
  };
  return exec(mk(false)).then(async (good) => {
    assert.strictEqual([].concat(good.res)[0].ok, true); assert.ok(good.ran, 'the verified staged copy ran and wrote into the admin-only run folder'); assert.ok(good.stageGone);
    const bad = await exec(mk(true));
    assert.strictEqual([].concat(bad.res)[0].ok, false); assert.match(String([].concat(bad.res)[0].out), /hash mismatch/); assert.strictEqual(bad.ran, false, 'a changed script must not run');
  });
});
