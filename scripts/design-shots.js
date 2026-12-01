// Built by Hari - MIT License
'use strict';
// Renders the real app's pages (Home, Game Mode, Settings, compact view) off-screen, light and dark, to PNG files.
// Never shows a window: Electron "offscreen" rendering, a throwaway user-data folder, no tray, no updater, no sensors task.
// It serves the same files the app serves (electron/page.js build, /theme, /home, the real API router) over the same pcm: scheme.
// Run:  node_modules/.bin/electron scripts/design-shots.js <outDir> [--fake-gm]
//   --fake-gm  also renders the Game Mode page in its "on" state. That one uses a canned /api/gamemode answer (a fixture), because
//              turning the real Game Mode on would close the programs running on this PC. The file is named pcm-game-mode-on-*.png.
const { app, BrowserWindow, protocol } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');

const REPO = path.resolve(__dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(REPO, 'design-shots'));
const FAKE_GM = process.argv.includes('--fake-gm');
const ARGS = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const ONLY = ARGS[1] ? new RegExp(ARGS[1]) : null;   // optional name filter, e.g. "settings"
app.setPath('userData', path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-design-')), 'ud'));
app.disableHardwareAcceleration();
protocol.registerSchemesAsPrivileged([{ scheme: 'pcm', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOT_KEY = 'shots';
const ORIGIN = 'pcm://app';

function setup() {
  const settings = require(path.join(REPO, 'electron', 'settings'));
  const platform = require(path.join(REPO, 'electron', 'platform'));
  const router = require(path.join(REPO, 'electron', 'api', 'router'));
  const gamemode = require(path.join(REPO, 'electron', 'api', 'gamemode'));
  const page = require(path.join(REPO, 'electron', 'page'));
  const home = require(path.join(REPO, 'electron', 'home', 'home'));
  settings.init(app.getPath('userData'));
  settings.patch({ ui: { showNote: false, 'tour.done': true } });   // no welcome note or first-run tour over the shots
  platform.init({ userData: app.getPath('userData'), appRoot: REPO, resources: undefined });
  const uiSet = (patch) => settings.patch({ ui: patch });
  gamemode.init({ userData: app.getPath('userData'), payload: platform.payload(), settings: { get: () => settings.load().ui, set: uiSet }, onChange: () => {}, confirmBrowsers: async () => ({ close: false, remember: false }) });
  const state = { fakeGm: null };
  const payload = () => [path.join(REPO, 'installer', 'payload')].find((p) => fs.existsSync(path.join(p, 'StartHere', 'index.html')));
  const THEME = /^\/theme\/(?:(?:pcm-theme|tokens|components)\.css|fonts\/inter-latin-wght-normal\.woff2)$/;
  protocol.handle('pcm', async (req) => {
    const u = new URL(req.url);
    const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname.startsWith('/api/')) {
      if (state.fakeGm && u.pathname === '/api/gamemode' && req.method === 'GET') return json(200, state.fakeGm);
      const bodyText = req.method === 'POST' ? await req.text() : '';
      const r = await router.route({ method: req.method, url: req.url, token: SHOT_KEY, headerToken: req.headers.get('x-hg-token'), bodyText });
      if (r.raw) return new Response(r.raw, { status: r.status, headers: { 'content-type': r.type } });
      return json(r.status, r.json);
    }
    if (THEME.test(u.pathname)) return new Response(fs.readFileSync(path.join(REPO, 'electron', u.pathname)), { headers: { 'content-type': u.pathname.endsWith('.woff2') ? 'font/woff2' : 'text/css; charset=utf-8' } });
    if (u.pathname === '/home' || u.pathname.startsWith('/home/')) {
      const h = home.serve(u.pathname, { token: SHOT_KEY, version: '1.0.0' });
      if (!h) return json(404, {});
      return new Response(h.body, { status: h.status, headers: { 'content-type': h.type, 'content-security-policy': h.csp || '' } });
    }
    if (u.pathname === '/' || u.pathname === '/index.html') {
      const html = page.build({ file: path.join(payload(), 'StartHere', 'index.html'), token: SHOT_KEY, version: '1.0.0', showSplash: false });
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': page.CSP } });
    }
    return json(404, {});
  });
  return state;
}

let WIN = null;
async function shotAll(state, spec) {
  if (!WIN) { WIN = new BrowserWindow({ width: spec.w, height: spec.h, show: false, useContentSize: true, paintWhenInitiallyHidden: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } }); WIN.webContents.setFrameRate(10); }
  const win = WIN;
  try {
    win.setContentSize(spec.w, spec.h);
    state.fakeGm = spec.fakeGm || null;
    await win.loadURL('about:blank');
    await win.loadURL(ORIGIN + spec.path);
    await sleep(spec.wait || 4500);
    // a fresh profile starts the first-run tour: skip it the way a person would
    await win.webContents.executeJavaScript("(()=>{var b=[].slice.call(document.querySelectorAll('button')).filter(x=>/Skip tour/.test(x.textContent))[0];if(b)b.click();return !!b})()");
    await sleep(600);
    if (spec.after) await win.webContents.executeJavaScript(spec.after);
    for (const theme of ['light', 'dark']) {
      // pick the theme the way the app does: the stored choice
      await win.webContents.executeJavaScript(`try{localStorage.setItem('hg-theme-v2','${theme}')}catch(e){};document.documentElement.setAttribute('data-theme','${theme}');true`);
      await sleep(1500);
      if (process.env.PCM_SHOT_EVAL) console.log('eval:', JSON.stringify(await win.webContents.executeJavaScript(process.env.PCM_SHOT_EVAL)));
      const img = await win.webContents.capturePage();
      const file = path.join(OUT, `${spec.name}-${theme}.png`);
      fs.writeFileSync(file, img.toPNG());
      console.log('wrote', file, img.getSize().width + 'x' + img.getSize().height);
    }
  } catch (e) { console.error('shot failed:', spec.name, e.message); }
}

// Settings > Look and feel > the page with the Theme cards: press Next until it shows
const FIND_COLOUR = `(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms));for(let i=0;i<14;i++){if(/Match Windows/.test(document.body.innerText))return i;const n=[].slice.call(document.querySelectorAll('.hg-settings-pgbtn')).filter(b=>/Next/.test(b.textContent))[0];if(!n||n.disabled)return -1;n.click();await sleep(450)}return -2})()`;

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const state = setup();
  const GM_ON = { ok: true, active: true, since: new Date(Date.now() - 42 * 60000).toISOString(), ai: { models: [{ name: 'AI chat model' }], voice: 'stopped' }, browsers: { closed: [{ label: 'Edge' }] }, windows: [{ status: 'done', detail: 'Windows Update paused' }], browserChoice: 'ask' };
  const specs = [
    { name: 'pcm-home', path: '/', w: 1280, h: 860 },
    { name: 'pcm-game-mode', path: '/#gaming', w: 1280, h: 860 },
    { name: 'pcm-settings', path: '/#settings', w: 1280, h: 860, wait: 6000 },
    { name: 'pcm-settings-colour', path: '/#settings', w: 1280, h: 860, wait: 6000, after: FIND_COLOUR },
    { name: 'pcm-compact', path: '/home', w: 480, h: 780 },
  ];
  if (FAKE_GM) specs.push({ name: 'pcm-game-mode-on', path: '/#gaming', w: 1280, h: 860, fakeGm: GM_ON });
  for (const spec of specs) { if (ONLY && !ONLY.test(spec.name)) continue; await shotAll(state, spec); }
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
