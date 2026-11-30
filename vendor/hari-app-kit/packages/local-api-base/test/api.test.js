// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createLocalApi, findApp, call, isOwnerOnly } = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'localapi-'));
function raw(port, { path: p = '/v1', headers = {}, method = 'GET', body, host = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host, port, path: p, method, headers, timeout: 2000 }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => resolve({ status: res.statusCode, body: s }));
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', reject); if (body) r.write(body); r.end();
  });
}
async function mk(name, disc, extra = {}) {
  const api = createLocalApi({ appName: name, appVersion: '1.2.3', dataDir: tmp(), discoveryFolder: disc, writeEnabled: true, ...extra });
  api.get('ping', () => ({ pong: name }));
  api.post('echo', ({ body }) => ({ got: body }));
  await api.start();
  return api;
}

test('auth, host, origin, body limit, routes', async () => {
  const api = await mk('alpha', tmp(), { maxBody: 64 });
  const auth = { Authorization: 'Bearer ' + api.token };
  const j = { ...auth, 'Content-Type': 'application/json' };
  try {
    assert.strictEqual((await raw(api.port)).status, 401);
    assert.strictEqual((await raw(api.port, { headers: { Authorization: 'Bearer ' + '0'.repeat(64) } })).status, 401);
    const h = await raw(api.port, { headers: auth });
    assert.strictEqual(h.status, 200); assert.strictEqual(JSON.parse(h.body).api, 'alpha-local');
    assert.strictEqual((await raw(api.port, { headers: { ...auth, Host: 'evil.example.com' } })).status, 403);
    assert.strictEqual((await raw(api.port, { headers: { ...auth, Origin: 'http://evil.example.com' } })).status, 403);
    assert.strictEqual((await raw(api.port, { path: '/v1/nope', headers: auth })).status, 404);
    assert.strictEqual((await raw(api.port, { path: '/v1/ping', method: 'POST', headers: j, body: '{}' })).status, 405);
    assert.strictEqual((await raw(api.port, { path: '/v1/echo', method: 'POST', headers: auth, body: '{}' })).status, 415);
    assert.strictEqual((await raw(api.port, { path: '/v1/echo', method: 'POST', headers: j, body: '{bad' })).status, 400);
    const big = await raw(api.port, { path: '/v1/echo', method: 'POST', headers: j, body: JSON.stringify({ x: 'y'.repeat(200) }) }).catch(() => ({ status: 413 }));
    assert.strictEqual(big.status, 413);
    const ok = await raw(api.port, { path: '/v1/echo', method: 'POST', headers: j, body: '{"a":1}' });
    assert.deepStrictEqual(JSON.parse(ok.body), { got: { a: 1 } });
  } finally { await api.stop(); }
});

test('GET /v1 has the spec shape (api + readOnly, no extras); discovery app is lower case; read-only POST is 403 read_only', async () => {
  const disc = tmp();
  const ro = await mk('PC-Manager', disc, { writeEnabled: false });
  try {
    const auth = { Authorization: 'Bearer ' + ro.token };
    const root = JSON.parse((await raw(ro.port, { headers: auth })).body);
    assert.deepStrictEqual(Object.keys(root).sort(), ['api', 'apiVersion', 'appVersion', 'endpoints', 'readOnly']);
    assert.strictEqual(root.api, 'pc-manager-local'); assert.strictEqual(root.readOnly, true);
    assert.deepStrictEqual(root.endpoints.sort(), ['/v1/echo', '/v1/ping']); // no /v1/health
    assert.strictEqual((await raw(ro.port, { path: '/v1/health', headers: auth })).status, 404);
    assert.strictEqual(JSON.parse(fs.readFileSync(ro.discoveryPath, 'utf8')).app, 'pc-manager');
    const w = await raw(ro.port, { path: '/v1/echo', method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}' });
    assert.strictEqual(w.status, 403); assert.deepStrictEqual(JSON.parse(w.body), { error: 'read_only' });
  } finally { await ro.stop(); }
});

test('stop() leaves a newer instances discovery file alone', async () => {
  const disc = tmp();
  const a = await mk('twin', disc); const b = await mk('twin', disc); // b overwrites a's file
  await a.stop();
  assert.ok(fs.existsSync(b.discoveryPath));
  await b.stop();
  assert.ok(!fs.existsSync(b.discoveryPath));
});

test('rotateToken: the old token stops working at once, the new one works, file is updated', async () => {
  const api = await mk('rot', tmp());
  try {
    const oldT = api.token;
    assert.strictEqual((await raw(api.port, { headers: { Authorization: 'Bearer ' + oldT } })).status, 200);
    const newT = api.rotateToken();
    assert.notStrictEqual(newT, oldT); assert.match(newT, /^[0-9a-f]{64}$/);
    assert.strictEqual((await raw(api.port, { headers: { Authorization: 'Bearer ' + oldT } })).status, 401);
    assert.strictEqual((await raw(api.port, { headers: { Authorization: 'Bearer ' + newT } })).status, 200);
    assert.strictEqual(fs.readFileSync(api.tokenPath, 'utf8').trim(), newT);
  } finally { await api.stop(); }
});

test('loopback-only bind', async () => {
  const api = await mk('beta', tmp());
  try {
    const ext = Object.values(os.networkInterfaces()).flat().find((i) => i && !i.internal && i.family === 'IPv4');
    if (ext) await assert.rejects(raw(api.port, { host: ext.address, headers: { Authorization: 'Bearer ' + api.token } }));
    assert.strictEqual((await raw(api.port, { headers: { Authorization: 'Bearer ' + api.token } })).status, 200);
  } finally { await api.stop(); }
});

test('discovery round-trip between two in-process apps', async () => {
  const disc = tmp(); const a = await mk('hariai', disc); const b = await mk('pcmanager', disc);
  try {
    assert.strictEqual(findApp('HariAI', { discoveryFolder: disc }).port, a.port);
    assert.deepStrictEqual(await call('hariai', 'ping', { discoveryFolder: disc }), { pong: 'hariai' });
    assert.deepStrictEqual(await call('pcmanager', '/echo', { method: 'POST', body: { n: 1 }, discoveryFolder: disc }), { got: { n: 1 } });
    await assert.rejects(call('pcmanager', 'missing', { discoveryFolder: disc }), (e) => e.status === 404);
  } finally { await a.stop(); await b.stop(); }
  assert.strictEqual(findApp('hariai', { discoveryFolder: disc }), null);
  await assert.rejects(call('hariai', 'ping', { discoveryFolder: disc }), (e) => e.code === 'ENOAPP');
});

test('token file is owner-only', async () => {
  const api = await mk('gamma', tmp());
  try { assert.strictEqual(isOwnerOnly(api.tokenPath), true); } finally { await api.stop(); }
});
