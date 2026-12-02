// Built by Hari - MIT License
'use strict';
// 1.0 fixes: the --setup-sensors switch, the tour's sensor step, the Home / Settings / welcome review findings, About card, first-hour card, theme migration.
// Fakes only: nothing here raises a Windows prompt, registers a task or touches the real settings. Temp folders are removed afterwards.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');
const MOD = path.join(ROOT, 'installer', 'payload', 'Tools', 'gift-modules');
const PAGE = read('installer', 'payload', 'StartHere', 'index.html');
const TPL = read('installer', 'payload', 'Tools', 'gift-page-template.html');
const mkTmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-v1fix-')); test.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

// ---------- A2: --setup-sensors ----------
const ss = require('../setup-sensors');
const fakeSvc = (o = {}) => ({
  calls: [],
  status: async () => ({ supported: o.supported !== false, mode: o.mode === undefined ? 'offer' : o.mode, sensorsAvailable: !!o.working, taskInstalled: !!o.task }),
  act: async function (a) { this.calls.push(a); return o.start || { ok: true, started: true }; },
  whenIdle: async () => {},
  _state: () => ({ state: o.end || 'done', message: o.msg || 'Detailed sensors are on.' }),
});

test('--setup-sensors: recognised only as an exact argument', () => {
  assert.equal(ss.hasSwitch(['electron.exe', '.', '--setup-sensors']), true);
  assert.equal(ss.hasSwitch(['x', '--setup-sensors=1']), false);
  assert.equal(ss.hasSwitch(undefined), false);
});

test('--setup-sensors: 0 on success (done or partial), 1223 when the person declines, 1 on any error; the same install action as the card', async () => {
  const out = [];
  for (const [end, code] of [['done', 0], ['partial', 0], ['declined', 1223], ['failed', 1], ['needsPwsh', 1]]) {
    const svc = fakeSvc({ end });
    assert.equal(await ss.run({ svc, print: (l) => out.push(l) }), code, end);
    assert.deepEqual(svc.calls, ['install'], 'one install action, nothing else (one prompt)');
  }
  assert.ok(out.length >= 5, 'prints a line for the launcher');
  assert.equal(await ss.run({ svc: fakeSvc({ start: { ok: false, message: 'wait' } }) }), 1, 'a refused start is an error');
  assert.equal(await ss.run({ svc: fakeSvc({ supported: false }) }), 1);
  assert.equal(await ss.run({ svc: { status: async () => { throw new Error('boom'); } } }), 1, 'a throw is exit 1, never a crash');
});

test('--setup-sensors: already working means exit 0 and no prompt', async () => {
  const svc = fakeSvc({ mode: null, working: true });
  assert.equal(await ss.run({ svc }), 0);
  assert.deepEqual(svc.calls, []);
});

test('main.js: the switch skips the single-instance lock and the window, and exits with the code', () => {
  const m = read('electron', 'main.js');
  assert.match(m, /hasSwitch\(process\.argv\)/);
  assert.match(m, /!SETUP_SENSORS && !app\.requestSingleInstanceLock\(\)/);
  const i = m.indexOf('if (SETUP_SENSORS) {'), j = m.indexOf('createWindow();', i);
  assert.ok(i > 0 && m.indexOf('app.exit(code)', i) > i && m.indexOf('app.exit(code)', i) < j, 'exits before any window is created');
});

// ---------- A1/A4: the card is hidden when sensors already work ----------
test('the Home card is hidden when sensors already work, and offers "Turn on" when they do not', async () => {
  const setup = require('../api/sensor-setup');
  const mk = (sensors) => setup.create({ store: { status: () => ({ state: 'ok' }), wanted: () => [] }, platform: { readSensors: async () => sensors, hasCollectorTask: () => false } });
  assert.equal((await mk({ available: true, cpu: { packageTemp: 51 } }).status()).mode, null);
  assert.equal((await mk({ available: false, cpu: {} }).status()).mode, 'offer');
  const html = require('../home/home').serve('/home', { token: 't', version: '1' }).body;
  assert.match(html, /id="sc"[^>]*hidden/);
  assert.match(html, /Turn on detailed sensors/); assert.match(html, /Windows will ask once/);
  assert.match(html, /class="card sensor-card"/, 'built from the shared card component');
  assert.doesNotMatch(read('electron', 'home', 'compact.css'), /#[0-9a-f]{3,6}\b/i.test.bind(/x/) ? /sensor-card[^}]*#[0-9a-f]{3,6}\b/i : /^$/, 'tokens only');
});

test('Settings has Undo for the detailed sensors', () => {
  assert.match(read('electron', 'api', 'sensor-setup.js'), /action === 'remove'|'remove'/);
  assert.match(read('electron', 'home', 'sensor-card.js'), /act\('remove'\)/);
});

// ---------- A3: gentle collector ----------
test('the collector polls gently and never touches HWiNFO', () => {
  const col = read('electron', 'platform', 'win', 'sensors.js') + read('electron', 'platform', 'win', 'index.js');
  assert.doesNotMatch(col, /hwinfo/i, 'nothing closes or targets HWiNFO outside Game Mode\'s own list');
  const ps = fs.readdirSync(path.join(ROOT, 'installer', 'payload', 'StartHere', 'app', 'telemetry')).filter((f) => /collector/i.test(f));
  assert.ok(ps.length >= 1);
  const src = ps.map((f) => fs.readFileSync(path.join(ROOT, 'installer', 'payload', 'StartHere', 'app', 'telemetry', f), 'utf8')).join('\n');
  assert.doesNotMatch(src, /Stop-Process[^\n]*hwinfo|taskkill[^\n]*hwinfo/i);
});

// ---------- A2: the tour's sensor step ----------
test('tour step: offered only when the card would offer it, skippable, and runs the same install call', async () => {
  const step = await import(pathToFileURL(path.join(ROOT, 'electron', 'welcome', 'sensor-step.js')).href);
  assert.equal(step.shouldOffer({ ok: true, mode: 'offer' }), true);
  for (const d of [null, { ok: false }, { ok: true, mode: null }, { ok: true, mode: 'installed' }, { ok: true, mode: 'offer', supported: false }]) assert.equal(step.shouldOffer(d), false);
  const dom = new JSDOM('<main id="stage"></main>'), doc = dom.window.document, stage = doc.getElementById('stage');
  let skipped = 0; const calls = [];
  const a = step.mount(doc, stage, { call: async (m, u, b) => { calls.push([m, u, b]); return { ok: true }; }, onDone: () => { skipped++; } });
  assert.match(stage.textContent, /Turn on detailed sensors/); assert.match(stage.textContent, /Windows will ask once/);
  a.skip.click(); assert.equal(skipped, 1); assert.deepEqual(calls, [], 'skipping asks for nothing');
  a.skip.click(); assert.equal(skipped, 1, 'done runs once');
  // turn on: POST install, then poll until the flow is idle, then Continue
  let n = 0; const seen = []; let done = 0;
  const b = step.mount(doc, stage, { pollMs: 1, onDone: () => { done++; }, call: async (m, u, body) => { seen.push(m + ' ' + u + (body ? ' ' + body.action : '')); if (m === 'POST') return { ok: true, started: true }; return ++n < 2 ? { ok: true, busy: true, state: 'running', message: 'Waiting' } : { ok: true, busy: false, state: 'done', message: 'Detailed sensors are on.' }; } });
  b.on.click();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(seen[0], 'POST /api/sensors/setup install');
  assert.match(b.msg.textContent, /Detailed sensors are on/); assert.equal(b.skip.textContent, 'Continue'); assert.equal(b.on.hidden, true);
  b.skip.click(); assert.equal(done, 1);
  const boot = read('electron', 'welcome', 'boot.js');
  assert.match(boot, /offerSensors\(tour\)/); assert.match(boot, /sensorStep\.shouldOffer\(d\)/);
  assert.match(boot, /stage\.textContent = ''; offerSensors\(tour\);/, 'wired after the welcome, before the tour cards');
  assert.ok(require('../welcome').FILES['/welcome/sensor-step.js'], 'served');
});

// ---------- B1: Game Mode summary ----------
test('gmSummary counts the Windows steps object and shows friendly browser names', () => {
  for (const src of [path.join(MOD, 'homev1.js')]) {
    const H = require(src);
    const g = H.gmSummary({ active: true, since: '2026-12-01T12:00:00Z', ai: { models: [], voice: 'absent' }, browsers: { closed: ['chrome', 'msedge', 'firefox', 'brave'] }, windows: { power: { status: 'done' }, notifications: { status: 'done' }, windowsUpdate: { status: 'needs-admin' } } }, Date.parse('2026-12-01T12:05:00Z'));
    assert.deepEqual(g.stats, [['AI tools stopped', 0], ['Browsers closed', 4], ['Windows extras paused', 2]]);
    assert.deepEqual(g.paused.map((p) => p.name), ['Chrome', 'Edge', 'Firefox', 'Brave']);
  }
  const inline = /function gmSummary\(g, now\) \{[\s\S]*?\n  \}\n/.exec(PAGE)[0];
  assert.match(inline, /Object\.keys\(g\.windows\)/); assert.match(PAGE, /BROWSER_NAMES = \{ chrome: 'Chrome', msedge: 'Edge'/);
});

// ---------- B2/B4: theme ----------
test('theme: compact has no inline script; the saved choice reaches every page through nativeTheme; the label names the theme showing', () => {
  const c = read('electron', 'home', 'compact.html');
  assert.doesNotMatch(c, /<script>(?!<)/); assert.match(c, /<script src="\/chrome\/theme\.js">/);
  const m = read('electron', 'main.js');
  assert.match(m, /nativeTheme\.themeSource = themeChoice\(\)/); assert.match(m, /themeSource !== themeChoice\(\)/);
  for (const t of [PAGE, TPL]) {
    assert.match(t, /function themeLabel\(\) \{ var a = root\.getAttribute\("data-theme"\)[^}]*matchMedia\("\(prefers-color-scheme: dark\)"\)/);
    assert.match(t, /<span data-theme-label>light<\/span>/);
    assert.match(t, /store\("hg-theme-picked", "1"\)/);
  }
});

test('theme migration: a theme nobody picked is cleared once; a hand-picked one stays; it runs once', () => {
  const settings = require('../settings');
  const dir = mkTmp();
  settings.init(dir);
  assert.equal(settings.patch({ theme: 'dark', ui: { 'ui.windowTheme': 'dark' } }).ok, true);
  settings.patch({ ui: { 'ui.themePicked': null } });   // the old page wrote dark for everyone: never hand-picked
  assert.equal(settings.migrateTheme(), true);
  assert.equal(settings.load().theme, 'auto'); assert.equal(settings.load().ui['ui.windowTheme'], undefined);
  settings.patch({ theme: 'dark' });   // now a real pick
  assert.equal(settings.load().ui['ui.themePicked'], true);
  assert.equal(settings.migrateTheme(), false, 'once');
  assert.equal(settings.load().theme, 'dark');
  const dir2 = mkTmp(); settings.init(dir2);
  settings.patch({ theme: 'light' }); settings.patch({ ui: { 'ui.themeFix': null } });
  settings.migrateTheme(); assert.equal(settings.load().theme, 'light', 'a hand-picked theme survives');
  settings.init(mkTmp());
  for (const f of [read('electron', 'chrome', 'theme.js'), read('electron', 'page.js')]) assert.match(f, /hg-theme-fix/);
  assert.match(read('electron', 'home', 'compact.js'), /hg-theme-picked/);
});

// ---------- B3: Escape ----------
test('Escape in a text box with a draft blurs first, the next Escape closes', () => {
  const P = require(path.join(MOD, 'settings-pages.js'));
  assert.equal(P.keyAction('Escape', { field: true, dirty: true }), 'blur');
  assert.equal(P.keyAction('Escape', { field: true, dirty: false }), 'close');
  assert.equal(P.keyAction('Escape', {}), 'close');
  for (const s of [read('installer', 'payload', 'Tools', 'gift-modules', 'settings.js'), PAGE]) {
    assert.match(s, /t\.value !== t\.defaultValue/); assert.match(s, /act === 'blur'\) \{ if \(t\.blur\) t\.blur\(\); \}/);
  }
});

// ---------- B5: first run ends on the full dashboard, welcome is the HariAI size ----------
test('first run: the welcome and tour are 1040x760 and centred; after the tour the full dashboard opens through the normal switch', () => {
  const { SIZES } = require('../chrome');
  assert.equal(SIZES.welcome.width, 1040); assert.equal(SIZES.welcome.height, 760);
  const m = read('electron', 'main.js');
  assert.match(m, /welcomePending \? WELCOME : startFull\(\) \? FULL : COMPACT\), center: true/);
  assert.match(m, /resizeFor\(WELCOME\);\n\s+win\.loadURL\(ORIGIN \+ '\/welcome'\)/);
  const boot = read('electron', 'welcome', 'boot.js');
  assert.match(boot, /window\.pcm\.openFull\('\/'\)/); assert.doesNotMatch(boot, /location\.href = '\/home'/);
});

// ---------- lead: name, first hour, icon, About, Health Check, Ready ----------
test('welcome asks "What should I call you?", prefilled from welcome.json (USB installer) or the Windows account; saved as ui.greetName', () => {
  const u = require('../api/username');
  const dir = mkTmp();
  fs.mkdirSync(path.join(dir, 'HariApps'));
  assert.equal(u.welcomeName({ LOCALAPPDATA: dir }, { username: 'ravi' }), 'Ravi', 'no file: the account name');
  fs.writeFileSync(path.join(dir, 'HariApps', 'welcome.json'), JSON.stringify({ name: '  maya  ' }));
  assert.equal(u.welcomeName({ LOCALAPPDATA: dir }, { username: 'ravi' }), 'Maya');
  fs.writeFileSync(path.join(dir, 'HariApps', 'welcome.json'), '{ broken');
  assert.equal(u.welcomeName({ LOCALAPPDATA: dir }, { username: 'ravi' }), 'Ravi', 'unreadable file falls back');
  assert.equal(u.welcomeName({}, { username: 'admin' }), '', 'a generic account name is not offered');
  const w = require('../welcome');
  assert.deepEqual(JSON.parse(w.serve('/welcome/prefill', { prefill: () => 'Maya' }).body), { name: 'Maya' });
  assert.deepEqual(JSON.parse(w.serve('/welcome/prefill', { prefill: () => { throw new Error('x'); } }).body), { name: '' });
  assert.equal(JSON.parse(w.serve('/welcome/prefill', {}).body).name, '');
  assert.equal(JSON.parse(read('electron', 'welcome', 'en.json'))['welcome.gift.ask'], 'What should I call you?');
  const boot = read('electron', 'welcome', 'boot.js');
  assert.match(boot, /'\/welcome\/prefill'/); assert.match(boot, /body\.ui\['ui\.greetName'\]/);
  assert.match(PAGE, /'ui\.greetName', 'Name on Home'|row\('greetName', 'Name on Home'/, 'Settings keeps a field to change it');
});

test('the first-hour card has Hide, remembers it, and a finished list hides it for good', () => {
  for (const t of [PAGE, TPL]) {
    assert.match(t, /id="fh-card-hide"/); assert.match(t, /function fhHide\(\)/);
    assert.match(t, /hg-fh-hide/); assert.match(t, /if \(boxes\.length && n === boxes\.length\) fhHide\(\)/);
  }
});

test('the app icon is locked: no icon picker in Settings, and the shortcut uses the new icon', () => {
  const s = read('installer', 'payload', 'Tools', 'gift-modules', 'settings.js');
  assert.doesNotMatch(s, /'Dashboard icon',\n/); assert.doesNotMatch(s, /iconRow|aiIconRow/);
  assert.ok(fs.existsSync(path.join(ROOT, 'installer', 'payload', 'StartHere', 'app', 'pc-manager.ico')));
  assert.match(read('installer', 'Install-PCManager.ps1'), /pc-manager\.ico/);
});

test('About is an in-app card, not a native message box; Recycle Bin and Game Mode browser confirms stay native', async () => {
  const m = read('electron', 'main.js');
  assert.doesNotMatch(m, /title: 'About PC Manager'/);
  assert.match(m, /type: 'warning', title, message: title/); assert.match(m, /Close your browsers for Game Mode\?/);
  const dom = new JSDOM('<body><button id="o">About</button></body>');
  const w = dom.window; w.pcm = { about: async () => ({ version: '1.0.0' }), licenses: () => { w.__lic = (w.__lic || 0) + 1; } };
  const about = require('../chrome/about.js');
  w.document.getElementById('o').focus();
  about.open(w); await new Promise((r) => setTimeout(r, 10));
  const card = w.document.getElementById('pcm-about-card');
  assert.ok(card); assert.match(card.textContent, /PC Manager/); assert.match(card.textContent, /Version 1\.0\.0/); assert.match(card.textContent, /Built by Hari/);
  about.open(w); assert.equal(w.document.querySelectorAll('#pcm-about-card').length, 1, 'one card at a time');
  [...card.querySelectorAll('button')].find((b) => b.textContent === 'Licenses').click(); assert.equal(w.__lic, 1);
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(w.document.getElementById('pcm-about-card'), null, 'Escape closes it');
  assert.equal(w.document.activeElement.id, 'o', 'focus goes back');
  assert.match(read('electron', 'page.js'), /pcmAbout\.open\(\)/); assert.ok(require('../chrome').serve('/chrome/about.js'));
  assert.match(read('electron', 'chrome', 'chrome.css'), /\.pcm-about\b/);
});

test('no "Health Check" wording left in the glossary or the page, and the Ready page has no "Check again" button', () => {
  assert.doesNotMatch(read('installer', 'payload', 'Tools', 'gift-modules', 'glossary.json'), /Health [Cc]heck/);
  assert.doesNotMatch(PAGE, /Health Check|Health checks/); assert.doesNotMatch(PAGE, /<span class="label">Health check<\/span>/);
  for (const t of [PAGE, read('installer', 'payload', 'Tools', 'gift-modules', 'ready.js')]) { assert.doesNotMatch(t, /Check again/); assert.doesNotMatch(t, /querySelector\('\.hg-rd-again'\)/); }
});

// ---------- Settings > Sensors and fans: the "Detailed sensors" row (the Undo the Home card points to) ----------
test('Settings: a Detailed sensors row sits in Sensors and fans and uses the same trusted flow as the card', () => {
  const path2 = require('node:path'), fs2 = require('node:fs');
  const js = fs2.readFileSync(path2.join(__dirname, '..', '..', 'installer', 'payload', 'Tools', 'gift-modules', 'settings.js'), 'utf8');
  assert.match(js, /\['fans', 'Fan names', \[cz\.fans, own\.detailed\]\]/, 'inside the existing topic, so the 22 topics / 6 sections stay');
  assert.match(js, /own\.detailed = secDetailedSensors\(\)/);
  assert.match(js, /call\('get', '\/api\/sensors\/setup'/);
  assert.match(js, /call\('post', '\/api\/sensors\/setup', \{ action \}/, 'the same endpoint as the card: one Windows prompt, only from this click');
  assert.match(js, /_mode = v\.button === 'undo' \? 'remove' : 'install'/);
});

test('Settings: the Detailed sensors row shows On / Off and Turn on / Undo from the same status the card uses', () => {
  const vm = require('node:vm'), fs2 = require('node:fs'), path2 = require('node:path');
  const win = { addEventListener() {}, removeEventListener() {} };
  vm.runInNewContext(fs2.readFileSync(path2.join(__dirname, '..', '..', 'installer', 'payload', 'Tools', 'gift-modules', 'settings.js'), 'utf8'), { window: win, document: {}, console });
  const f = win.HGViews.settings._detailedState;
  assert.equal(typeof f, 'function');
  const off = f({ ok: true, taskInstalled: false, sensorsAvailable: false, busy: false, state: 'idle' });
  assert.deepEqual([off.status, off.button], ['Off', 'on']);
  const on = f({ ok: true, taskInstalled: true, sensorsAvailable: true, busy: false, state: 'idle' });
  assert.deepEqual([on.status, on.button], ['On', 'undo']);
  const works = f({ ok: true, taskInstalled: false, sensorsAvailable: true, busy: false });
  assert.deepEqual([works.status, works.button], ['On', null], 'sensors already work by themselves: nothing to undo');
  const busy = f({ ok: true, taskInstalled: false, busy: true, state: 'running', message: 'Waiting' });
  assert.deepEqual([busy.status, busy.button, busy.busy], ['Working...', null, true]);
  assert.equal(f({ ok: false }).button, null);
  assert.equal(f({ ok: true, supported: false }).status, 'Windows only');
  assert.equal(f(undefined).known, false);
});
