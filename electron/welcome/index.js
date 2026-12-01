// Built by Hari - MIT License
'use strict';
// Serves the first-run welcome from the pcm: protocol (nothing else is reachable):
//   /welcome                 welcome.html with the per-launch token filled in
//   /welcome/boot.js, welcome.css, en.json   this folder's fixed files
//   /welcome/kit-en.json     the kit's shared strings (vendor/hari-app-kit/locales/en.json)
//   /welcome/kit/<file>      the vendored kit UI package (a fixed list: the first-run module). The look comes from /theme and /chrome.
//   /welcome/note            Hari's note from set-up-by-hari.json ({ note } or { note: '' })
// Also the pure rule for "has the welcome been shown", so main.js stays small and tests need no Electron.
const fs = require('fs');
const path = require('path');

const KIT = path.join(__dirname, '..', '..', 'vendor', 'hari-app-kit');
const UI = path.join(KIT, 'packages', 'ui');
const CSP = "default-src 'none'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const JS = 'text/javascript; charset=utf-8', CSS = 'text/css; charset=utf-8', JSON_T = 'application/json; charset=utf-8';
const FILES = {
  '/welcome/boot.js': [path.join(__dirname, 'boot.js'), JS],
  '/welcome/welcome.css': [path.join(__dirname, 'welcome.css'), CSS],
  '/welcome/sensor-step.js': [path.join(__dirname, 'sensor-step.js'), JS],
  '/welcome/en.json': [path.join(__dirname, 'en.json'), JSON_T],
  '/welcome/kit-en.json': [path.join(KIT, 'locales', 'en.json'), JSON_T],
  '/welcome/kit/t.js': [path.join(UI, 't.js'), JS],
  '/welcome/kit/core.js': [path.join(UI, 'core.js'), JS],
  '/welcome/kit/appconfig.js': [path.join(UI, 'appconfig.js'), JS],
  '/welcome/kit/firstrun.js': [path.join(UI, 'firstrun.js'), JS],
  '/welcome/kit/ui.css': [path.join(UI, 'ui.css'), CSS],
};
const htmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const KEY = 'ui.firstRunDone';
/** Show the welcome until the user finishes it once. PCM_SKIP_FIRSTRUN=1 (robot tests, scripted runs) skips it. */
const needsWelcome = (settings, env = process.env) => env.PCM_SKIP_FIRSTRUN !== '1' && (settings.ui || {})[KEY] !== true;

// The one-screen welcome ("Welcome. This was made for you.") is shown once, before the tour, on a brand-new install only.
//   ui["ui.welcomed"] === false  -> not seen yet (written on the first launch of a new install)
//   true, or missing             -> never shown (someone who already had PC Manager, or who has seen it)
const GIFT_KEY = 'ui.welcomed';
const needsGift = (settings) => { const ui = (settings && settings.ui) || {}; return ui[GIFT_KEY] === false && ui[KEY] !== true; };
/** Called once at start-up: a launch that found no settings file is a new install, so the welcome is owed. Returns true when it marked it. */
function markFresh(store) {
  try {
    if (!store.isFresh() || (store.load().ui || {})[GIFT_KEY] !== undefined) return false;
    return store.patch({ ui: { [GIFT_KEY]: false } }).ok === true;
  } catch { return false; }
}

// -> { status, type, body, csp?, noStore? } or null when the path is not ours. note() returns the note text or ''.
function serve(pathname, { token, note, prefill }) {
  if (pathname === '/welcome' || pathname === '/welcome/') {
    const html = fs.readFileSync(path.join(__dirname, 'welcome.html'), 'utf8').replace('__HG_TOKEN__', htmlEsc(token));
    return { status: 200, type: 'text/html; charset=utf-8', body: html, csp: CSP, noStore: true };
  }
  if (pathname === '/welcome/note') return { status: 200, type: JSON_T, body: JSON.stringify({ note: (note && note()) || '' }), noStore: true };
  if (pathname === '/welcome/prefill') { let name = ''; try { name = (prefill && prefill()) || ''; } catch { /* none */ } return { status: 200, type: JSON_T, body: JSON.stringify({ name: String(name) }), noStore: true }; }
  const f = Object.prototype.hasOwnProperty.call(FILES, pathname) ? FILES[pathname] : null;
  if (!f) return null;
  try { return { status: 200, type: f[1], body: fs.readFileSync(f[0]), noStore: false }; } catch { return { status: 404, type: 'text/plain', body: 'Not found' }; }
}

module.exports = { serve, needsWelcome, needsGift, markFresh, CSP, KEY, GIFT_KEY, FILES };
