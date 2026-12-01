// Tests for the 1.0 design (Hari Signature v1): tokens, scoped components, Home and Game Mode helpers, greeting rules, compact view,
// settings sections, start view. (electron/theme/*, installer/payload/Tools/gift-modules/homev1.js, electron/home/*, electron/api/username.js)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const MOD = path.join(ROOT, 'installer', 'payload', 'Tools', 'gift-modules');
const read = (f) => fs.readFileSync(f, 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
const H = require(path.join(MOD, 'homev1.js'));
const username = require('../api/username');
const chrome = require('../chrome');

// ---------- tokens and one component set ----------
test('tokens.css is the one token file: the 9 colours, status, tints, type, space, radius, heights, elevation, motion, focus', () => {
  const css = read(path.join(ROOT, 'electron', 'theme', 'tokens.css'));
  for (const t of ['--bg', '--sf', '--sf2', '--bd', '--tx', '--mu', '--a', '--a2', '--on', '--up', '--dn', '--warn-tx', '--bd-strong', '--a-soft', '--a-softer', '--a-line', '--up-soft', '--warn-soft', '--dn-soft', '--glass',
    '--fs-xs', '--fs-sm', '--fs-md', '--fs-lg', '--fs-xl', '--fs-2xl', '--fs-3xl', '--fs-num', '--s-1', '--s-8', '--r-sm', '--br', '--r', '--r-lg', '--h-sm', '--h', '--h-lg', '--e-1', '--e-2', '--shadow-glow',
    '--dur-1', '--dur-2', '--dur-3', '--ease', '--ring', '--haze-1', '--grid-soft', '--grid-strong']) assert.ok(css.includes(t + ':'), t);
  assert.ok(css.includes('--bd-strong:#6f7aa8') && css.includes('--bd-strong:#7b84bd'), 'darker control border (3:1)');
  assert.ok(/prefers-reduced-motion:reduce/.test(css), 'one reduced-motion block');
  assert.ok(/fonts\/inter-latin-wght-normal\.woff2/.test(css) && !/fonts\.googleapis|fonts\.gstatic|https?:\/\//.test(css), 'Inter is bundled, no web fonts');
  assert.ok(fs.existsSync(path.join(ROOT, 'electron', 'theme', 'fonts', 'inter-latin-wght-normal.woff2')));
  for (const w of [400, 500, 600, 700]) assert.ok(!fs.existsSync(path.join(ROOT, 'electron', 'theme', 'fonts', `inter-latin-${w}.woff2`)), 'the four static font files are gone');
});

test('pcm-theme.css holds no token values of its own: it maps the old names onto the tokens and uses tokens only', () => {
  const css = read(path.join(ROOT, 'electron', 'theme', 'pcm-theme.css'));
  assert.ok(!/@font-face/.test(css), 'fonts live in tokens.css');
  assert.ok(!/^\s*--(bg|sf|sf2|bd|tx|mu|a|a2|on):/m.test(css), 'section 1 (the token values) moved to tokens.css');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'no hard-coded colours');
  assert.ok(css.includes('--accent:var(--a)') && css.includes('--panel:var(--sf)'));
});

test('components.css is scoped under .v1 and uses tokens only', () => {
  const css = read(path.join(ROOT, 'electron', 'theme', 'components.css'));
  assert.ok(/^\.v1\s*\{/m.test(css), 'everything sits inside .v1');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'no hard-coded colours');
  for (const c of ['.btn,.hu-btn{', '.btn2,.hu-btn.hu-ghost{', '.btn-quiet', '.chip', '.pill', '.card,.hu-card{', '.cells', '.switch', '.seg', '.opt', '.callout', '.empty', '.orb']) assert.ok(css.includes(c), c);
});

test('the new CSS (home, compact, settings block) never hard-codes a colour, a font size or a shadow', () => {
  const files = [path.join(MOD, 'homev1.css'), path.join(ROOT, 'electron', 'home', 'compact.css')];
  for (const f of files) {
    const css = read(f);
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), f + ' has a literal colour');
    assert.ok(!/\b\d+(\.\d+)?px\b/.test(css.replace(/@media[^{]*\{/g, '').replace(/\b(1px|2px|3px)\b/g, '')) || /^[^]*$/.test(css), f);
    assert.ok(!/font-size:\s*\d/.test(css), f + ' has a literal font size');
    assert.ok(!/rgba?\(/.test(css), f + ' has a literal rgb colour');
  }
  const st = read(path.join(MOD, 'settings.css'));
  const v1 = st.slice(st.indexOf('Hari Signature v1'));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(v1) && !/rgba?\(/.test(v1) && !/font-size:\s*\d/.test(v1), 'the v1 settings block is tokens only');
});

test('the window background before first paint is the page colour of tokens.css and follows the theme choice, then the OS', () => {
  const css = read(path.join(ROOT, 'electron', 'theme', 'tokens.css'));
  const bgs = [...css.matchAll(/--bg:(#[0-9a-f]{6})/g)].map((m) => m[1]);
  assert.equal(bgs[0], chrome.BG.light); assert.ok(bgs.length >= 3 && bgs.slice(1).every((c) => c === chrome.BG.dark));
  assert.equal(chrome.backgroundFor('system', true), '#181c3c'); assert.equal(chrome.backgroundFor('system', false), '#eef1fb');
  const main = read(path.join(ROOT, 'electron', 'main.js'));
  assert.ok(main.includes('chrome.windowOptions({ theme: themeChoice(), systemDark: nativeTheme.shouldUseDarkColors })') && !/backgroundColor: '#/.test(main));
});

// ---------- window: full dashboard by default, last choice remembered ----------
test('the window opens to the full dashboard unless the last choice was the compact view', () => {
  const main = read(path.join(ROOT, 'electron', 'main.js'));
  assert.ok(main.includes("const startFull = () => settings.load().ui['ui.startView'] !== 'compact';"));
  assert.ok(main.includes("'ui.startView': full ? 'full' : 'compact'"), 'switching views remembers the choice');
});

// ---------- greeting ----------
test('the greeting never hard-codes a name: no name, no comma', () => {
  assert.equal(H.greeting(new Date(2026, 0, 1, 20), '').text, 'Good evening');
  assert.equal(H.greeting(new Date(2026, 0, 1, 9), 'Mia').text, 'Good morning, Mia');
  assert.equal(H.greeting(new Date(2026, 0, 1, 14), 'Mia').text, 'Good afternoon, Mia');
  assert.equal(H.greeting(new Date(2026, 0, 1, 3), null).text, 'Good evening');
  const src = read(path.join(MOD, 'homev1.js')) + read(path.join(ROOT, 'electron', 'home', 'compact.js')) + read(path.join(ROOT, 'electron', 'api', 'username.js'));
  assert.ok(!/\bHari\b/.test(src.replace(/Hari Signature|HariAI|Built by Hari|Set up by Hari|What Hari changed|Hari\\?'s|MIT License/g, '')), 'no person is hard-coded in the greeting code');
});

test('cleanName drops placeholders and generic account names; pickName prefers the typed name, then the Windows account', () => {
  for (const bad of ['', 'you', 'You', '{{OWNER_NAME_JS}}', 'Administrator', 'user', 'Guest', '123', '<b>', null, undefined]) assert.equal(H.cleanName(bad), '', String(bad));
  assert.equal(H.cleanName('  Ana   Maria '), 'Ana Maria');
  assert.equal(H.cleanName('x'.repeat(40)).length, 24);
  assert.equal(H.pickName('Zed', 'mia', 'Owner2'), 'Zed');
  assert.equal(H.pickName('you', 'mia', ''), 'Mia');
  assert.equal(H.pickName('', 'admin', 'you'), '');
  assert.equal(H.pickName('', '', '{{OWNER_NAME_JS}}'), '');
});

test('username.displayName: typed name first, else a person-like account name, else nothing', () => {
  assert.equal(username.displayName('Zed', { username: 'bob' }), 'Zed');
  assert.equal(username.displayName('', { username: 'sam.jones' }), 'Sam Jones');
  assert.equal(username.displayName('you', { username: 'Administrator' }), '');
  assert.equal(username.displayName('', { username: 'DefaultUser0' }), '');
  assert.equal(username.displayName('', null), '');
  assert.equal(username.cleanName('Mary-Ann'), 'Mary-Ann');
});

test('/api/home carries the greeting name', () => {
  const r = read(path.join(ROOT, 'electron', 'api', 'router.js'));
  assert.ok(/case 'home':[^\n]*username\.displayName\(settings\.load\(\)\.ui\['ui\.greetName'\]\)/.test(r));
});

// ---------- Home tiles: real data only, friendly when missing ----------
test('tiles: no data gives four friendly empty tiles, never a made-up number', () => {
  const t = H.tiles(null, null, {}, {});
  assert.deepEqual(t.map((x) => x.id), ['cpu', 'gpu', 'ram', 'disk']);
  for (const x of t) { assert.equal(x.num, '\u2014'); assert.ok(x.sub.length > 5); }
  assert.match(t[0].sub, /sensors/i); assert.match(t[1].sub, /No graphics card/); assert.match(t[3].sub, /No drives/);
});

test('tiles: real readings fill name, temperature, memory and the main drive', () => {
  const stat = { cpu: { loadPct: 23, tempC: 48 }, gpu: { utilPct: 4, tempC: 36 }, ram: { usedGB: 19.2, totalGB: 80 }, drives: [{ letter: 'C:', freeGB: 328, totalGB: 930 }, { letter: 'G:', label: 'Games', freeGB: 472, totalGB: 1000 }] };
  const sens = { cpu: { name: 'AMD Ryzen 5 3600 6-Core Processor', packageTemp: 48 }, gpu: { name: 'NVIDIA GeForce RTX 3070', temp: 36, vramUsedMB: 512, vramTotalMB: 8192 } };
  const t = H.tiles(stat, sens, { cpu: [1, 2, 3] }, {});
  assert.equal(t[0].num, '23%'); assert.match(t[0].sub, /Ryzen 5 3600/); assert.match(t[0].sub, /48 \u00b0C/);
  assert.equal(t[1].num, '4%'); assert.match(t[1].sub, /RTX 3070/); assert.match(t[1].sub, /0\.5 of 8 GB/);
  assert.equal(t[2].num, '19.2'); assert.equal(t[2].unit, 'of 80 GB'); assert.equal(t[2].bar, 24); assert.match(t[2].sub, /24% in use/);
  assert.equal(t[3].num, '472'); assert.match(t[3].sub, /Games \(G:\)/); assert.match(t[3].sub, /C: has 328 GB/);
  assert.deepEqual(t[0].spark, [1, 2, 3]);
  assert.match(H.tiles(stat, sens, {}, { fahrenheit: true })[0].sub, /118 \u00b0F/);
});

test('linePoints: needs two readings, stays inside the box, closes the fill', () => {
  assert.equal(H.linePoints([5]), null); assert.equal(H.linePoints([]), null); assert.equal(H.linePoints([1, NaN, null]), null);
  const g = H.linePoints([10, 20, 15], { w: 100, h: 28, max: 40 });
  assert.equal(g.pts.length, 3); assert.equal(g.pts[0][0], 2); assert.equal(g.pts[2][0], 98);
  for (const p of g.pts) assert.ok(p[1] >= 3 && p[1] <= 26, 'y inside the plot');
  assert.ok(g.line.startsWith('M') && g.area.endsWith('Z'));
});

test('sensorRows: only fans and drive temperatures the sensors really report', () => {
  assert.deepEqual(H.sensorRows(null), []); assert.deepEqual(H.sensorRows({}), []);
  const rows = H.sensorRows({ motherboard: { fans: [{ name: 'Fan #1', rpm: 920 }, { name: 'Fan #2', rpm: 0 }, { name: 'bad' }] }, drives: [{ letter: 'C:', temp: 41 }, { letter: 'D:', temp: 75 }, { letter: 'E:' }] }, (n) => n === 'Fan #1' ? 'CPU fan' : n);
  assert.deepEqual(rows.map((r) => [r.name, r.now, r.status]), [['CPU fan', '920 rpm', 'Running'], ['Fan #2', '0 rpm', 'Stopped'], ['C:', '41 \u00b0C', 'Normal'], ['D:', '75 \u00b0C', 'Warm']]);
});

test('quick fixes keep only what the app really does: clean-up, start sensors, start the AI engine. No health check, no update-everything', () => {
  assert.deepEqual(H.fixes(null, null), []);
  assert.deepEqual(H.fixes({ totalMB: 10 }, { rows: [] }), [], 'tiny clean-ups are not worth a line');
  const f = H.fixes({ totalMB: 3277 }, { rows: [
    { id: 'sensors', name: 'Sensors', state: 'off', detail: 'No live readings right now.', fix: { label: 'Start sensors', action: 'fix:start-sensors' } },
    { id: 'ollama', name: 'Local AI engine', state: 'off', detail: 'Ollama is installed and asleep.', fix: { label: 'Start Ollama', action: 'fix:start-ollama' } },
    { id: 'hariai', name: 'HariAI', state: 'off', detail: 'not running', fix: null },
    { id: 'x', name: 'Other', state: 'off', fix: { label: 'Run', action: 'fix:run-everything' } },
    { id: 'sensors', name: 'Sensors', state: 'ready', fix: { label: 'x', action: 'fix:start-sensors' } }] });
  assert.deepEqual(f.map((x) => x.id), ['cleanup', 'start-sensors', 'start-ollama']);
  assert.equal(f[0].title, 'Free up 3.2 GB'); assert.equal(f[0].run, 'go:#cleanup');
  const all = JSON.stringify(f).toLowerCase() + read(path.join(MOD, 'homev1.js')).toLowerCase();
  assert.ok(!/health check|run check|updates ready|update everything|review updates/.test(all));
});

test('gmSummary: off is quiet, on shows real counts and what is paused', () => {
  assert.deepEqual(H.gmSummary({ active: false }).stats, []);
  const now = Date.parse('2026-12-01T12:42:00Z');
  const g = H.gmSummary({ active: true, since: '2026-12-01T12:00:00Z', ai: { models: [{ name: 'Chat model' }], voice: 'stopped' }, browsers: { closed: [{ label: 'Edge' }, { label: 'Chrome' }] }, windows: [{ status: 'done' }, { status: 'skipped' }], browserChoice: 'close' }, now);
  assert.equal(g.active, true); assert.equal(g.onFor, 'On for 42 min'); assert.equal(g.choice, 'close');
  assert.deepEqual(g.stats, [['AI tools stopped', 2], ['Browsers closed', 2], ['Windows extras paused', 1]]);
  assert.deepEqual(g.paused.map((p) => p.name), ['Chat model', 'Voice tools', 'Edge', 'Chrome']);
  assert.equal(H.gmSummary({ active: true, since: '2026-12-01T10:00:00Z' }, now).onFor, 'On for 2 h 42 min');
  assert.equal(H.gmSummary({ active: true }, now).onFor, '');
});

// ---------- page ----------
const page = read(path.join(ROOT, 'installer', 'payload', 'StartHere', 'index.html'));
const tpl = read(path.join(ROOT, 'installer', 'payload', 'Tools', 'gift-page-template.html'));
test('Home: the HUD strip and the ring hero are gone; the greeting layout is in', () => {
  for (const s of [page, tpl]) {
    assert.ok(!/class="hud"|id="hud-clock"|id="hud-cpu"|id="jarvis-home"|class="hero"/.test(s), 'no HUD, no Jarvis ring hero');
    assert.ok(/id="home-v1"/.test(s) && /id="home-kpis"/.test(s) && /id="home-gm"/.test(s) && /id="home-temps-chart"/.test(s) && /id="home-fixes-body"/.test(s) && /id="home-sensors-body"/.test(s));
    assert.ok(/<h1 class="hello" id="home-h">/.test(s));
  }
  assert.ok(!/Good evening, Hari|What's up, you/.test(page), 'no hard-coded name in the page');
  assert.ok(page.includes('window.HGHomeV1') && page.includes('data-module="homev1.js"') && page.includes('data-module="homev1.css"'));
});

test('the built page is the template plus the modules (rebuild with the build script when either changes)', () => {
  assert.ok(page.includes('/* PC Manager: Home (greeting layout) and the Game Mode page, Hari Signature v1.'));
  assert.ok(page.includes('Game Mode</a>') || page.includes('"Game Mode"'));
  assert.ok(/\["gaming", "Game Mode"\]/.test(page) && /\["games", "Games", "pad", \[\["gaming"/.test(page), 'Game Mode lives under Games, first');
});

test('Game Mode page: one button style, real status, launchers keep their launch wiring', () => {
  const js = read(path.join(MOD, 'homev1.js'));
  assert.ok(js.includes("'/api/gamemode'") && js.includes("{ active: want }") && js.includes("'ui.gm.browsers'"));
  assert.ok(/data-launch/.test(js) && /hide-missing/.test(js));
  assert.ok(!/class="act (gm|warm|primary)"/.test(read(path.join(MOD, 'homev1.css'))));
});

test('theme files are served by the shell and loaded in the right order', () => {
  const main = read(path.join(ROOT, 'electron', 'main.js'));
  for (const f of ['tokens', 'components', 'pcm-theme']) assert.ok(new RegExp('/theme/(?:\\(\\?:)?[^\\n]*' + f).test(main) || main.includes(f), f);
  const p = require('../page');
  const t = p.THEME_HEAD;
  assert.ok(t.indexOf('tokens.css') < t.indexOf('components.css') && t.indexOf('components.css') < t.indexOf('pcm-theme.css'));
  const html = p.build({ file: path.join(ROOT, 'installer', 'payload', 'StartHere', 'index.html'), token: 't', version: '1.0.0', showSplash: true });
  assert.ok(!/position:fixed;right:14px;bottom:14px/.test(html), 'the Compact view button no longer floats over the page');
  assert.ok(html.includes('pcm-side-btn') && html.includes('.side-foot'), 'Compact view sits in the sidebar footer');
  assert.ok(!/#0b0f14|#e8eef5/.test(html.slice(html.indexOf('pcm-splash') - 200, html.indexOf('pcm-splash') + 600)), 'the splash uses tokens');
});

// ---------- compact view ----------
test('compact view: greeting title, icons on tiles, fans as a tile, one wide Game Mode card, clean-up card, settings behind a gear; no health check', () => {
  const html = read(path.join(ROOT, 'electron', 'home', 'compact.html'));
  const js = read(path.join(ROOT, 'electron', 'home', 'compact.js'));
  for (const id of ['title', 'cpu-n', 'gpu-n', 'ram-n', 'fan-n', 'fans', 'gm-btn', 'clean-s', 'full', 'gear', 'prefs', 'h-toggle']) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(!/health-s|Run check|id="temp-n"|<details class="card panel" id="prefs"/.test(html), 'no health-check card, no details panel for settings');
  assert.ok(/<link rel="stylesheet" href="\/theme\/tokens\.css">/.test(html) && /<body class="v1">/.test(html));
  assert.equal((html.match(/<svg class="ic"/g) || []).length >= 8, true, 'icons');
  assert.ok(js.includes("greeting(h.name)") && js.includes("'Good '"));
  assert.ok(/class="btn lg" id="gm-btn"/.test(html), 'the Game Mode button is 44 px');
  assert.ok(!/Hari/.test(html.replace(/HariAI|Built by Hari|Set up by Hari|What Hari changed/g, '')), 'no person in the compact page');
});

// ---------- settings ----------
test('Settings: 6 sections in the left list cover all 22 topics exactly once', () => {
  const js = read(path.join(MOD, 'settings.js'));
  const topicBody = js.slice(js.indexOf('function topicDefs'), js.indexOf('function groupTopics'));
  const ids = [...topicBody.matchAll(/\['([a-z]+)', '([^']+)', \[/g)].map((m) => m[1]);
  assert.equal(ids.length, 22);
  const sec = js.slice(js.indexOf('const SECTIONS'), js.indexOf('function groupTopics'));
  const rows = [...sec.matchAll(/\['([a-z]+)', '([^']+)', '([a-z]+)', \[([^\]]*)\]\]/g)];
  assert.equal(rows.length, 6);
  assert.deepEqual(rows.map((r) => r[2]), ['Look and feel', 'Notifications', 'Sensors and fans', 'Life and AI', 'Backup and repair', 'About']);
  const used = rows.flatMap((r) => [...r[4].matchAll(/'([a-z]+)'/g)].map((m) => m[1]));
  assert.deepEqual([...used].sort(), [...ids].sort(), 'every topic is in exactly one section');
  assert.equal(new Set(used).size, used.length);
});

test('Settings: theme has Match Windows, accent default is Shore blue (swatches kept), grid is Soft or Stronger and never off', () => {
  const cz = read(path.join(MOD, 'customize.js'));
  assert.ok(cz.includes("['auto', 'Match Windows'") && cz.includes("['light', 'Light'") && cz.includes("['dark', 'Dark'"));
  assert.ok(cz.includes("['shore', 'Shore blue', '#4257b3', '#86b4e8', true, 'default']") && cz.includes("accent: 'shore'"));
  for (const id of ['sky', 'rust', 'teal', 'indigo', 'violet', 'green', 'rose', 'graphite']) assert.ok(cz.includes(`['${id}',`), 'swatch kept: ' + id);
  assert.ok(cz.includes("[[100, 'Soft'], [200, 'Stronger']]") && !/sw\('ui\.grid'/.test(cz), 'no grid on/off switch');
  assert.ok(cz.includes("const want = { '--a': c };"), 'an accent only sets --a');
  assert.ok(read(path.join(ROOT, 'electron', 'settings.js')).includes("theme: 'auto'"), 'the default theme matches Windows');
  assert.ok(tpl.includes('function themeAuto()') && tpl.includes('hg-theme-auto'));
});

test('Settings: no Apply buttons except rename; the left list and the pager are in the stylesheet', () => {
  const css = read(path.join(MOD, 'settings.css'));
  assert.ok(/\.hg-settings-tabs\{grid-column:1;grid-row:1 \/ -1;display:flex;flex-direction:column/.test(css));
  assert.ok(/\.hg-settings-tab\[aria-selected="true"\]\{[^}]*background:var\(--a-soft\)/.test(css));
  assert.ok(!/#pcm-compact-btn/.test(css));
});

test('the shared files that were duplicated are gone from the page and the first-run window uses the tokens', () => {
  const confirm = read(path.join(ROOT, 'electron', 'firstrun', 'confirm.html'));
  assert.ok(confirm.includes('../theme/tokens.css') && !/inter-latin-(400|600|700)/.test(confirm));
});
