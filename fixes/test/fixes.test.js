// Built by Hari - MIT License
'use strict';
// Uses a fake PowerShell + fake elevation. Nothing here runs a real fix.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRunner } = require('../runner');
const { fixes } = require('../catalog.json');

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-fixes-'));
  const calls = []; const elevated = [];
  const exec = async (file, args) => { calls.push({ file, args }); return { out: 'What if: ok', exit: 0 }; };
  const elevate = async (batch) => {
    elevated.push(batch);
    if (extra.decline) return;
    const ids = [...fs.readFileSync(batch, 'utf8').matchAll(/id = '([a-z0-9-]+)'; ok = \$true/g)].map((m) => m[1]);
    fs.writeFileSync(path.join(path.dirname(batch), 'result.json'), JSON.stringify([...new Set(ids)].map((id) => ({ id, ok: true, out: 'fine' }))));
  };
  const r = createRunner({ exec, elevate, platform: 'windows', backupRoot: path.join(dir, 'bk'), logFile: path.join(dir, 'actions.log'),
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
  const batch = fs.readFileSync(elevated[0], 'utf8');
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
