// Built by Hari - MIT License
'use strict';
// Hari: "the notifications are way too much". On its first run the sensor collector replayed two weeks of history as new crashes, and counted
// USB disk I/O errors (disk 153 / 154 on a JMicron USB disk, Ntfs 140) as "disk error" crashes, even one while the PC was plainly running.
// These tests pin the calm rules: no backlog (first-run baseline), one grouped crash toast, rate limits + daily cap, one owner (the app),
// quiet time, replace-not-stack, and the false-positive filter, with event fixtures that mirror the real events on Hari's PC (2026-12-01).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const notify = require('../notify/notify');
const { createToaster } = require('../notify/toast');
const crashclass = require('../api/crashclass');

const ROOT = path.join(__dirname, '..', '..');
const TELEM = path.join(ROOT, 'installer', 'payload', 'StartHere', 'app', 'telemetry');
const WIN = process.platform === 'win32';
const PS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const MIN = 60 * 1000, HOUR = 60 * MIN;

// ---------- fixtures: the real events behind Hari's "crashes" ----------
const ev = (time, provider, id, level, message, data = {}) => ({ time, log: 'System', provider, id, level, message, data });
const USB = { p0: '\\Device\\Harddisk3\\DR3', p1: '0x0', p2: '3', p3: '\\Device\\000000c3' };   // Disk 3 = "JMicron Generic", BusType USB
const DISK_153 = ev('2026-12-01T17:07:07-06:00', 'disk', 153, 'Warning', 'The IO operation at logical block address 0x54a26de0 for Disk 3 (PDO name: \\Device\\000000c3) was retried.', { ...USB, p1: '0x54a26de0' });
const DISK_154 = (t) => ev(t, 'disk', 154, 'Error', 'The IO operation at logical block address 0x0 for Disk 3 (PDO name: \\Device\\000000c3) failed due to a hardware error.', USB);
const NTFS_140 = ev('2026-12-01T18:03:20-06:00', 'Microsoft-Windows-Ntfs', 140, 'Warning', 'The system failed to flush data to the transaction log. Corruption may occur in VolumeId: E:.');
const KP41 = (t) => ev(t, 'Microsoft-Windows-Kernel-Power', 41, 'Critical', 'The system has rebooted without cleanly shutting down first.', { BugcheckCode: '0', PowerButtonTimestamp: '0' });
const EL6008 = (t, p0, p1) => ev(t, 'EventLog', 6008, 'Error', `The previous system shutdown at ${p0} on ${p1} was unexpected.`, { p0, p1 });
const BUGCHECK = ev('2026-12-03T10:00:00-06:00', 'Microsoft-Windows-WER-SystemErrorReporting', 1001, 'Error', 'The computer has rebooted from a bugcheck.  The bugcheck was: 0x00000124 (0x0, 0x0, 0x0, 0x0).');

// index entries exactly as Hari's crashes/index.json has them
const idx = (id, time, type, extra = {}) => ({ id, file: `crashes/${id}.json`, time, type, simulated: false, likelyCause: '', confidence: 'low', bugcheck: null, app: null, hasBlackbox: false, hasMinidump: false, ...extra });
const HARI_INDEX = [
  idx('2026-12-01_201520', '2026-12-01T20:15:20-06:00', 'disk error'),
  idx('2026-12-01_180220', '2026-12-01T18:02:20-06:00', 'disk error'),
  idx('2026-12-01_170707', '2026-12-01T17:07:07-06:00', 'disk error'),
  idx('2026-12-01_094008', '2026-12-01T09:40:08-06:00', 'hard reset/power loss'),
  idx('2026-11-27_211203', '2026-11-27T21:12:03-06:00', 'hard reset/power loss'),
  idx('2026-11-27_150523', '2026-11-27T15:05:23-06:00', 'hard reset/power loss'),
  idx('2026-11-22_212713', '2026-11-22T21:27:13-06:00', 'hard reset/power loss'),
  idx('2026-11-21_200307', '2026-11-21T20:03:07-06:00', 'hard reset/power loss'),
];
const T0 = Date.parse('2026-12-01T20:16:30-06:00');   // the app's first poll after the collector's first run

function harness({ reading, settings = { alerts: { enabled: true }, ui: {} }, quiet = () => false, store = null, gaming = () => false } = {}) {
  let t = T0; const sent = []; const r = { cur: reading };
  const n = notify.create({ settings: () => settings, notify: (x) => sent.push(x), getReading: async () => r.cur, isGaming: gaming, isQuiet: async () => quiet(), store, now: () => t, setTimer: () => 0 });
  return { n, sent, r, at: (ms) => { t = ms; }, now: () => t };
}
const memStore = (init = null) => { const s = { data: init, saves: 0 }; return { s, load: () => { if (!s.data) throw new Error('none'); return JSON.parse(JSON.stringify(s.data)); }, save: (o) => { s.saves++; s.data = JSON.parse(JSON.stringify(o)); } }; };
const cool = { cpuTempC: 45, gpuTempC: 50, drives: [{ letter: 'C', freeGB: 300, totalGB: 476 }] };

// ---------- false-positive filter ----------
test('crash filter: USB disk 153/154 and Ntfs 140 are never a crash; Kernel-Power 41 / EventLog 6008 / BugCheck 1001 are', () => {
  for (const e of [DISK_153, DISK_154('2026-12-01T20:15:20-06:00'), NTFS_140]) { assert.equal(crashclass.isCrashEvidence(e), false); assert.equal(crashclass.isDiskEvent(e), true); }
  for (const e of [KP41('2026-12-01T15:20:37-06:00'), EL6008('2026-12-01T15:20:43-06:00', '9:40:08 AM', '12/1/2026'), BUGCHECK]) assert.equal(crashclass.isCrashEvidence(e), true);
  // full records as the old collector wrote them
  const usbRecord = { id: '2026-12-01_201520', type: 'disk error', time: '2026-12-01T20:15:20-06:00', counts: { unexpectedShutdown: 0, bugcheck: 0, whea: 0, gpuTdr: 0, disk: 13, app: 0 },
    events: ['20:15:20', '20:15:25', '20:15:30', '20:16:04'].map((s) => DISK_154(`2026-12-01T${s}-06:00`)) };
  assert.equal(crashclass.category(usbRecord), 'disk-warning');
  assert.equal(crashclass.category({ id: 'x', type: 'disk error', counts: { disk: 1 }, events: [DISK_153] }), 'disk-warning');
  const relabelled = crashclass.relabel(usbRecord);
  assert.equal(relabelled.type, 'disk warning'); assert.equal(relabelled.originalType, 'disk error'); assert.equal(relabelled.severity, 'low'); assert.equal(relabelled.notCrash, true);
  assert.equal(usbRecord.type, 'disk error', 'the record itself is not changed (his data is kept)');
  const hardReset = { id: '2026-12-01_094008', type: 'hard reset/power loss', counts: { unexpectedShutdown: 2 }, events: [KP41('2026-12-01T15:20:37-06:00'), EL6008('2026-12-01T15:20:43-06:00', '9:40:08 AM', '12/1/2026')] };
  assert.equal(crashclass.category(hardReset), 'crash');
  assert.equal(crashclass.category({ type: 'disk error', events: [KP41('2026-12-01T15:20:37-06:00'), DISK_154('2026-12-01T15:20:40-06:00')] }), 'crash', 'a real reset with disk noise is still a crash');
  assert.equal(crashclass.category({ type: 'hard reset/power loss', events: [DISK_154('2026-12-01T15:20:40-06:00')] }), 'disk-warning', 'a crash label over disk events only is not trusted');
  assert.equal(crashclass.category({ type: 'hard reset/power loss', events: [ev('2026-12-01T15:20:40-06:00', 'Display', 4101, 'Warning', 'Display driver stopped responding')] }), 'other', 'a crash label without 41 / 6008 / 1001 is not a crash');
  // index summaries (no events): the label decides
  const { crashes, diskWarnings } = crashclass.split(HARI_INDEX);
  assert.deepEqual(diskWarnings.map((c) => c.id), ['2026-12-01_201520', '2026-12-01_180220', '2026-12-01_170707']);
  assert.ok(diskWarnings.every((c) => c.type === 'disk warning' && c.notCrash && c.severity === 'low'));
  assert.equal(crashes.length, 5); assert.ok(crashes.every((c) => crashclass.category(c) === 'crash'));
  assert.equal(crashclass.category(idx('a', '2026-12-01T10:00:00Z', 'app crash', { app: 'game.exe' })), 'other');
  assert.equal(crashclass.category(idx('b', '2026-12-01T10:00:00Z', 'GPU driver crash')), 'other');
});

test('/api/crashes: Hari\'s disk-error records leave the crash list (re-labelled as diskWarnings) and the files stay untouched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-calm-')); test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'crashes'));
  const ixText = JSON.stringify(HARI_INDEX, null, 2);
  fs.writeFileSync(path.join(dir, 'crashes', 'index.json'), ixText);
  const rec = { id: '2026-12-01_170707', type: 'disk error', time: '2026-12-01T17:07:07-06:00', counts: { disk: 1 }, events: [DISK_153] };
  fs.writeFileSync(path.join(dir, 'crashes', '2026-12-01_170707.json'), JSON.stringify(rec));
  const platform = require('../platform');
  const orig = platform.telemetryDirs; platform.telemetryDirs = () => [dir];
  try {
    const telemetry = require('../api/telemetry');
    const r = telemetry.crashes(new URLSearchParams());
    assert.equal(r.crashes.length, 5); assert.ok(r.crashes.every((c) => c.type === 'hard reset/power loss'));
    assert.equal(r.diskWarnings.length, 3);
    const one = telemetry.crashes(new URLSearchParams('id=2026-12-01_170707'));
    assert.equal(one.type, 'disk warning'); assert.equal(one.notCrash, true);
    assert.equal(fs.readFileSync(path.join(dir, 'crashes', 'index.json'), 'utf8'), ixText, 'index.json unchanged');
    const journal = require('../api/journal');
    const j = journal.assemble({ crashes: HARI_INDEX, now: new Date(T0) });
    assert.equal(j.items.filter((i) => i.kind === 'crash').length, 5, 'the PC Journal shows only the real ones');
  } finally { platform.telemetryDirs = orig; }
});

// ---------- backlog baseline ----------
test('baseline: the first run on a PC never notifies for history: Hari\'s 8 replayed records give zero toasts', async () => {
  const store = memStore();
  const h = harness({ reading: { ...cool, crashes: crashclass.split(HARI_INDEX).crashes }, store });
  assert.deepEqual(await h.n.poll(), []);
  h.at(T0 + 30 * 1000); assert.deepEqual(await h.n.poll(), []);
  assert.equal(h.sent.length, 0);
  assert.equal(store.s.data.baselineAt, T0); assert.equal(store.s.data.seen.length, 5);
  // even records that appear AFTER the baseline was taken but describe older shutdowns (the collector's first-run look-back) stay quiet
  const late = { ...cool, crashes: [...crashclass.split(HARI_INDEX).crashes, idx('2026-11-19_101010', '2026-11-19T10:10:10-06:00', 'hard reset/power loss')] };
  h.r.cur = late; h.at(T0 + HOUR); assert.deepEqual(await h.n.poll(), []);
  // the baseline survives a restart of the app: a new instance with the same state file is not a first run
  const h2 = harness({ reading: late, store }); h2.at(T0 + 2 * HOUR);
  assert.deepEqual(await h2.n.poll(), []); assert.equal(store.s.data.baselineAt, T0);
});

test('baseline: a real crash after the baseline notifies ONCE; after a gap, three new crashes still give ONE toast', async () => {
  const store = memStore();
  const base = crashclass.split(HARI_INDEX).crashes;
  const h = harness({ reading: { ...cool, crashes: base }, store });
  await h.n.poll();                                                       // baseline
  h.r.cur = { ...cool, crashes: [idx('2026-12-02_080000', '2026-12-02T08:00:00-06:00', 'hard reset/power loss'), ...base] };
  h.at(Date.parse('2026-12-02T08:05:00-06:00'));
  const out = await h.n.poll();
  assert.equal(out.length, 1); assert.equal(out[0].channel, 'crash'); assert.match(out[0].title, /shut down unexpectedly/);
  h.at(h.now() + HOUR); assert.deepEqual(await h.n.poll(), [], 'the same crash never repeats');
  // the app was closed for two days; three crashes happened meanwhile (one BSOD, two resets) plus USB disk noise
  const gap = [idx('2026-12-03_100000', '2026-12-03T10:00:00-06:00', 'BSOD', { bugcheck: '0x124 WHEA_UNCORRECTABLE_ERROR' }),
    idx('2026-12-03_220000', '2026-12-03T22:00:00-06:00', 'hard reset/power loss'), idx('2026-12-04_090000', '2026-12-04T09:00:00-06:00', 'hard reset/power loss')];
  const h2 = harness({ reading: { ...cool, crashes: [...gap, ...h.r.cur.crashes] }, store }); h2.at(Date.parse('2026-12-04T12:00:00-06:00'));
  const out2 = await h2.n.poll();
  assert.equal(out2.length, 1); assert.equal(out2[0].count, 3); assert.match(out2[0].body, /3 unexpected shutdowns/);
  h2.at(h2.now() + HOUR); assert.deepEqual(await h2.n.poll(), []);
});

test('false positives never notify: disk-error records, simulated crashes and app crashes give no toast', async () => {
  const h = harness({ reading: { ...cool, crashes: [] } }); await h.n.poll();
  h.r.cur = { ...cool, crashes: [idx('2026-12-01_211500', '2026-12-01T21:15:00-06:00', 'disk error'), idx('2026-12-01_211600', '2026-12-01T21:16:00-06:00', 'hard reset/power loss', { simulated: true }),
    idx('2026-12-01_211700', '2026-12-01T21:17:00-06:00', 'app crash', { app: 'game.exe' })] };
  h.at(T0 + HOUR); assert.deepEqual(await h.n.poll(), []);
});

// ---------- rate limit + grouping ----------
test('rate limit: one toast per channel per 10 minutes, a held-back crash waits and still shows once, and a small daily cap', async () => {
  const day = Date.parse('2026-12-05T09:00:00-06:00');
  const h = harness({ reading: { ...cool, crashes: [] } }); h.at(day); await h.n.poll();
  // a crash and a low disk in the same poll: different channels, both allowed
  h.r.cur = { cpuTempC: 45, gpuTempC: 50, drives: [{ letter: 'E', freeGB: 2, totalGB: 26.7 }, { letter: 'F', freeGB: 0.5, totalGB: 7.5 }], crashes: [idx('c1', '2026-12-05T09:01:00-06:00', 'hard reset/power loss')] };
  h.at(day + 2 * MIN); let out = await h.n.poll();
  assert.deepEqual(out.map((x) => x.channel).sort(), ['crash', 'disk'], 'two low drives in one poll = ONE disk toast');
  // another crash 3 minutes later: inside the crash cooldown -> held, not lost
  h.r.cur = { ...h.r.cur, crashes: [idx('c2', '2026-12-05T09:04:00-06:00', 'hard reset/power loss'), idx('c3', '2026-12-05T09:05:00-06:00', 'hard reset/power loss'), ...h.r.cur.crashes] };
  h.at(day + 6 * MIN); out = await h.n.poll(); assert.deepEqual(out.map((x) => x.channel), [], 'F waits for the disk cooldown; c2+c3 wait for the crash cooldown');
  h.at(day + 13 * MIN); out = await h.n.poll();
  const crash = out.filter((x) => x.channel === 'crash'); assert.equal(crash.length, 1); assert.equal(crash[0].count, 2, 'held crashes come out as ONE grouped toast');
  assert.equal(out.filter((x) => x.channel === 'disk').length, 1, 'the second drive gets its turn after the cooldown');
  h.at(day + 30 * MIN); assert.deepEqual(await h.n.poll(), [], 'a drive that stays full is not repeated');
  // daily cap: hot CPU/GPU cycles cannot push the day past DAILY_CAP toasts
  let hot = false; const flip = () => { hot = !hot; h.r.cur = { ...h.r.cur, cpuTempC: hot ? 95 : 40 }; };
  for (let i = 0; i < 40; i++) { flip(); h.at(h.now() + 11 * MIN); await h.n.poll(); await h.n.poll(); }
  const today = h.sent.length;
  assert.equal(today, notify.DAILY_CAP, `exactly the cap (${notify.DAILY_CAP}) and no more, got ${today}`);
  assert.equal(h.n.state.persist.dayCount, today);
  // next day the counter starts over
  h.at(Date.parse('2026-12-06T12:00:00-06:00')); h.r.cur = { ...cool, cpuTempC: 40, crashes: h.r.cur.crashes }; await h.n.poll(); h.r.cur = { ...h.r.cur, cpuTempC: 95 };
  await h.n.poll(); out = await h.n.poll(); assert.equal(out.length, 1); assert.equal(out[0].channel, 'temps');
});

test('temperatures: sustained heat fires once, re-arms below the limit, thresholds configurable, mute = silent, update waits for the game', async () => {
  let s = { alerts: { enabled: true, gpuTempC: 80, cpuTempC: 90, diskFreePct: 10 }, ui: {} }; let gaming = false;
  let t = Date.parse('2026-12-07T09:00:00-06:00'); const sent = []; let reading = { cpuTempC: 50, gpuTempC: 85, drives: [{ letter: 'C', freeGB: 50, totalGB: 500 }], crashes: [] };
  const n = notify.create({ settings: () => s, notify: (x) => sent.push(x), getReading: async () => reading, isGaming: () => gaming, now: () => t, setTimer: () => 0 });
  t += 1000; await n.poll(); assert.equal(sent.length, 0);                                          // one reading is a blip
  t += 1000; await n.poll(); assert.equal(sent.length, 1); assert.ok(sent[0].body.includes('85')); assert.equal(sent[0].channel, 'temps');
  t += 1000; await n.poll(); assert.equal(sent.length, 1);                                          // not repeated
  reading = { ...reading, gpuTempC: 70 }; t += 1000; await n.poll(); reading = { ...reading, gpuTempC: 86 }; t += 1000; await n.poll(); t += 1000; await n.poll();
  assert.equal(sent.length, 1);                                                                     // re-armed, but inside the 10 minute cooldown
  t += notify.COOLDOWN_MS; await n.poll(); assert.equal(sent.length, 2);
  s = { ...s, alerts: { ...s.alerts, gpuTempC: 95 } }; reading = { ...reading, gpuTempC: 90 }; t += 2 * notify.COOLDOWN_MS; await n.poll(); await n.poll(); assert.equal(sent.length, 2);
  s = { ...s, ui: { 'ui.muted': true } }; assert.equal(n.updateReady('2.0.0'), true); assert.equal(sent[sent.length - 1].silent, true);
  assert.equal(n.updateReady('2.0.0'), false, 'the same version is announced once');
  s = { ...s, ui: { 'ui.notify.update': false } }; const k = sent.length; assert.equal(n.updateReady('2.0.1'), false); assert.equal(sent.length, k);
  s = { ...s, ui: {} }; gaming = true; t += notify.COOLDOWN_MS; assert.equal(n.updateReady('3.0.0'), false); assert.equal(sent.length, k);   // never in a game
  gaming = false; assert.equal(n.flushUpdate(), true); assert.ok(/3\.0\.0/.test(sent[sent.length - 1].body)); assert.equal(sent[sent.length - 1].silent, false);
  assert.deepEqual(notify.KINDS, ['update', 'temps', 'problems']);                                  // no file-arrival kind exists
});

// ---------- quiet time ----------
test('quiet: Focus Assist quiet time / presentation / full screen hold every toast; the held crash shows once afterwards', async () => {
  let q = 6;   // QUNS_QUIET_TIME
  let asked = 0;
  const h = harness({ reading: { ...cool, crashes: [] }, quiet: () => { asked++; return q; } }); await h.n.poll();
  assert.equal(asked, 0, 'nothing due = Windows is not even asked (the helper is not kept running)');
  h.r.cur = { ...cool, cpuTempC: 99, crashes: [idx('q1', '2026-12-01T21:00:00-06:00', 'hard reset/power loss')] };
  for (const state of [6, 4, 3, 2, 1, 7]) { q = state; h.at(h.now() + 11 * MIN); assert.deepEqual(await h.n.poll(), [], 'quiet state ' + state); }
  q = 5;   // accepts notifications again
  h.at(h.now() + MIN); const out = await h.n.poll();
  assert.deepEqual(out.map((x) => x.channel).sort(), ['crash', 'temps']);
  assert.equal(out.find((x) => x.channel === 'crash').count, 1);
});

// ---------- one owner ----------
test('one owner: the collector only records (no toast code left), and the app is the only place that creates a Windows toast', () => {
  const alerts = fs.readFileSync(path.join(TELEM, 'alerts.ps1'), 'utf8');
  const blackbox = fs.readFileSync(path.join(TELEM, 'blackbox.ps1'), 'utf8');
  const collector = fs.readFileSync(path.join(TELEM, 'collector.ps1'), 'utf8');
  for (const [name, src] of [['alerts.ps1', alerts], ['blackbox.ps1', blackbox], ['collector.ps1', collector]]) {
    assert.doesNotMatch(src, /ToastNotificationManager|CreateToastNotifier|Show-Toast|BalloonTip|BurntToast/, name + ' must not toast');
  }
  assert.match(alerts, /\$shown = \$false/);
  // in the app, `new Notification` appears only in the toaster
  const hits = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'test' && e.name !== 'node_modules') walk(p); } else if (/\.js$/.test(e.name) && /new Notification\(/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(ROOT, p).replace(/\\/g, '/')); } };
  walk(path.join(ROOT, 'electron'));
  assert.deepEqual(hits, ['electron/notify/toast.js']);
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /createToaster\(/); assert.match(main, /notify-state\.json/); assert.match(main, /notificationState\(\)/);
});

test('toasts replace the previous one of the same channel instead of stacking', () => {
  const live = [];
  class FakeNotification {
    static isSupported() { return true; }
    constructor(o) { this.o = o; this.h = {}; }
    on(ev, f) { this.h[ev] = f; }
    show() { live.push(this); }
    close() { const i = live.indexOf(this); if (i >= 0) live.splice(i, 1); if (this.h.close) this.h.close(); }
  }
  const t = createToaster({ Notification: FakeNotification });
  t.show({ title: 'A', body: '1', channel: 'crash' }); t.show({ title: 'B', body: '2', channel: 'crash' }); t.show({ title: 'C', body: '3', channel: 'crash' });
  assert.deepEqual(live.map((n) => n.o.title), ['C']);
  t.show({ title: 'Hot', body: 'x', channel: 'temps' });
  assert.deepEqual(live.map((n) => n.o.title).sort(), ['C', 'Hot']);
  assert.equal(t.openCount(), 2);
  t.closeAll(); assert.equal(live.length, 0);
  assert.equal(createToaster({ Notification: class { static isSupported() { return false; } } }).show({ title: 'x' }), false);
});

// ---------- the collector side, run for real under Windows PowerShell (no elevation, a throw-away folder) ----------
test('collector: USB disk noise writes no crash record and a collector restart cannot become a crash; a real reset is recorded, alerted only after the first scan', { skip: !WIN }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-bb-')); test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  const evPs = (e) => `(Ev ${q(e.time)} ${q(e.provider)} ${e.id} ${q(e.level)} ${q(e.message)} @{${Object.entries(e.data).map(([k, v]) => `${k}=${q(v)}`).join(';')}})`;
  const usb = [DISK_153, DISK_154('2026-12-01T20:15:20-06:00'), DISK_154('2026-12-01T20:15:25-06:00'), NTFS_140].map(evPs).join(',');
  const reset1 = [KP41('2026-11-21T20:04:56-06:00'), EL6008('2026-11-21T20:05:02-06:00', '8:03:07 PM', '11/21/2026')].map(evPs).join(',');
  const reset2 = [KP41('2026-12-01T15:20:37-06:00'), EL6008('2026-12-01T15:20:43-06:00', '9:40:08 AM', '12/1/2026'), DISK_154('2026-12-01T15:20:50-06:00')].map(evPs).join(',');
  const script = `$ErrorActionPreference='Stop'; Set-StrictMode -Off
$Root = ${q(dir)}
function Write-Log($l, $m) { Add-Content -LiteralPath (Join-Path $Root 'log.txt') "$l $m" }
function NowIso { (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz') }
function Write-Atomic([string]$Path, [string]$Text) { [IO.File]::WriteAllText($Path, $Text) }
function Read-JsonFile([string]$Path) { if (Test-Path -LiteralPath $Path) { Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json } else { $null } }
function Save-State { }
$script:State = @{}; $script:DumpSettings = @{ ok = $true }; $script:Alerts = @()
function Raise-Alert($key, $sev, $title, $msg) { $script:Alerts += $key }
. ${q(path.join(TELEM, 'blackbox.ps1'))}
function Ev($t, $prov, $id, $lvl, $msg, $data) { $d = [DateTimeOffset]::Parse($t).LocalDateTime; [ordered]@{ time = $d.ToString('yyyy-MM-ddTHH:mm:sszzz'); t = $d; log = 'System'; provider = $prov; id = $id; level = $lvl; message = $msg; data = $data } }
$o = [ordered]@{}
$script:FirstEventScan = $true
$o.usbFirst = [string](Write-CrashRecord @(${usb}) $true)
$o.reset1 = [string](Write-CrashRecord @(${reset1}) $true)
$o.alertsFirst = @($script:Alerts).Count
$script:FirstEventScan = $false
$o.usbRestart = [string](Write-CrashRecord @(${usb}) $true)
$o.reset2 = [string](Write-CrashRecord @(${reset2}) $true)
$o.alerts = @($script:Alerts)
$o.files = @(Get-ChildItem -LiteralPath $CrashDir | ForEach-Object { [string]$_.Name } | Sort-Object)
$o.types = @((Get-Content -LiteralPath $CrashIndex -Raw | ConvertFrom-Json) | ForEach-Object { $_.type })
$o.log = [IO.File]::ReadAllText((Join-Path $Root 'log.txt'))
$o | ConvertTo-Json -Compress -Depth 4`;
  const r = spawnSync(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
  assert.ok(!o.usbFirst, 'disk 153/154 + Ntfs 140 on the USB disk: no crash record');
  assert.ok(!o.usbRestart, 'the same noise picked up by a restarted collector: still no crash record');
  assert.match(o.reset1, /^2026-11-21_200307/); assert.match(o.reset2, /^2026-12-01_094008/);
  assert.equal(o.alertsFirst, 0, 'the first scan\'s look-back is history: recorded, never alerted');
  assert.deepEqual(o.alerts, ['crash-' + o.reset2]);
  assert.deepEqual(o.files, ['2026-11-21_200307.json', '2026-12-01_094008.json', 'index.json']);
  assert.deepEqual(o.types, ['hard reset/power loss', 'hard reset/power loss']);
  assert.match(o.log, /disk warning \(not a crash\)/);
});
