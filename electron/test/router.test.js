// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const settings = require('../settings');
const router = require('../api/router');
const page = require('../page');

settings.init(fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-test-')));
const call = (method, p, extra = {}) => router.route({ method, url: 'pcm://app' + p, token: 't', headerToken: 't', bodyText: '', ...extra });

test('token is required', async () => {
  const r = await router.route({ method: 'GET', url: 'pcm://app/api/ping', token: 't', headerToken: 'x' });
  assert.strictEqual(r.status, 403);
});
test('ping, unknown and not-ported routes', async () => {
  assert.deepStrictEqual((await call('GET', '/api/ping')).json, { ok: true });
  assert.strictEqual((await call('GET', '/api/nope')).status, 404);
  assert.strictEqual((await call('GET', '/api/ai/chat')).status, 501);   // AI moved to HariAI: friendly card
});
test('status has cpu and ram', async () => {
  const r = await call('GET', '/api/status');
  assert.ok(r.json.cpu && r.json.ram.totalGB > 0);
});
test('settings: Show Built by Hari defaults on and can be switched off', async () => {
  assert.strictEqual(settings.showBuiltByHari(), true);
  const r = await call('POST', '/api/settings', { bodyText: JSON.stringify({ ui: { 'ui.showBuiltByHari': false } }) });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(settings.showBuiltByHari(), false);
  assert.strictEqual((await call('POST', '/api/settings', { bodyText: JSON.stringify({ theme: 'pink' }) })).status, 400);
});
test('launch rejects bad ids', async () => {
  assert.strictEqual((await call('POST', '/api/launch', { bodyText: JSON.stringify({ id: '../x' }) })).status, 400);
});
test('page keeps About while the footer text is toggleable', () => {
  const html = page.build({ file: path.join(__dirname, '../../installer/payload/StartHere/index.html'), token: 'abc', version: '1.2.3', showSplash: true });
  assert.ok(html.includes('id="pcm-about"') && html.includes('data-pcm-bbh') && html.includes('content="abc"'));
});
