// Built by Hari - MIT License
'use strict';
// The Apple pass: window chrome (no Windows title bar, the app draws its own) on every window, the one-screen welcome, the app icon,
// thin scrollbars, and "no health-check button".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { JSDOM } = require('jsdom');
const chrome = require('../chrome');
const bar = require('../chrome/windowbar.js');
const page = require('../page');
const home = require('../home/home');
const welcome = require('../welcome');
const licenses = require('../licenses');
const settings = require('../settings');

const root = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').split('\r\n').join('\n');
const css = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

/** A window that behaves like Electron's for the calls the chrome makes. */
function fakeWindow(over = {}) {
  const w = new EventEmitter();
  Object.assign(w, {
    max: false, min: false, focused: true, closed: false, destroyed: false, bg: null, canMax: true, canMin: true,
    isDestroyed() { return w.destroyed; }, isMaximized() { return w.max; }, isFocused() { return w.focused; }, isFullScreen() { return false; },
    isMaximizable() { return w.canMax; }, isMinimizable() { return w.canMin; },
    maximize() { w.max = true; w.emit('maximize'); }, unmaximize() { w.max = false; w.emit('unmaximize'); },
    minimize() { w.min = true; w.emit('minimize'); }, close() { w.closed = true; }, setBackgroundColor(c) { w.bg = c; },
  }, over);
  return w;
}

// ---------- the window itself ----------
test('a window has no Windows title bar or frame, keeps resize and snap, and opens in the page colour', () => {
  const o = chrome.windowOptions({ theme: 'system', systemDark: false });
  assert.equal(o.frame, false, 'no native caption and no native border');
  assert.equal(o.thickFrame, true, 'Windows resize edges, snap and animations stay');
  assert.equal(o.resizable, true); assert.equal(o.maximizable, true); assert.equal(o.minimizable, true);
  assert.equal(o.show, false, 'shown only when painted');
  assert.equal(o.fullscreenable, false);
  assert.ok(!('titleBarStyle' in o) && !('titleBarOverlay' in o) && !('alwaysOnTop' in o), 'one way to do the chrome; never on top');
  assert.equal(o.title, 'PC Manager');
  // the small import window: fixed size, still frameless and still in the page colour
  const f = chrome.windowOptions({ theme: 'dark', fixed: true, title: 'PC Manager setup' });
  assert.equal(f.frame, false); assert.equal(f.resizable, false); assert.equal(f.maximizable, false); assert.equal(f.backgroundColor, chrome.BG.dark);
  for (const s of [chrome.SIZES.full, chrome.SIZES.compact]) assert.ok(s.minWidth >= 360 && s.minHeight >= 400 && s.width >= s.minWidth);
});

test('no dark flash: the pre-paint colour is the page colour of the chosen theme and follows theme changes', () => {
  assert.equal(chrome.backgroundFor('light', true), chrome.BG.light, 'a chosen theme beats Windows');
  assert.equal(chrome.backgroundFor('dark', false), chrome.BG.dark);
  assert.equal(chrome.backgroundFor('system', true), chrome.BG.dark);
  assert.equal(chrome.backgroundFor('system', false), chrome.BG.light);
  assert.equal(chrome.backgroundFor(undefined, false), chrome.BG.light);
  // the two colours are exactly --bg in the token file
  const bgs = [...read('electron', 'theme', 'tokens.css').matchAll(/--bg:(#[0-9a-f]{6})/g)].map((m) => m[1]);
  assert.equal(bgs[0], chrome.BG.light);
  assert.ok(bgs.length >= 3 && bgs.slice(1).every((c) => c === chrome.BG.dark));
  const w = fakeWindow();
  assert.equal(chrome.syncBackground(w, 'dark', false), chrome.BG.dark); assert.equal(w.bg, chrome.BG.dark);
  chrome.syncBackground(w, 'system', false); assert.equal(w.bg, chrome.BG.light);
  assert.equal(chrome.syncBackground(null, 'dark', false), null);
  assert.equal(chrome.syncBackground(fakeWindow({ destroyed: true }), 'dark', false), null);
  for (const [v, want] of [['light', 'light'], ['dark', 'dark'], ['auto', 'system'], [null, 'system'], [{}, 'system']]) assert.equal(chrome.cleanTheme(v), want);
});

test('window actions: minimise, maximise / restore, close, state; unknown actions and missing windows are safe', () => {
  const w = fakeWindow();
  assert.deepEqual(chrome.act(w, 'state'), { maximized: false, focused: true, fullscreen: false, canMaximize: true, canMinimize: true });
  assert.equal(chrome.act(w, 'toggleMaximize').maximized, true); assert.equal(w.max, true);
  assert.equal(chrome.act(w, 'toggleMaximize').maximized, false); assert.equal(w.max, false, 'the same button restores');
  chrome.act(w, 'minimize'); assert.equal(w.min, true);
  chrome.act(w, 'destroy'); chrome.act(w, 'setAlwaysOnTop'); chrome.act(w, '__proto__'); assert.equal(w.closed, false, 'only the four known actions do anything');
  chrome.act(w, 'close'); assert.equal(w.closed, true);
  const fixed = fakeWindow({ canMax: false, canMin: false });
  chrome.act(fixed, 'toggleMaximize'); chrome.act(fixed, 'minimize');
  assert.equal(fixed.max, false); assert.equal(fixed.min, false, 'a window that cannot be maximised or minimised is left alone');
  for (const none of [null, undefined, fakeWindow({ destroyed: true })]) {
    for (const a of chrome.ACTIONS) assert.deepEqual(chrome.act(none, a), { maximized: false, focused: false, fullscreen: false, canMaximize: false, canMinimize: false });
  }
});

test('the page hears about maximise, restore, focus and blur; a page can only act on its own window', () => {
  const w = fakeWindow();
  const seen = [];
  const off = chrome.watchWindow(w, (ch, s) => seen.push([ch, s]));
  w.maximize(); w.focused = false; w.emit('blur'); w.unmaximize();
  assert.deepEqual(seen.map(([ch, s]) => [ch, s.maximized, s.focused]), [[chrome.WINDOW_EVENT, true, true], [chrome.WINDOW_EVENT, true, false], [chrome.WINDOW_EVENT, false, false]]);
  off(); w.maximize(); assert.equal(seen.length, 3, 'unsubscribed');
  w.destroyed = true; chrome.watchWindow(w, () => { throw new Error('a destroyed window sends nothing'); }); w.emit('focus');

  const handlers = {};
  const a = fakeWindow(), b = fakeWindow();
  const themes = [];
  chrome.registerIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, BrowserWindow: { fromWebContents: (wc) => (wc === 'A' ? a : wc === 'B' ? b : null) }, onTheme: (t) => themes.push(t) });
  handlers[chrome.WINDOW_CHANNEL]({ sender: 'A' }, 'close');
  assert.equal(a.closed, true); assert.equal(b.closed, false, 'the other window is untouched');
  assert.equal(handlers[chrome.WINDOW_CHANNEL]({ sender: 'B' }, 'toggleMaximize').maximized, true);
  assert.equal(handlers[chrome.WINDOW_CHANNEL]({ sender: 'nobody' }, 'close').focused, false);
  assert.equal(handlers[chrome.THEME_CHANNEL]({ sender: 'A' }, 'dark'), 'dark');
  assert.equal(handlers[chrome.THEME_CHANNEL]({ sender: 'A' }, '<script>'), 'system');
  assert.deepEqual(themes, ['dark', 'system']);
});

// ---------- the top bar in the page ----------
test('window buttons: Minimize, Maximize / Restore, Close; a fixed window only gets what it can do', () => {
  assert.deepEqual(bar.controls({ maximized: false }).map((c) => [c.id, c.label, c.act]), [['min', 'Minimize', 'minimize'], ['max', 'Maximize', 'toggleMaximize'], ['close', 'Close', 'close']]);
  assert.deepEqual(bar.controls({ maximized: true }).map((c) => c.label), ['Minimize', 'Restore', 'Close']);
  assert.equal(bar.controls({ maximized: true })[1].glyph, 'restore');
  assert.deepEqual(bar.controls({ canMaximize: false, canMinimize: false }).map((c) => c.id), ['close']);
  assert.deepEqual(bar.controls(null).map((c) => c.id), ['min', 'max', 'close']);
  for (const g of Object.values(bar.GLYPH)) assert.match(g, /^M[\d. a-zA-Z-]+$/);
});

test('the bar in a page: real buttons with names, wired to the window, in step with its state, and it reports the theme choice', async () => {
  const dom = new JSDOM('<!doctype html><html><body><header id="pcm-bar"></header><main id="main" style="overflow:auto"></main></body></html>', { url: 'https://app.test/', runScripts: 'outside-only' });
  const { window } = dom; const doc = window.document;
  const calls = []; let onChange = null; const themes = [];
  const win = {
    state: async () => ({ maximized: false, focused: true, canMaximize: true, canMinimize: true }),
    minimize: async () => { calls.push('minimize'); }, close: async () => { calls.push('close'); },
    toggleMaximize: async () => { calls.push('toggleMaximize'); return { maximized: true, focused: true }; },
    onChange: (cb) => { onChange = cb; return () => { onChange = null; }; }, theme: (t) => themes.push(t),
  };
  // the script is written for the page: run it there; it finds the bar and the preload's window bridge by itself
  window.pcm = { win };
  window.eval(read('electron', 'chrome', 'windowbar.js'));
  const head = doc.getElementById('pcm-bar');
  await new Promise((r) => setTimeout(r, 20));
  const m = head.__pcm;
  assert.ok(m, 'mounted on its own');
  const btns = [...head.querySelectorAll('.pcm-wc button')];
  assert.deepEqual(btns.map((b) => b.getAttribute('aria-label')), ['Minimize', 'Maximize', 'Close']);
  assert.ok(btns.every((b) => b.type === 'button' && b.title && b.querySelector('svg path')), 'real buttons with a name and a glyph');
  assert.equal(head.querySelector('.pcm-wc').getAttribute('role'), 'group');
  btns[0].click(); btns[1].click();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(calls, ['minimize', 'toggleMaximize']);
  assert.equal(head.querySelector('.pcm-wc-max').getAttribute('aria-label'), 'Restore', 'the same button now restores');
  assert.ok(doc.body.classList.contains('win-max'));
  onChange({ maximized: false, focused: false });
  assert.ok(doc.body.classList.contains('win-blur') && !doc.body.classList.contains('win-max'), 'a window in the background goes quiet');
  assert.equal(head.querySelector('.pcm-wc-max').getAttribute('aria-label'), 'Maximize');
  head.querySelector('.pcm-wc-close').click(); await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls.at(-1), 'close');
  // theme choice: 'system' until the person picks one; the report follows the page's theme switch
  assert.deepEqual(themes, ['system']);
  window.localStorage.setItem('hg-theme-v2', 'dark'); m.report(); m.report();
  assert.deepEqual(themes, ['system', 'dark'], 'reported once per change');
  assert.equal(bar.themeChoice({ getItem: () => 'light' }), 'light');
  assert.equal(bar.themeChoice({ getItem: () => { throw new Error('off'); } }), 'system');
  // the hairline under the bar only once the content has scrolled
  const main = doc.getElementById('main');
  main.scrollTop = 40; main.dispatchEvent(new window.Event('scroll'));
  assert.ok(head.classList.contains('scrolled') && main.classList.contains('is-scrolling'));
  m.destroy(); assert.equal(head.querySelector('.pcm-wc'), null); assert.equal(onChange, null);
  // without a window bridge (a plain browser) nothing is added and nothing throws
  const m2 = window.PCMBar.mount(head, { win: undefined, scroller: main });
  assert.equal(head.querySelector('.pcm-wc'), null); m2.destroy();
});

test('chrome.css: the bar is the drag region with no fill of its own, controls are not; Close turns red; the window never scrolls as a whole; tokens only', () => {
  const c = css(read('electron', 'chrome', 'chrome.css'));
  const rule = (sel) => { const i = c.indexOf(sel + ' {'); assert.ok(i >= 0, sel); return c.slice(i, c.indexOf('}', i)); };
  assert.match(rule('.pcm-bar'), /-webkit-app-region:\s*drag/);
  assert.match(rule('.pcm-bar'), /background:\s*transparent/);
  assert.match(rule('.pcm-bar'), /border-bottom:\s*1px solid transparent/, 'no line under the bar until content scrolls');
  assert.match(rule('.pcm-bar'), /height:\s*var\(--bar-h\)/);
  assert.match(c, /\.pcm-bar button,[^{]*\{\s*-webkit-app-region:\s*no-drag/);
  assert.match(rule('.pcm-wc-close:hover'), /background:\s*var\(--dn\)/);
  assert.match(rule('.pcm-wc-btn'), /width:\s*var\(--ctl-w\)/);
  assert.match(rule('.pcm-wc-btn'), /border:\s*0/);
  assert.match(c, /html\.pcm-shell, html\.pcm-shell body \{[^}]*overflow:\s*hidden/);
  assert.match(c, /\[data-pcm-scroll\] \{[^}]*overflow-y:\s*auto/);
  assert.match(c, /prefers-reduced-motion:\s*no-preference/, 'motion only when the system allows it');
  for (const f of [['electron', 'chrome', 'chrome.css'], ['electron', 'welcome', 'welcome.css'], ['electron', 'home', 'compact.css'], ['electron', 'theme', 'pcm-theme.css'], ['electron', 'theme', 'components.css']]) {
    const t = css(read(...f));
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(t) && !/rgba?\(/.test(t), f.join('/') + ': colours come from the tokens');
    assert.ok(!/font-family:\s*["']?(Segoe|Arial|Helvetica)/i.test(t), f.join('/') + ': the font comes from the tokens');
  }
});

test('tokens: thin scrollbars with no track that show on hover or while scrolling; all motion stops when the system asks', () => {
  const t = css(read('electron', 'theme', 'tokens.css'));
  assert.match(t, /--bar-h:48px/); assert.match(t, /--ctl-w:46px/); assert.match(t, /--sb:10px/);
  assert.match(t, /::-webkit-scrollbar\{width:var\(--sb\)/);
  assert.match(t, /::-webkit-scrollbar-track,::-webkit-scrollbar-corner\{background:transparent\}/);
  assert.match(t, /::-webkit-scrollbar-button\{display:none/);
  assert.match(t, /::-webkit-scrollbar-thumb\{background:transparent/);
  assert.match(t, /\*:hover::-webkit-scrollbar-thumb,\.is-scrolling::-webkit-scrollbar-thumb\{background-color:var\(--sb-thumb\)\}/);
  assert.match(t, /prefers-reduced-motion:reduce\)\{\s*:root\{--dur-1:0ms;--dur-2:0ms;--dur-3:0ms;--dur-4:0ms\}\s*\*,\*::before,\*::after\{animation:none!important;transition:none!important/);
  for (const k of ['--hair', '--fill', '--fill-2', '--e-card', '--material-bar', '--ease-spring', '--tr-hero', '--fs-hero']) assert.ok(t.includes(k + ':'), k);
});

// ---------- every window the app owns ----------
test('every page starts with the top bar and loads the bar script; every window is created frameless', () => {
  const dash = page.build({ file: path.join(root, 'installer', 'payload', 'StartHere', 'index.html'), token: 't', version: '1.0.0', showSplash: false });
  const compact = home.serve('/home', { token: 't', version: '1.0.0' }).body;
  const wel = welcome.serve('/welcome', { token: 't' }).body;
  const confirm = read('electron', 'firstrun', 'confirm.html');
  const lic = licenses.html('text', 'light');
  for (const [name, html] of [['dashboard', dash], ['compact', compact], ['welcome', wel], ['import window', confirm], ['licenses', lic]]) {
    assert.ok(/<header class="pcm-bar" id="pcm-bar">/.test(html), name + ': top bar');
    assert.ok(/class="pcm-brand"/.test(html) && html.includes('PC Manager'), name + ': brand in the bar');
    assert.ok(/chrome\/chrome\.css/.test(html) && /theme\/tokens\.css/.test(html), name + ': chrome and tokens');
    assert.ok(html.indexOf('tokens.css') < html.indexOf('chrome.css'), name + ': tokens first');
    assert.ok(/pcm-shell/.test(html), name + ': the window does not scroll as a whole');
  }
  for (const [name, html] of [['dashboard', dash], ['compact', compact], ['welcome', wel], ['import window', confirm]]) assert.ok(/chrome\/windowbar\.js"><\/script>/.test(html), name + ': window buttons');
  // Licenses runs no scripts: its Close is a link the window turns into "close"
  assert.ok(lic.includes(`href="${licenses.CLOSE}"`) && lic.includes('aria-label="Close"') && !/<script/.test(lic) && lic.includes('data-theme="light"'));
  assert.ok(licenses.html('<b>&', 'dark').includes('&lt;b&gt;&amp;') && licenses.html('x').includes('data-theme="dark"'));
  assert.match(licenses.CSP, /default-src 'none'/); assert.doesNotMatch(licenses.CSP, /script/);
  assert.equal(licenses.serve('/licenses/x', {}), null);
  // the dashboard: only #main scrolls, and the page's own "scroll the window" calls go there
  assert.ok(dash.includes('window.scrollTo=function') && dash.includes('"scrollY"') && dash.includes('r.classList.add("pcm-shell")'));
  const theme = css(read('electron', 'theme', 'pcm-theme.css'));
  assert.match(theme, /html\.pcm-shell main\{[^}]*overflow-y:auto/);
  assert.match(theme, /html\.pcm-shell \.side\{[^}]*border:0/, 'no line beside the sidebar');
  assert.match(theme, /html\.pcm-shell \.side \.brand-row\{display:none\}/, 'the brand lives in the top bar');
  assert.match(theme, /\.card,\.stat,\.panel,\.hg-settings-card\{border:0;[^}]*box-shadow:var\(--e-card\)/, 'cards rest on a shadow, not a border');
  // the files the bar needs are served, and nothing else under /chrome
  for (const f of Object.keys(chrome.FILES)) assert.equal(chrome.serve(f).status, 200, f);
  for (const bad of ['/chrome/../main.js', '/chrome/', '/chrome/__proto__', '/chrome/chrome.js']) assert.equal(chrome.serve(bad), null, bad);
  // main process: every BrowserWindow goes through chrome.windowOptions; nothing is topmost, full screen or shown before it is painted
  const main = read('electron', 'main.js'), conf = read('electron', 'firstrun', 'confirm.js'), licjs = read('electron', 'licenses.js');
  assert.match(main, /new BrowserWindow\(\{\s*\.\.\.chrome\.windowOptions\(/);
  assert.match(conf, /new BrowserWindow\(\{\s*\.\.\.\(chrome \|\| chromeMain\.windowOptions\(/);
  assert.match(licjs, /new BrowserWindow\(\{ \.\.\.\(chrome \|\| \{\}\)/);
  assert.match(main, /licenses\.open\(\{[^\n]*chrome: chrome\.windowOptions\(/);
  assert.match(main, /firstrunWindow\.ask\(view, \{[^\n]*chrome: chrome\.windowOptions\(/);
  for (const src of [main, conf, licjs]) {
    assert.ok(!/alwaysOnTop|setAlwaysOnTop|fullscreen:\s*true|kiosk|titleBarStyle|titleBarOverlay|frame:\s*true/.test(src));
    assert.match(src, /once\('ready-to-show'/);
  }
  assert.match(main, /chrome\.watchWindow\(w,/); assert.match(main, /nativeTheme\.on\('updated', syncWindowColours\)/);
  assert.match(main, /chrome\.registerIpc\(\{ ipcMain, BrowserWindow, onTheme:/);
  for (const pre of [read('electron', 'preload.js'), read('electron', 'firstrun', 'confirm-preload.js')]) {
    for (const a of chrome.ACTIONS) assert.ok(pre.includes(`ipcRenderer.invoke('pcm:win', '${a}')`), a);
    assert.ok(pre.includes("ipcRenderer.on('pcm:win-changed'"));
  }
  assert.ok(!read('electron', 'firstrun', 'confirm-preload.js').includes('pcm:win-theme'), 'the small windows never change the saved theme');
});

// ---------- the welcome ----------
test('the one-screen welcome: owed to a brand-new install only, shown once, before the tour', () => {
  assert.equal(welcome.needsGift({ ui: { 'ui.welcomed': false } }), true);
  assert.equal(welcome.needsGift({ ui: {} }), false, 'someone who already had PC Manager never sees it');
  assert.equal(welcome.needsGift({ ui: { 'ui.welcomed': true } }), false);
  assert.equal(welcome.needsGift({ ui: { 'ui.welcomed': false, 'ui.firstRunDone': true } }), false);
  assert.equal(welcome.needsGift(null), false);
  // a launch with no settings file is a new install
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-gift-'));
  settings.init(fresh);
  assert.equal(settings.isFresh(), true);
  assert.equal(welcome.markFresh(settings), true);
  assert.equal(settings.load().ui['ui.welcomed'], false);
  assert.equal(welcome.needsGift(settings.load()), true);
  assert.equal(welcome.markFresh(settings), false, 'marked once');
  // the next launch (settings exist now): still owed until Continue is pressed, then never again
  settings.init(fresh);
  assert.equal(settings.isFresh(), false); assert.equal(welcome.markFresh(settings), false);
  assert.equal(welcome.needsGift(settings.load()), true);
  settings.patch({ ui: { 'ui.welcomed': true } });
  assert.equal(welcome.needsGift(settings.load()), false);
  settings.patch({ ui: { 'ui.firstRunDone': false } });   // "Show the tour again"
  assert.equal(welcome.needsGift(settings.load()), false, 'the tour can come back; the welcome does not');
  // an upgrade: settings were there before this version
  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-gift-old-'));
  fs.writeFileSync(path.join(old, 'settings.json'), JSON.stringify({ ui: { 'ui.startView': 'compact' } }));
  settings.init(old);
  assert.equal(welcome.markFresh(settings), false); assert.equal(welcome.needsGift(settings.load()), false);
  assert.match(read('electron', 'main.js'), /welcome\.markFresh\(settings\)/);
});

test('the welcome page: mark, two lines, one button, Built by Hari; greets by a known name, never a built-in one', () => {
  const en = JSON.parse(read('electron', 'welcome', 'en.json'));
  assert.equal(en['welcome.gift.title'], 'Welcome.');
  assert.equal(en['welcome.gift.title.named'], 'Welcome, {name}.');
  assert.equal(en['welcome.gift.lead'], 'This was made for you.');
  assert.equal(en['welcome.gift.go'], 'Continue');
  assert.equal(en['welcome.gift.foot'], 'Built by Hari');
  const boot = read('electron', 'welcome', 'boot.js');
  assert.match(boot, /first\.welcomed === false && !first\.firstRunDone\) showGift\(first\); else tour\(\)/);
  assert.match(boot, /api\.settings\.set\(\{ welcomed: true, greetName: typed/);
  assert.match(boot, /e\.key === 'Escape' \|\| \(e\.key === 'Enter'/);   // Enter also works from the name box
  assert.match(boot, /body\.ui\['ui\.welcomed'\] = p\.welcomed === true/);
  assert.ok(!/\bHari\b/.test((boot + JSON.stringify(en)).replace(/HariAI|Built by Hari|A note from Hari|Hari's note|Set up by Hari|Hari note|MIT License|builtby-hariAI/g, '')), 'no person is hard-coded');
  const wcss = css(read('electron', 'welcome', 'welcome.css'));
  assert.match(wcss, /\.wl-title \{[^}]*font-size:\s*var\(--fs-hero\)/);
  assert.match(wcss, /@media \(prefers-reduced-motion: no-preference\) \{[^@]*\.wl-face/);
  const html = welcome.serve('/welcome', { token: 't' }).body;
  assert.ok(!/hari-signature\.css/.test(html), 'one token file: /theme/tokens.css');
  assert.ok(!Object.keys(welcome.FILES).some((f) => /hari-signature|\.woff2/.test(f)));
});

// ---------- the icon ----------
test('the app icon: one .ico with every size Windows asks for, used by the window, the tray, the installer and the .exe', () => {
  const ico = fs.readFileSync(chrome.iconPath());
  assert.equal(ico.readUInt16LE(0), 0); assert.equal(ico.readUInt16LE(2), 1, 'an icon file');
  const n = ico.readUInt16LE(4);
  const sizes = Array.from({ length: n }, (_, i) => ico[6 + 16 * i] || 256).sort((a, b) => a - b);
  for (const s of [16, 20, 24, 32, 40, 48, 64, 256]) assert.ok(sizes.includes(s), 'size ' + s);
  for (const s of [16, 32, 64, 256]) { const p = chrome.pngPath(s); assert.ok(fs.existsSync(p), p); assert.equal(fs.readFileSync(p).subarray(1, 4).toString(), 'PNG'); }
  assert.match(chrome.trayIconPath(), /icon-16\.png$/);
  assert.match(chrome.pngPath(999), /icon-256\.png$/);
  assert.match(read('assets', 'brand', 'icon.svg'), /<svg/);
  assert.equal(chrome.windowOptions().icon, chrome.iconPath());
  const yml = read('electron-builder.yml');
  assert.match(yml, /^afterPack: scripts\/after-pack\.js$/m);
  assert.match(yml, /^ {2}icon: assets\/brand\/icon\.ico/m);
  for (const k of ['installerIcon', 'uninstallerIcon', 'installerHeaderIcon']) assert.match(yml, new RegExp(`^  ${k}: assets/brand/icon\\.ico$`, 'm'));
  assert.match(yml, /- assets\/brand\/icon\.ico/); assert.match(yml, /- assets\/brand\/icon-\*\.png/);
  const ap = require('../../scripts/after-pack.js');
  assert.equal(typeof ap, 'function'); assert.equal(typeof ap.setExeIcon, 'function');
  assert.match(read('scripts', 'after-pack.js'), /assets', 'brand', 'icon\.ico'/);
  const main = read('electron', 'main.js');
  assert.match(main, /nativeImage\.createFromPath\(chrome\.trayIconPath\(\)\)/);
  assert.match(main, /icon: nativeImage\.createFromPath\(chrome\.pngPath\(256\)\)/);
});

// ---------- what Hari asked to be gone ----------
test('no health-check or "update everything" button: not on the compact view, not in the tour, not on Diagnostics; no GitHub CI', () => {
  const compact = read('electron', 'home', 'compact.html') + read('electron', 'home', 'compact.js');
  assert.ok(!/Run check|One-tap|health-s|PC check|Update everything|Update all/i.test(compact));
  const en = read('electron', 'welcome', 'en.json');
  assert.ok(!/health check|Run check|One-tap|Update everything/i.test(en));
  const dash = page.build({ file: path.join(root, 'installer', 'payload', 'StartHere', 'index.html'), token: 't', version: '1.0.0', showSplash: false });
  assert.ok(!/>\s*(Update everything|Update all|Run check|PC check)\s*</i.test(dash));
  assert.match(dash, /getElementById\("hc-run"\)[^\n]*b\.hidden=true/, 'Diagnostics runs its read-only check-up by itself; the button is hidden');
  // quick actions on Home are real features
  const homeJs = read('installer', 'payload', 'Tools', 'gift-modules', 'homev1.js');
  assert.ok(!/Run check|One-tap|Update everything/i.test(homeJs));
  assert.ok(!fs.existsSync(path.join(root, '.github', 'workflows')), 'nothing builds on GitHub');
});
