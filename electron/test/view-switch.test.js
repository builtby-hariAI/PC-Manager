// Built by Hari - MIT License
'use strict';
// Full dashboard <-> compact view <-> welcome/tour: one invisible transition. A fake BrowserWindow records every call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vs = require('../view-switch');

function fakeWin({ maximized = false } = {}) {
  const log = [];
  const wc = { focus: () => log.push('wc.focus') };
  const w = {
    webContents: wc, destroyed: false, maximized,
    isDestroyed: () => w.destroyed, isMaximized: () => w.maximized,
    setOpacity: (o) => log.push('opacity ' + o), loadURL: async (u) => { log.push('load ' + u); },
    unmaximize: () => { w.maximized = false; log.push('unmaximize'); }, setMinimumSize: (a, b) => log.push(`min ${a}x${b}`),
    setSize: (a, b) => log.push(`size ${a}x${b}`), center: () => log.push('center'), focus: () => log.push('focus'),
  };
  return { w, log };
}
// time is driven by hand: wait(ms) resolves when tick() runs; the painted signal is sent by the test
function clock() {
  const timers = [];
  return { wait: (ms) => new Promise((r) => timers.push({ ms, r })), timers, flush: async (pred = () => true) => { for (let i = 0; i < 50; i++) { await new Promise((r) => setImmediate(r)); const t = timers.findIndex(pred); if (t < 0) continue; timers.splice(t, 1)[0].r(); } } };
}
const SIZE = { width: 1300, height: 860, minWidth: 900, minHeight: 600 };

test('order: fade out -> page colour -> load -> painted -> leave maximised, size, centre -> fade in -> focus', async () => {
  const { w, log } = fakeWin({ maximized: true });
  const c = clock();
  const s = vs.create({ getWin: () => w, wait: c.wait, syncBackground: () => log.push('background') });
  const done = s.switchTo('pcm://app/', SIZE);
  await c.flush((t) => t.ms !== 1500);    // run the fade-out steps; leave the safety timeout pending
  assert.ok(log.includes('load pcm://app/'));
  assert.ok(!log.includes('center'), 'nothing is resized before the new page painted');
  s.onPainted(w.webContents);
  await c.flush((t) => t.ms !== 1500);
  const r = await done;
  assert.deepEqual(r, { ok: true, painted: 'painted' });
  assert.deepEqual(log, ['opacity 0.75', 'opacity 0.5', 'opacity 0.25', 'opacity 0', 'background', 'load pcm://app/', 'unmaximize', 'min 900x600', 'size 1300x860', 'center',
    'opacity 0.25', 'opacity 0.5', 'opacity 0.75', 'opacity 1', 'focus', 'wc.focus', 'opacity 1']);
});

test('reduced motion: no fade steps, straight to 0 and back to 1', async () => {
  const { w, log } = fakeWin();
  const c = clock();
  const s = vs.create({ getWin: () => w, wait: c.wait, reducedMotion: () => true });
  const done = s.switchTo('pcm://app/home', SIZE);
  await c.flush((t) => t.ms !== 1500);
  s.onPainted(w.webContents);
  await c.flush((t) => t.ms !== 1500);
  await done;
  assert.deepEqual(log.filter((l) => l.startsWith('opacity')), ['opacity 0', 'opacity 1', 'opacity 1']);
});

test('the page never says it painted: the 1.5 s safety timeout shows the window anyway', async () => {
  const { w, log } = fakeWin();
  const c = clock();
  const s = vs.create({ getWin: () => w, wait: c.wait });
  const done = s.switchTo('pcm://app/', SIZE);
  await c.flush();
  const r = await done;
  assert.equal(r.painted, 'timeout');
  assert.equal(log[log.length - 1], 'opacity 1');
  assert.ok(log.indexOf('center') > log.indexOf('load pcm://app/'));
});

test('a second click while switching is ignored; a paint signal from another window does not count', async () => {
  const { w, log } = fakeWin();
  const c = clock();
  const s = vs.create({ getWin: () => w, wait: c.wait });
  const first = s.switchTo('pcm://app/', SIZE);
  assert.equal(s.busy(), true);
  assert.deepEqual(await s.switchTo('pcm://app/home', SIZE), { ok: true, ignored: true });
  await c.flush((t) => t.ms !== 1500);
  s.onPainted({ other: true });
  assert.ok(!log.includes('center'), 'another window painting is not ours');
  s.onPainted(w.webContents);
  await c.flush((t) => t.ms !== 1500);
  await first;
  assert.equal(log.filter((l) => l.startsWith('load')).length, 1);
  assert.equal(s.busy(), false);
});

test('a failed load still ends visible, and a destroyed window is left alone', async () => {
  const { w, log } = fakeWin();
  w.loadURL = async () => { log.push('load'); throw new Error('ERR_ABORTED'); };
  const c = clock();
  const s = vs.create({ getWin: () => w, wait: c.wait });
  const done = s.switchTo('pcm://app/', SIZE);
  await c.flush();
  assert.equal((await done).ok, true);
  assert.equal(log[log.length - 1], 'opacity 1');
  assert.deepEqual(await vs.create({ getWin: () => null }).switchTo('x', SIZE), { ok: false });
});

test('main.js routes every view change (compact, full, welcome/tour) through the switcher, and the preload reports the first paint', () => {
  const m = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.doesNotMatch(m, /function resizeFor/);
  assert.match(m, /views\.switchTo\(ORIGIN \+ \(full \? '\/' : '\/home'\)/);
  assert.match(m, /views\.switchTo\(ORIGIN \+ '\/welcome', WELCOME\)/);
  assert.match(m, /if \(views\.busy\(\)\) return true;/);
  assert.match(m, /ipcMain\.on\('pcm:painted'/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8'), /requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => ipcRenderer\.send\('pcm:painted'\)\)\)/);
});
