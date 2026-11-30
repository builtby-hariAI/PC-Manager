// Built by Hari - MIT License
'use strict';
// Security review 3 (HIGH 2, LOW 9, LOW 10): undo never takes ids or paths from the user-writable manifest; values are always quoted; a lone CR changes a hash.
// Fake PowerShell + fake elevation only: nothing here runs a fix or elevates.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRunner } = require('../runner');
const { fixes } = require('../catalog.json');

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-elev-'));
  const calls = []; const elevated = [];
  const exec = async (file, args) => { calls.push({ file, args }); return { out: 'ok', exit: 0 }; };
  const elevate = async ({ script, runDir, resultFile }) => {
    elevated.push(script);
    const ids = [...script.matchAll(/id = '([^']+)'; ok = \$true/g)].map((m) => m[1]);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, resultFile), JSON.stringify([...new Set(ids)].map((id) => ({ id, ok: true, out: 'fine' }))));
  };
  const r = createRunner({ exec, elevate, platform: 'windows', backupRoot: path.join(dir, 'bk'), adminRoot: path.join(dir, 'admin'), logFile: path.join(dir, 'actions.log'),
    detect: async () => false, now: () => new Date('2026-11-30T10:00:00Z'), ...extra });
  return { r, dir, calls, elevated };
}
const writeManifest = (dir, runId, manifest) => { const d = path.join(dir, 'bk', runId); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(manifest)); };
const adminScriptFix = fixes.find((f) => f.admin && f.undo.type === 'script');
const userScriptFix = fixes.find((f) => !f.admin && f.undo.type === 'script');

test('undo: a forged manifest cannot smuggle a path or an unknown id into the elevated script or into a command line', async () => {
  const { r, dir, calls, elevated } = setup();
  const evil = '..\\..\\..\\..\\Users\\x\\evil';
  writeManifest(dir, '20261130_100000', { runId: '20261130_100000', fixes: {
    [evil]: { backupDir: 'C:\\Users\\x\\evil', admin: true, undo: 'script' },
    'not-in-the-catalog': { backupDir: 'C:\\x', admin: true, undo: 'script' },
    [userScriptFix.id]: { backupDir: 'C:\\Users\\x\\evil2', admin: true, undo: 'script' },      // the manifest claims admin: the catalog says it is not
    [adminScriptFix.id]: { backupDir: 'C:\\Users\\x\\evil3', admin: false, undo: 'manual' },      // the manifest claims user-level/manual: the catalog says admin script
  } });
  const u = await r.undo('20261130_100000');
  const all = JSON.stringify({ elevated, calls });
  assert.ok(!/evil|Users\\\\x|not-in-the-catalog|\.\.\\\\/.test(all), 'nothing from the forged manifest reaches a script or a command line: ' + all.slice(0, 300));
  assert.deepStrictEqual(u.results.map((x) => x.id).sort(), [adminScriptFix.id, userScriptFix.id].sort(), 'only catalog ids are acted on');
  assert.strictEqual(elevated.length, 1);
  assert.ok(elevated[0].includes(`Join-Path $run '${adminScriptFix.id}'`), 'the admin fix is elevated because the CATALOG says so');
  const userCall = calls.find((c) => c.args.some((a) => a.endsWith('undo-generic.ps1')));
  assert.strictEqual(userCall.args[userCall.args.indexOf('-BackupDir') + 1], path.join(dir, 'bk', '20261130_100000', userScriptFix.id), 'the backup folder is derived, not read');
});

test('undo: the elevated side only reads admin-owned undo data (owner and link check before any script runs)', async () => {
  const { r, dir, elevated } = setup();
  writeManifest(dir, '20261130_100000', { runId: '20261130_100000', fixes: { [adminScriptFix.id]: { admin: true, undo: 'script' } } });
  await r.undo('20261130_100000');
  const s = elevated[0];
  assert.match(s, /function Test-AdminDir/); assert.match(s, /ReparsePoint/); assert.match(s, /S-1-5-32-544/);
  assert.match(s, /if \(-not \(Test-AdminDir \$run\)\)/, 'the run folder itself');
  assert.match(s, /if \(-not \(Test-AdminDir \$bd\)\) \{ throw 'no admin-owned undo data/, 'each undo folder');
  assert.match(s, /StartsWith\(\$run\.TrimEnd/, 'the derived folder stays inside the run folder');
  assert.ok(!/icacls\.exe \$run/.test(s), 'undo does not re-ACL a folder it did not create');
});

test('undo: undo-generic.ps1 only writes back allow-listed registry paths and kinds', () => {
  const t = fs.readFileSync(path.join(__dirname, '..', 'ps', 'undo-generic.ps1'), 'utf8');
  assert.match(t, /\$PathOk = /); assert.match(t, /not an allowed registry value/); assert.match(t, /REFUSED: BackupDir must not contain/);
});

test('bootstrap: bad ids and run ids are refused when the script is built', async () => {
  const { r, dir } = setup();
  writeManifest(dir, '20261130_100000', { fixes: {} });
  assert.strictEqual((await r.undo('..\\x')).ok, false);
  assert.strictEqual((await r.undo('20261130_100000; calc')).ok, false);
});

test('parameter values are always quoted: a value that starts with - or holds ( ) is data, never code', async () => {
  const catalog = [{ id: 'p-fix', title: 't', admin: true, reversible: false, undo: { type: 'manual', steps: '' }, platforms: ['windows'], triggers: [], script: 'sfc-scan.ps1', params: ['Path', 'Name'] }];
  const { r, elevated } = setup({ catalog });
  await r.run(['p-fix'], { 'p-fix': { Path: '-x (Start-Process calc)', Name: "it's" } });
  assert.ok(elevated[0].includes("-Path '-x (Start-Process calc)' -Name 'it''s'"), elevated[0].split('\n').find((l) => /p-fix/.test(l) && /BackupDir/.test(l)));
  assert.ok(!/ -x \(Start-Process/.test(elevated[0].replace(/'[^']*'/g, '')), 'no unquoted code');
});

test('hashing: only CR+LF pairs are normalised, so a lone CR changes the hash (node side and elevated side agree)', () => {
  const g = require('../../scripts/fix-hashes');
  const crypto = require('crypto');
  const h = (b) => crypto.createHash('sha256').update(b).digest('hex');
  assert.strictEqual(h(g.crlfToLf(Buffer.from('a\r\nb\r\n'))), h(Buffer.from('a\nb\n')), 'CRLF and LF checkouts hash the same');
  assert.notStrictEqual(h(g.crlfToLf(Buffer.from('# c\rStart-Process calc\n'))), h(g.crlfToLf(Buffer.from('# c\nStart-Process calc\n'))), 'a lone CR is not hash-neutral');
  const { spawnSync } = require('child_process');
  const ps = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { r } = setup();
  assert.ok(r);
  const runnerSrc = fs.readFileSync(path.join(__dirname, '..', 'runner.js'), 'utf8');
  const norm = /\$lat = [^"]*Replace\([^"]*\)\)/.exec(runnerSrc)[0];
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cr-')), 'x.ps1');
  for (const [text, label] of [['# c\rStart-Process calc\n', 'lone CR'], ['a\r\nb\r\n', 'CRLF']]) {
    fs.writeFileSync(f, text);
    const out = spawnSync(ps, ['-NoProfile', '-Command', `$b=[IO.File]::ReadAllBytes('${f}'); ${norm}; [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-','')`], { encoding: 'utf8' }).stdout.trim();
    assert.strictEqual(out, h(g.crlfToLf(Buffer.from(text))).toUpperCase(), 'PowerShell and node agree for ' + label);
  }
});
