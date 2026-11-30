// Built by Hari - MIT License
'use strict';
// Fuzz: the loopback API base. Raw HTTP over 127.0.0.1 with mutated Host / Origin / Authorization / Content-Type / paths /
// bodies, garbage request bytes, hostile discovery and token files. The security invariant is checked with an oracle:
// a route handler runs if and only if the request carried the right token, a loopback Host, no Origin, and matched a route.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLocalApi, findApp, call, ensureToken } = require('../..');
const H = require('../../../nearby/test/fuzz/fuzz-helper');


const tmp = (n = 'lapi') => fs.mkdtempSync(path.join(os.tmpdir(), `fz-${n}-`));
const rm = (d) => fs.rmSync(d, { recursive: true, force: true });
const TYPED = new Set([200, 400, 401, 403, 404, 405, 408, 413, 414, 415, 431, 503]);

function raw(port, text, { wait = 300 } = {}) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }); const chunks = [];
    let finished = false;
    const done = () => { if (finished) return; finished = true; s.destroy(); const b = Buffer.concat(chunks).toString('utf8'); const m = /^HTTP\/1\.1 (\d{3})/.exec(b); resolve({ status: m ? Number(m[1]) : 0, body: b.split('\r\n\r\n').slice(1).join('\r\n\r\n'), head: b.split('\r\n\r\n')[0] }); };
    s.setNoDelay(true); s.on('error', done); s.on('close', done); s.on('data', (d) => chunks.push(d));
    s.on('connect', () => s.write(text));
    setTimeout(done, wait).unref();
  });
}
const clean = (v) => String(v).replace(/[\r\n]/g, ''); // header values must not smuggle extra headers in the structured fuzz

async function setup(extra = {}) {
  const dir = tmp(); const hits = [];
  const api = createLocalApi({ appName: 'fuzzy', appVersion: '1.0.0', dataDir: path.join(dir, 'data'), discoveryFolder: path.join(dir, 'disc'), maxBody: 256, writeEnabled: true, ...extra });
  api.get('ping', ({ query }) => { hits.push('ping'); return { pong: true, q: [...query.keys()].length }; });
  api.post('echo', ({ body }) => { hits.push('echo'); return { got: body }; });
  const port = await api.start();
  return { api, port, dir, hits, done: async () => { await api.stop(); rm(dir); } };
}

test('fuzz auth/host/origin gate: a handler runs only for a fully valid request (oracle)', async () => {
  const x = await setup();
  try {
    const goodHosts = ['127.0.0.1', 'localhost', '[::1]'];
    await H.fuzz('lapi-gate', async (rng) => {
      const f = {
        method: rng.bool(0.8) ? 'GET' : rng.pick(['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'get']),
        path: rng.pick(['/v1/ping', '/v1/ping/', '/v1//ping', '/v1/x/../ping', '/v1/ping?a=1', '/v1/PING', '/v1/echo', '/v1', '/v1/health', '/', '/v1/ping%2f', '/v1/%70ing', '//v1/ping', '/v1/ping#x']),
        host: rng.bool(0.5) ? '127.0.0.1:' + x.port : rng.pick([...goodHosts, 'localhost:' + x.port, 'LOCALHOST', '[::1]:' + x.port, 'evil.example', '127.0.0.1.evil.example', '127.0.0.1:', '127.0.0.1@evil', '0.0.0.0', '[::ffff:127.0.0.1]', 'localhost.', '', H.mutateText(rng, '127.0.0.1')]),
        origin: rng.bool(0.8) ? undefined : rng.pick(['', 'null', 'http://127.0.0.1', 'http://evil.example']),
        auth: rng.bool(0.5) ? 'Bearer ' + x.api.token : rng.pick([undefined, '', 'Bearer', 'Bearer ', 'bearer ' + x.api.token, 'Bearer ' + x.api.token.toUpperCase(), 'Bearer ' + x.api.token + ' ', 'Bearer  ' + x.api.token, 'Basic ' + x.api.token, x.api.token, 'Bearer ' + x.api.token.slice(1), 'Bearer ' + '0'.repeat(64), 'Bearer ' + H.mutateText(rng, x.api.token)]),
        ctype: rng.bool(0.7) ? 'application/json' : rng.pick([undefined, 'text/plain', 'application/jsonx', 'application/json; charset=utf-8', 'APPLICATION/JSON']),
        body: rng.bool(0.6) ? '{"a":1}' : rng.pick(['', '{bad', 'null', '[]', '"x"', '{"a":"' + 'y'.repeat(300) + '"}']),
      };
      const lines = [`${f.method} ${f.path} HTTP/1.1`];
      if (f.host !== undefined) lines.push(`Host: ${clean(f.host)}`);
      if (f.origin !== undefined) lines.push(`Origin: ${clean(f.origin)}`);
      if (f.auth !== undefined) lines.push(`Authorization: ${clean(f.auth)}`);
      if (f.ctype !== undefined) lines.push(`Content-Type: ${clean(f.ctype)}`);
      const hasBody = ['POST', 'PUT', 'PATCH'].includes(f.method);
      lines.push(`Content-Length: ${hasBody ? Buffer.byteLength(f.body) : 0}`, 'Connection: close');
      const before = x.hits.length;
      const r = await raw(x.port, lines.join('\r\n') + '\r\n\r\n' + (hasBody ? f.body : ''));
      // oracle
      let pathname; try { pathname = new URL(f.path, 'http://127.0.0.1').pathname.replace(/\/+$/, '') || '/'; } catch { pathname = null; }
      const hostOk = goodHosts.includes(clean(f.host).replace(/:\d+$/, '').toLowerCase());
      const authOk = f.auth !== undefined && clean(f.auth).trim() === 'Bearer ' + x.api.token; // the HTTP parser trims header values
      const originOk = !(f.origin && clean(f.origin).trim());
      const gate = hostOk && authOk && originOk;
      let expectHits = 0;
      if (gate && f.method === 'GET' && pathname === '/v1/ping') expectHits = 1;
      if (gate && f.method === 'POST' && pathname === '/v1/echo' && /^application\/json\b/i.test(f.ctype || '')) { try { JSON.parse(f.body || 'null'); if (Buffer.byteLength(f.body) <= 256) expectHits = 1; } catch { /* bad json */ } }
      const gotHits = x.hits.length - before;
      assert.ok(gotHits === expectHits || (r.status === 0 && gotHits <= expectHits), `handler hits ${gotHits}, expected ${expectHits} (status ${r.status}) for ${H.brief(f)}`);
      assert.ok(TYPED.has(r.status) || r.status === 0, `status ${r.status} for ${H.brief(f)}`);
      if (r.status >= 400 && r.body) { let j = null; try { j = JSON.parse(r.body); } catch { /* node-level error page */ } if (j) assert.equal(typeof j.error, 'string'); }
      assert.ok(!/at .*\.js:\d+|node_modules/.test(r.body), 'stack leaked: ' + r.body.slice(0, 100));
    }, { maxCaseMs: 250 });
  } finally { await x.done(); }
});

test('fuzz raw bytes: garbage request lines, headers and bodies never crash or reach a handler', async () => {
  const x = await setup();
  try {
    const valid = `GET /v1/ping HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${'0'.repeat(64)}\r\nConnection: close\r\n\r\n`; // wrong token: must never pass
    await H.fuzz('lapi-raw', async (rng) => {
      let text;
      switch (rng.int(6)) {
        case 0: text = H.mutateText(rng, valid); break;
        case 1: text = Buffer.from(rng.bytes(rng.range(1, 600))).toString('latin1'); break;
        case 2: text = 'GET /' + 'a'.repeat(rng.pick([8000, 9000, 70000])) + ' HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'; break; // long URL
        case 3: text = 'GET /v1/ping HTTP/1.1\r\nHost: 127.0.0.1\r\n' + 'X-A: ' + 'b'.repeat(rng.pick([4000, 9000, 20000])) + '\r\n\r\n'; break; // long header
        case 4: text = 'GET /v1/ping HTTP/1.1\r\nHost: 127.0.0.1\r\n' + Array.from({ length: rng.range(50, 400) }, (_, i) => `H${i}: v`).join('\r\n') + '\r\n\r\n'; break; // many headers
        default: text = 'POST /v1/echo HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\nContent-Type: application/json\r\n\r\n' + rng.pick(['ffffffff\r\n', '-1\r\n', 'zz\r\n', '0\r\n\r\n', '5\r\nhello\r\n0\r\n\r\n']);
      }
      const r = await raw(x.port, text, { wait: 120 });
      assert.ok(TYPED.has(r.status) || r.status === 0, `status ${r.status}`);
    }, { maxCaseMs: 400 });
    assert.deepEqual(x.hits, [], 'a handler ran for garbage input');
    const ok = await raw(x.port, `GET /v1/ping HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${x.api.token}\r\nConnection: close\r\n\r\n`);
    assert.equal(ok.status, 200, 'server must still answer');
  } finally { await x.done(); }
});

test('fuzz oversized bodies: rejected with 413 (or a cut connection), quickly, with bounded memory', async () => {
  const x = await setup();
  try {
    const head = (len) => `POST /v1/echo HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${x.api.token}\r\nContent-Type: application/json\r\nContent-Length: ${len}\r\nConnection: close\r\n\r\n`;
    const rss0 = process.memoryUsage().rss;
    for (const n of [257, 4096, 1024 * 1024, 16 * 1024 * 1024]) {
      const t0 = Date.now();
      const r = await raw(x.port, head(n) + '{"a":"' + 'y'.repeat(n) + '"}', { wait: 1500 });
      assert.ok([413, 400, 0].includes(r.status), `${n} bytes gave ${r.status}`);
      assert.ok(Date.now() - t0 < 1600);
    }
    assert.ok(process.memoryUsage().rss - rss0 < 150 * 1024 * 1024, 'memory grew while swallowing oversized bodies');
    assert.deepEqual(x.hits, []);
  } finally { await x.done(); }
});

test('fuzz discovery + token files: truncated, mutated or hostile files give null / a typed error, never a crash or hang', async () => {
  const dir = tmp('disc'); const disc = path.join(dir, 'disc'); fs.mkdirSync(disc);
  const dataDir = path.join(dir, 'data');
  try {
    const { token, tokenPath } = ensureToken(dataDir);
    const valid = { app: 'fz', appVersion: '1.0.0', apiVersion: 1, host: '127.0.0.1', port: 9, tokenPath, pid: process.pid };
    await H.fuzz('lapi-discovery', async (rng) => {
      const text = rng.bool(0.5) ? JSON.stringify(H.mutateJson(rng, valid)) : JSON.stringify(valid).slice(0, rng.int(200));
      try { const o = JSON.parse(text); if (o && typeof o === 'object' && 'tokenPath' in o && typeof o.tokenPath !== 'string') return; } catch { /* not json: fine */ } // a numeric tokenPath is read as a file descriptor and can block forever: BUG test below
      fs.writeFileSync(path.join(disc, 'fz.json'), text);
      const found = H.typedOutcome(() => findApp('fz', { discoveryFolder: disc }), () => text).value;
      assert.ok(found === null || typeof found === 'object');
      let po = null; try { po = JSON.parse(text); } catch { /* not json */ }
      if (po && typeof po === 'object' && 'port' in po && !(Number.isInteger(po.port) && po.port > 0 && po.port < 65536)) return; // known bug (invalid port in the file reaches http.request): BUG test below
      const r = await call('fz', 'health', { discoveryFolder: disc, timeout: 200 }).then(() => ({ ok: true }), (e) => ({ ok: false, err: e }));
      if (!r.ok && (r.err instanceof RangeError || r.err instanceof TypeError) && /port/i.test(r.err.message)) return; // known bug (invalid port in the file): BUG test below
      if (!r.ok) assert.ok(r.err instanceof Error && !(r.err instanceof TypeError || r.err instanceof RangeError) && (typeof r.err.code === 'string' || typeof r.err.status === 'number' || /timeout|app not running/.test(r.err.message)), 'untyped rejection: ' + (r.err && r.err.message));
    }, { maxCaseMs: 400 });
    // token file: any cut or mutation of a valid token is replaced by a fresh valid one (never returned as-is)
    await H.fuzz('lapi-token', (rng) => {
      fs.writeFileSync(tokenPath, rng.bool(0.5) ? token.slice(0, rng.int(65)) : H.mutateText(rng, token) + '\n');
      const got = ensureToken(dataDir).token;
      assert.match(got, /^[0-9a-f]{64}$/, 'returned a malformed token');
    }, { maxCaseMs: 3000 }); // each new token runs icacls on Windows (slow under load)
  } finally { rm(dir); }
});

test('fuzz createLocalApi options: bad names and data dirs are refused with an Error before anything starts', async () => {
  await H.fuzz('lapi-options', (rng) => {
    const dir = tmp('opts');
    try {
      const appName = rng.pick(['ok-app', '../evil', 'a/b', 'a\\b', '', ' ', 'x'.repeat(65), 'a.b', '.hidden', 'a\0b', 'A_b-1', null, undefined, {}]);
      const r = H.typedOutcome(() => createLocalApi({ appName, dataDir: path.join(dir, 'd'), discoveryFolder: path.join(dir, 'x') }), () => H.brief(appName));
      const valid = typeof appName === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(appName);
      assert.equal(r.ok, valid, `appName ${H.brief(appName)}: ok=${r.ok}`);
      assert.deepEqual(fs.readdirSync(dir), valid ? ['d'] : [], 'a refused name must not create files');
    } finally { rm(dir); }
  }, { maxCaseMs: 800 }); // a valid name creates a token, which runs icacls on Windows
});

// ---------- known bugs ----------
test('local-api-base/index.js:34 readBody does not look at Content-Length: a huge declared length with a tiny body keeps the request open until the 10 s timeout instead of an immediate 413', async () => {
  const x = await setup();
  try {
    const t0 = Date.now();
    const r = await raw(x.port, `POST /v1/echo HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${x.api.token}\r\nContent-Type: application/json\r\nContent-Length: 10000000\r\nConnection: close\r\n\r\n{"a":1}`, { wait: 1000 });
    assert.equal(r.status, 413);
    assert.ok(Date.now() - t0 < 500);
  } finally { await x.done(); }
});
test('local-api-base/index.js:19 appName 5 or ["ok"] passes NAME_RE through string coercion, then appName.toLowerCase() throws a TypeError', () => {
  for (const appName of [5, ['ok']]) {
    const r = H.typedOutcome(() => createLocalApi({ appName, dataDir: path.join(os.tmpdir(), 'fz-x-never-created') }));
    assert.equal(r.ok, false, 'must refuse a non-string appName with a typed Error');
  }
});
test('local-api-base/client.js:25 call() with a discovery file whose port is not a valid port rejects with a raw RangeError (ERR_SOCKET_BAD_PORT) instead of ENOAPP', async () => {
  const dir = tmp('b2'); const disc = path.join(dir, 'disc'); fs.mkdirSync(disc);
  try {
    const { tokenPath } = ensureToken(path.join(dir, 'data'));
    fs.writeFileSync(path.join(disc, 'fz.json'), JSON.stringify({ app: 'fz', port: 'constructor', tokenPath, pid: process.pid }));
    const e = await call('fz', 'health', { discoveryFolder: disc, timeout: 200 }).then(() => null, (x) => x);
    assert.equal(e && e.code, 'ENOAPP');
  } finally { rm(dir); }
});
test('local-api-base/client.js:10 findApp reads d.tokenPath without checking its type: "tokenPath": 0 is file descriptor 0, so readFileSync blocks the caller on stdin forever', async () => {
  const { spawn } = require('node:child_process');
  const dir = tmp('b3'); const disc = path.join(dir, 'disc'); fs.mkdirSync(disc);
  try {
    fs.writeFileSync(path.join(disc, 'fz.json'), JSON.stringify({ app: 'fz', port: 9, tokenPath: 0, pid: process.pid }));
    const code = "const {findApp}=require(" + JSON.stringify(path.resolve(__dirname, '..', '..')) + ");findApp('fz',{discoveryFolder:" + JSON.stringify(disc) + "});console.log('returned')";
    const child = spawn(process.execPath, ['-e', code], { stdio: ['pipe', 'pipe', 'ignore'] }); // stdin stays open, like a terminal
    let out = ''; child.stdout.on('data', (d) => (out += d));
    await new Promise((res) => setTimeout(res, 2500));
    const finished = out.includes('returned'); child.kill();
    assert.ok(finished, 'findApp blocked on a numeric tokenPath');
  } finally { rm(dir); }
});
