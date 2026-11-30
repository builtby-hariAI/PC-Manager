// Built by Hari - MIT License
// Dev-time tool (needs Node, not needed on a user's PC). Runs each lazy-loadable gift module once in a stub sandbox and records
// the view(s) it registers (name, title, nav icon) into gift-lazy-manifest.json, so the page shell can show the menu entry and
// load the module's code only when that page is opened.   Run:  node make-lazy-manifest.js
'use strict';
const fs = require('fs'), vm = require('vm'), path = require('path');
const DIR = path.join(__dirname, 'gift-modules');
// Page modules that only register a normal (non-widget) page and that nothing else calls into at start-up. Everything else
// stays eager: charts/customize/askai/greeting/tour/ready/jarvis/aichat (used at start-up or by other modules), care + life (home widgets),
// mypc/memorycard/lifelog/gamerecap/milestones/reportcard/specs-card (home widgets).
const LAZY = ['brain', 'clips', 'codestats', 'coding', 'energy', 'fans', 'inbox', 'iphone', 'library', 'netstats', 'settings', 'stats', 'storage'];
const mk = () => { const f = function () { return p; }; const p = new Proxy(f, { get: (t, k) => k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : k === 'then' ? undefined : p, set: () => true, apply: () => p, construct: () => p }); return p; };
const out = {};
for (const name of LAZY) {
  const file = name + '.js';
  const sb = { document: mk(), navigator: mk(), location: { hash: '', protocol: 'pcm:' }, localStorage: mk(), sessionStorage: mk(), console, setTimeout: () => 0, setInterval: () => 0, clearTimeout() {}, clearInterval() {},
    addEventListener() {}, removeEventListener() {}, fetch: () => new Promise(() => {}), requestAnimationFrame: () => 0, matchMedia: () => mk(), getComputedStyle: () => mk(),
    MutationObserver: function () { return { observe() {}, disconnect() {} }; }, ResizeObserver: function () { return { observe() {}, disconnect() {} }; }, IntersectionObserver: function () { return { observe() {}, disconnect() {} }; },
    CustomEvent: function () {}, Event: function () {}, URL, Date, Math, JSON, Promise, Map, Set, Intl, Image: function () { return mk(); }, HTMLElement: function () {} };
  sb.window = sb.self = sb.globalThis = sb; sb.HGViews = {}; vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(DIR, file), 'utf8').replace(/^\uFEFF/, ''), sb, { timeout: 2000 });
  const views = Object.keys(sb.HGViews).map((k) => ({ name: k, title: sb.HGViews[k].title, icon: sb.HGViews[k].icon, widget: !!sb.HGViews[k].widget }));
  if (!views.length || views.some((v) => v.widget || typeof v.icon !== 'string' || typeof v.title !== 'string')) throw new Error(file + ': not a plain page module');
  out[file] = { css: fs.existsSync(path.join(DIR, name + '.css')) ? name + '.css' : null, views: views.map(({ name, title, icon }) => ({ name, title, icon })) };
}
fs.writeFileSync(path.join(__dirname, 'gift-lazy-manifest.json'), JSON.stringify(out, null, 1) + '\n');
console.log('lazy modules:', Object.keys(out).join(', '));
