// Built by Hari - MIT License
'use strict';
// First-run welcome: what is served, the "show once" rule, and that the vendored kit module has everything it imports.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const welcome = require('..');
const settings = require('../../settings');
const setupbyhari = require('../../api/setupbyhari');

test('welcome page carries the token and a strict CSP', () => {
  const r = welcome.serve('/welcome', { token: 'T"1' });
  assert.equal(r.status, 200);
  assert.match(r.body, /content="T&quot;1"/);
  assert.match(r.csp, /script-src 'self'/);
  assert.doesNotMatch(r.csp, /unsafe-eval|http/);
});

test('every listed file exists and nothing else is reachable', () => {
  for (const [url, [file]] of Object.entries(welcome.FILES)) {
    assert.ok(fs.existsSync(file), url);
    assert.equal(welcome.serve(url, {}).status, 200, url);
  }
  for (const bad of ['/welcome/../main.js', '/welcome/kit/settings.js', '/welcome/kit/../core.js', '/welcome/__proto__', '/welcome/constructor']) assert.equal(welcome.serve(bad, {}), null, bad);
});

test('the kit first-run module only imports files that are served', () => {
  const dir = path.join(__dirname, '..', '..', '..', 'vendor', 'hari-app-kit', 'packages', 'ui');
  for (const f of ['firstrun.js', 'core.js', 'appconfig.js', 't.js']) {
    for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/from '\.\/(\w+\.js)'/g)) assert.ok(welcome.FILES['/welcome/kit/' + m[1]], `${f} imports ${m[1]}`);
  }
  const boot = fs.readFileSync(path.join(__dirname, '..', 'boot.js'), 'utf8');
  for (const m of boot.matchAll(/from '(\/welcome\/[^']+)'/g)) assert.ok(welcome.FILES[m[1]], m[1]);
  assert.match(boot, /ai: null/, 'no AI card: HariAI is a separate app');
});

test('tour: four plain steps (live tiles, Game Mode, Cleanup, Care) and an optional HariAI link; no health-check button is promised', () => {
  const en = JSON.parse(welcome.serve('/welcome/en.json', {}).body);
  assert.deepEqual([1, 2, 3, 4].map((i) => en[`welcome.tour.${i}.title`]), ['Live tiles', 'Game Mode', 'Cleanup', 'Care']);
  assert.ok(!/health check|run check|one-tap/i.test(JSON.stringify(en)));
  assert.match(en['welcome.getAi.lead'], /optional/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'boot.js'), 'utf8'), /github\.com\/builtby-hariAI\/HariAI/);
});

test('shown until firstRunDone; PCM_SKIP_FIRSTRUN=1 skips it', () => {
  assert.equal(welcome.needsWelcome({ ui: {} }, {}), true);
  assert.equal(welcome.needsWelcome({ ui: { 'ui.firstRunDone': false } }, {}), true);
  assert.equal(welcome.needsWelcome({ ui: { 'ui.firstRunDone': true } }, {}), false);
  assert.equal(welcome.needsWelcome({ ui: {} }, { PCM_SKIP_FIRSTRUN: '1' }), false);
  assert.equal(welcome.needsWelcome({ ui: {} }, { PCM_SKIP_FIRSTRUN: '0' }), true);
});

test('settings keep name, theme and firstRunDone; "show the tour again" flips it back', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-welcome-'));
  settings.init(dir);
  const r = settings.patch({ theme: 'light', ui: { 'ui.name': 'Sam', 'ui.firstRunDone': true } });
  assert.ok(r.ok);
  settings.init(dir);   // reload from disk
  assert.equal(settings.load().theme, 'light');
  assert.equal(settings.load().ui['ui.name'], 'Sam');
  assert.equal(welcome.needsWelcome(settings.load(), {}), false);
  settings.patch({ ui: { 'ui.firstRunDone': false } });
  assert.equal(welcome.needsWelcome(settings.load(), {}), true);
  assert.equal(settings.patch({ theme: 'auto' }).ok, true);
});

test('Hari note: served only from set-up-by-hari.json, empty otherwise', () => {
  assert.deepEqual(JSON.parse(welcome.serve('/welcome/note', { note: () => '' }).body), { note: '' });
  assert.deepEqual(JSON.parse(welcome.serve('/welcome/note', { note: () => 'Hi!' }).body), { note: 'Hi!' });
  assert.equal(typeof setupbyhari.note, 'function');
});
