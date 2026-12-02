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
  const elevate = async ({ plan, runDir, resultFile }) => {
    elevated.push(plan);
    if (extra.decline) return;
    const ids = plan.steps.map((x) => x.id);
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
  const batch = elevated[0];   // the plan sent to the trusted fix-run.ps1: ids and plain pairs only, no code, no paths, no script names
  assert.deepStrictEqual(batch.steps.map((x) => x.id), ['sfc-scan', 'dism-restorehealth', 'windows-update-reset']);
  assert.ok(!/\.ps1|\\|BackupDir/.test(JSON.stringify(batch)), 'nothing but ids and values');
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

test('default elevation: ONE RunAs of fix-run.ps1 from the admin-owned trusted folder; no code travels, only a base64 plan; refuses without a prompt when the anchor is missing', async () => {
  const seen = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm fixes sp-'));   // a path WITH a space
  const mkStore = (state) => ({ elevate: async (rel, args) => { seen.push({ rel, args }); return state === 'ok' ? { ok: true, exit: 0 } : { ok: false, needsSetup: true, state }; } });
  const mk = (state) => createRunner({ exec: async () => ({ out: '', exit: 0 }), trustedStore: () => mkStore(state), platform: 'windows', backupRoot: path.join(dir, 'bk dir'), adminRoot: path.join(dir, 'admin runs'), logFile: path.join(dir, 'actions.log'), detect: async () => false });
  const out = await mk('ok').run(['sfc-scan']);
  assert.strictEqual(seen.length, 1); assert.strictEqual(seen[0].rel, 'fix-run.ps1');
  const a = seen[0].args;
  assert.deepStrictEqual(a.slice(0, 2), ['-Mode', 'run']); assert.match(a[3], /^[0-9]{8}_[0-9]{6}$/); assert.strictEqual(a[4], '-ResultFile'); assert.strictEqual(a[5], 'result.json');
  const plan = JSON.parse(Buffer.from(a[a.indexOf('-Plan') + 1], 'base64').toString('utf8'));
  assert.deepStrictEqual(plan.steps, [{ id: 'sfc-scan', pairs: [] }]);
  assert.strictEqual(out.results[0].status, 'cancelled', 'no result file in this fake = declined');
  seen.length = 0;
  const miss = await mk('missing').run(['sfc-scan']);
  assert.strictEqual(miss.results[0].status, 'needs-setup'); assert.match(miss.results[0].message, /admin setup/);
});

test('baked fix hashes are up to date (run: node scripts/fix-hashes.js)', () => {
  const g = require('../../scripts/fix-hashes');
  assert.ok(g.check().ok, 'fixes/hashes.json is stale');
  for (const n of Object.keys(g.compute())) assert.ok(/^[0-9A-F]{64}$/.test(g.compute()[n]));
});

test('fix-run.ps1, really executed (throw-away folders): checks every step against the TRUSTED catalog and pins, runs the verified copy, refuses a changed script or a forged plan', () => {
  const { spawnSync } = require('child_process');
  const ps = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const crypto = require('crypto');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'admin', 'fix-run.ps1'), 'utf8');
  const h = (t) => crypto.createHash('sha256').update(Buffer.from(t.replace(/\r/g, ''))).digest('hex').toUpperCase();
  const go = (o = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm boot fx-'));
    const pd = path.join(dir, 'ProgramData'), pf = path.join(dir, 'Program Files');
    const trusted = path.join(pd, 'PCManager', 'trusted'); fs.mkdirSync(path.join(trusted, 'fixes'), { recursive: true }); fs.mkdirSync(pf);
    const common = '# common\r\n'; const fix = "[CmdletBinding(SupportsShouldProcess)]\r\nparam([string]$BackupDir, [string]$Name)\r\nNew-Item -ItemType Directory -Force -Path $BackupDir | Out-Null; Set-Content (Join-Path $BackupDir 'ran.txt') $Name\r\n";
    const catalog = { fixes: [
      { id: 'fake-fix', admin: true, undo: { type: 'manual' }, script: 'fake-fix.ps1', params: ['Name'] },
      { id: 'user-fix', admin: false, undo: { type: 'manual' }, script: 'fake-fix.ps1', params: [] },
    ] };
    fs.writeFileSync(path.join(trusted, 'fixes', '_common.ps1'), common);
    fs.writeFileSync(path.join(trusted, 'fixes', 'fake-fix.ps1'), o.tamper ? fix + 'Start-Process calc.exe\r\n' : fix);
    fs.writeFileSync(path.join(trusted, 'fixes', 'catalog.json'), JSON.stringify(catalog));
    fs.writeFileSync(path.join(trusted, 'pins.json'), JSON.stringify({ 'fixes/_common.ps1': h(common), 'fixes/fake-fix.ps1': h(fix) }));
    // the real script, with only the folders redirected to the throw-away tree and the ACL/owner checks + icacls removed (they need real admin ownership)
    const sc = src.split("[Environment]::GetFolderPath('CommonApplicationData')").join('$env:PCM_TEST_PD').split("[Environment]::GetFolderPath('ProgramFiles')").join('$env:PCM_TEST_PF')
      .replace('$bad = Test-TrustedDir $root', '$bad = $null').split('\n').filter((l) => !/^\s*(icacls\.exe|& \$Icacls)/.test(l)).join('\n').replace(/function Test-AdminDir[\s\S]*?\n\}\n/, 'function Test-AdminDir([string]$d) { Test-Path -LiteralPath $d }\n');
    const f = path.join(dir, 'fix-run.ps1'); fs.writeFileSync(f, sc);
    const plan = Buffer.from(JSON.stringify({ steps: o.steps || [{ id: 'fake-fix', pairs: [['Name', 'hello']] }] }), 'utf8').toString('base64');
    spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f, '-Mode', 'run', '-RunId', '20261130_100000', '-ResultFile', 'result.json', '-Plan', plan], { encoding: 'utf8', env: { ...process.env, PCM_TEST_PD: pd, PCM_TEST_PF: pf } });
    const rd = path.join(pf, 'PCManager', 'fix-runs', '20261130_100000');
    let rows = null; try { rows = [].concat(JSON.parse(fs.readFileSync(path.join(rd, 'result.json'), 'utf8').replace(/^\uFEFF/, ''))); } catch { /* none */ }
    return { rows, ran: fs.existsSync(path.join(rd, 'fake-fix', 'ran.txt')) ? fs.readFileSync(path.join(rd, 'fake-fix', 'ran.txt'), 'utf8').trim() : null };
  };
  const good = go();
  assert.strictEqual(good.rows[0].ok, true); assert.strictEqual(good.ran, 'hello', 'the verified trusted copy ran with the value as data');
  const bad = go({ tamper: true });
  assert.strictEqual(bad.rows[0].ok, false); assert.match(String(bad.rows[0].out), /hash mismatch/); assert.strictEqual(bad.ran, null, 'a changed script must not run');
  for (const steps of [[{ id: 'user-fix', pairs: [] }], [{ id: 'not-a-fix', pairs: [] }], [{ id: 'fake-fix', pairs: [['Evil', 'x']] }], [{ id: 'fake-fix', pairs: [['Name', 'a;calc']] }], [{ id: '..\\..\\x', pairs: [] }]]) {
    const forged = go({ steps });
    assert.ok(forged.rows && forged.rows[0].ok === false && forged.rows[0].id === '*', 'refused: ' + JSON.stringify(steps));
    assert.strictEqual(forged.ran, null);
  }
});
