// Built by Hari - MIT License
'use strict';
// Game Mode journal (crash mid-engage, partial restore) and the event-driven game detection helper.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const gamemode = require('../api/gamemode');
const fgwatch = require('../api/fgwatch');

function engineWith(stateDir, over = {}) {
  const calls = { launched: [], loaded: [] };
  const procs = [{ name: 'chrome.exe' }, { name: 'msedge.exe' }];
  const deps = {
    stateDir, sleep: async () => {},
    settings: { get: () => ({ 'ui.gm.browsers': 'close' }), set() {} },
    ollama: { ps: async () => ['m1', 'm2'], unload: async () => true, load: async (m) => { calls.loaded.push(m); return true; } },
    hariai: { voice: async () => 'ok' },
    listProcesses: async () => procs,
    closeBrowser: async () => { procs.length = 0; },
    browserPath: (id) => 'C:/b/' + id + '.exe', launch: (p) => calls.launched.push(p),
    extras: async () => ({ ok: true, steps: {} }),
    ...over,
  };
  return { e: gamemode.create(deps), calls, procs };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-gm-'));
const stateOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'gamemode-engine.json'), 'utf8'));

test('journal: a crash in the middle of engage leaves what was changed, and Restore puts it back', async () => {
  const dir = tmp(); let n = 0;
  const { e } = engineWith(dir, { closeBrowser: async () => { if (++n === 2) throw new Error('process died here'); } });
  await assert.rejects(() => e.engage({}), /died here/);
  const s = stateOf(dir);                                   // written BEFORE the failing step
  assert.equal(s.active, true); assert.equal(s.partial, true);
  assert.deepEqual(s.ai.models, ['m1', 'm2']);
  assert.ok(s.browsers.closed.length >= 1, 'the browser being closed when it crashed is journaled');
  // the app restarts: a NEW engine on the same folder sees Game Mode as on and can restore
  const second = engineWith(dir);
  assert.equal(second.e.status().active, true);
  const r = await second.e.restore({});
  assert.deepEqual(second.calls.loaded.sort(), ['m1', 'm2']);
  assert.ok(second.calls.launched.length >= 1);
  assert.equal(r.active, false);
  assert.ok(!fs.existsSync(path.join(dir, 'gamemode-engine.json')), 'state cleared only after everything was restored');
});

test('journal: Restore clears only what really restored; the rest stays for a retry', async () => {
  const dir = tmp();
  const first = engineWith(dir); await first.e.engage({});
  assert.equal(stateOf(dir).partial, undefined, 'a finished engage is not partial');
  let ok = false;
  const second = engineWith(dir, { ollama: { ps: async () => [], unload: async () => true, load: async (m) => (m === 'm2' ? ok : true) }, browserPath: (id) => (id === 'edge' ? null : 'C:/b/' + id + '.exe') });
  const r = await second.e.restore({});
  assert.equal(r.active, true); assert.deepEqual(r.incomplete.models, ['m2']); assert.deepEqual(r.incomplete.browsers, ['edge']);
  const left = stateOf(dir);
  assert.deepEqual(left.ai.models, ['m2']); assert.deepEqual(left.browsers.closed, ['edge']);
  assert.equal(second.e.status().active, true, 'Game Mode stays on until everything is back');
  ok = true;
  const third = engineWith(dir, { ollama: { ps: async () => [], unload: async () => true, load: async () => true }, browserPath: (id) => 'C:/b/' + id + '.exe' });
  const r2 = await third.e.restore({});
  assert.equal(r2.active, false); assert.ok(!fs.existsSync(path.join(dir, 'gamemode-engine.json')));
});

test('game detect: no C# compiled per request; foreground comes from the event-driven helper', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'api', 'gamedetect.js'), 'utf8');
  assert.ok(!/Add-Type/.test(src), 'no Add-Type (C# compile) in the request path');
  assert.match(src, /fgwatch/);
  const cs = fs.readFileSync(fgwatch.SRC, 'utf8');
  for (const must of ['SetWinEventHook', 'SHQueryUserNotificationState', 'GetMessage']) assert.ok(cs.includes(must), must);
  assert.ok(!/Timer|Sleep\(|while \(true\)/.test(cs), 'no polling loop in the helper');
});

test('fgwatch: parseLine, compile-once caching, idle stop', async () => {
  assert.deepEqual(fgwatch.parseLine('{"name":"g.exe","fullscreen":true,"quns":3}'), { name: 'g.exe', fullscreen: true, quns: 3 });
  assert.equal(fgwatch.parseLine('garbage'), null);
  const dir = tmp(); let compiles = 0;
  const exec = (file, args, o, cb) => { compiles++; fs.writeFileSync(args.find((a) => a.startsWith('/out:')).slice(5), 'x'); cb(null); };
  const a = await fgwatch.ensureHelper(dir, { exec });
  const b = await fgwatch.ensureHelper(dir, { exec });
  assert.equal(a, b); assert.equal(compiles, 1, 'compiled once, then reused');
  assert.equal(await fgwatch.ensureHelper(tmp(), { exec: (f, a2, o, cb) => cb(new Error('no compiler')) }), null);
});

test('fgwatch: the REAL helper compiles and reports the foreground window once at start', { skip: process.platform !== 'win32' }, async () => {
  const dir = tmp();
  const exe = await fgwatch.ensureHelper(dir);
  assert.ok(exe && fs.existsSync(exe), 'csc compiled FgWatch.cs');
  const c = spawn(exe, [], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  c.stdout.on('data', (d) => { out += d; });
  await new Promise((r) => setTimeout(r, 1500));
  c.kill();
  const line = out.split('\n').find((l) => l.trim());
  assert.ok(line, 'one line at start');
  const j = JSON.parse(line);
  assert.ok('name' in j && typeof j.fullscreen === 'boolean' && 'quns' in j);
});
