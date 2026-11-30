// Built by Hari - MIT License
'use strict';
// Tests use LOOPBACK only, with an injected "tailscale IP" (127.0.0.1) and a fake whois. No tailscale CLI, no non-loopback listener.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { buildSnapshot } = require('../snapshot');
const server = require('../server');
const share = require('../index');
const ts = require('../tailscale');

const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'stats-feed.json'), 'utf8'));
const schema = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'stats-feed.schema.json'), 'utf8')).messages.stats;

// minimal JSON-schema checker for the subset the stats schema uses
function check(s, v, p = '$') {
  const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : null;
  const tOf = (x) => (x === null ? 'null' : Array.isArray(x) ? 'array' : Number.isInteger(x) ? 'integer' : typeof x);
  if (s.enum && !s.enum.includes(v)) return `${p}: not in enum`;
  if (types) {
    const t = tOf(v);
    if (!types.includes(t) && !(t === 'integer' && types.includes('number'))) return `${p}: type ${t}`;
  }
  if (typeof v === 'number') { if (s.minimum != null && v < s.minimum) return `${p}: < min`; if (s.maximum != null && v > s.maximum) return `${p}: > max`; }
  if (typeof v === 'string') { if (s.minLength != null && v.length < s.minLength) return `${p}: short`; if (s.maxLength != null && v.length > s.maxLength) return `${p}: long`; }
  if (Array.isArray(v)) {
    if (s.maxItems != null && v.length > s.maxItems) return `${p}: too many`;
    for (let i = 0; i < v.length; i++) { const e = s.items && check(s.items, v[i], `${p}[${i}]`); if (e) return e; }
  }
  if (v && typeof v === 'object' && !Array.isArray(v) && s.properties) {
    for (const k of s.required || []) if (!(k in v)) return `${p}: missing ${k}`;
    for (const [k, x] of Object.entries(v)) {
      if (!s.properties[k]) { if (s.additionalProperties === false) return `${p}: extra ${k}`; continue; }
      const e = check(s.properties[k], x, `${p}.${k}`); if (e) return e;
    }
  }
  return null;
}

test('snapshot matches the schema vectors (no game name is ever added)', () => {
  const stats = vectors.valid.filter((x) => x.message.t === 'stats' && x.input);
  assert.ok(stats.length >= 4);
  for (const v of stats) {
    const want = { ...v.message }; delete want.game;
    const got = buildSnapshot(v.input, { seq: v.message.seq, ts: v.message.ts });
    assert.deepStrictEqual(got, want, v.name);
    assert.strictEqual(check(schema, got), null, v.name);
  }
});
test('the schema checker refuses every invalid stats vector', () => {
  for (const v of vectors.invalid.filter((x) => x.message.t === 'stats')) assert.notStrictEqual(check(schema, v.message), null, v.name);
});
test('null means unknown, never 0', () => {
  const g = buildSnapshot({ stats: { ok: true, source: 'basic', cpu: {}, gpu: null, ram: {}, fans: [] }, gameMode: null, detect: null }, { seq: 1, ts: 5 });
  assert.deepStrictEqual(g.cpu, { load: null, temp: null });
  assert.deepStrictEqual(g.gpu, { load: null, temp: null, vram_used: null, vram_total: null });
  assert.deepStrictEqual(g.ram, { used: null, total: null });
  assert.strictEqual(g.fans, null); assert.strictEqual(g.game_mode, null); assert.strictEqual(g.gaming, null); assert.strictEqual(g.age, null);
  const none = buildSnapshot({ stats: null }, { seq: 2, ts: 5 });
  assert.strictEqual(none.src, 'none'); assert.strictEqual(check(schema, none), null);
});
test('no names leak: extra fields in the input never reach the output', () => {
  const g = buildSnapshot({ stats: { ok: true, source: 'sensors', cpu: { name: 'Secret CPU', loadPct: 5, tempC: 40, process: 'game.exe' }, window: 'Title' }, detect: { detected: true, reason: 'Some Game' } }, { seq: 1, ts: 1 });
  const text = JSON.stringify(g);
  assert.ok(!/Secret|game\.exe|Title|Some Game/.test(text));
});

// ---- server -------------------------------------------------------------------------------------------------
const ME = '100.64.0.1';
function fakeTs({ ip = '127.0.0.1', who } = {}) {
  const t = { ip, calls: 0, who: who || (() => ({ user: 'u1', name: 'pc', tagged: false })) };
  return { ip4: async () => t.ip, whois: async (a) => { t.calls++; return t.who(a); }, t };
}
const req = (port, method, p, headers = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { connection: 'close', ...headers } }, (res) => {
    let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
  });
  r.on('error', reject); r.end();
});
async function up(opts = {}) {
  const clock = { t: 1000000 };
  const t = fakeTs(opts.ts);
  const calls = { snap: 0 };
  const s = server.create({
    tailscale: t, allowLoopbackForTests: true, now: () => clock.t,
    getSettings: () => ({ port: 0, allow: opts.allow }),
    getSnapshot: async (m) => { calls.snap++; return buildSnapshot({ stats: { ok: true, source: 'sensors', cpu: { loadPct: 10, tempC: 50 } } }, m); },
  });
  const r = await s.start();
  assert.ok(r.ok, JSON.stringify(r));
  return { s, t, clock, port: r.port, calls };
}

test('GET /stats: 200, schema-valid, no-store', async () => {
  const { s, port } = await up();
  try {
    const r = await req(port, 'GET', '/stats');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers['cache-control'], 'no-store');
    assert.strictEqual(check(schema, JSON.parse(r.body)), null);
  } finally { await s.stop(); }
});
test('every other path is 404, every other method is 405', async () => {
  const { s, port, clock } = await up();
  try {
    for (const p of ['/', '/stats/', '/stat', '/api/stats', '/../stats', '/stats%2f']) { clock.t += 1000; assert.strictEqual((await req(port, 'GET', p)).status, 404, p); }
    for (const m of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) { clock.t += 1000; const r = await req(port, m, '/stats'); assert.strictEqual(r.status, 405, m); assert.strictEqual(r.headers.allow, 'GET'); }
    clock.t += 1000; assert.strictEqual((await req(port, 'POST', '/nope')).status, 404);
  } finally { await s.stop(); }
});
test('403: another tailnet user, tagged device, unknown device, whois failure', async () => {
  for (const who of [
    (a) => (a === ME ? null : { user: 'u2', name: 'friend', tagged: false }),
    () => ({ user: 'u2', name: 'friend', tagged: false }),
    () => ({ user: null, name: 'server', tagged: true }),
    () => null,
  ]) {
    const ctx = await up({ ts: { who: (a) => (a === '127.0.0.1' ? who(a) : null) } });
    try {
      // own IP is 127.0.0.1 in tests, so make "me" differ from the caller by flipping the answer per call
      let n = 0; ctx.t.t.who = () => { n++; return n === 1 ? who() : { user: 'u1', name: 'pc', tagged: false }; };
      const r = await req(ctx.port, 'GET', '/stats');
      assert.strictEqual(r.status, 403);
      assert.ok(!r.body.includes('cpu'));
      assert.strictEqual(ctx.calls.snap, 0);
      assert.strictEqual(ctx.s.counts().forbidden, 1);
    } finally { await ctx.s.stop(); }
  }
});
test('same tailnet user is allowed; an allowlisted device name is allowed across users', async () => {
  const ok = await up({ ts: { who: () => ({ user: 'u1', name: 'macbook', tagged: false }) } });
  try { assert.strictEqual((await req(ok.port, 'GET', '/stats')).status, 200); } finally { await ok.s.stop(); }
  let n = 0;
  const lst = await up({ allow: ['IPad.tail1234.ts.net'], ts: { who: () => { n++; return n === 1 ? { user: 'u9', name: 'ipad', tagged: false } : { user: 'u1', name: 'pc', tagged: false }; } } });
  try { assert.strictEqual((await req(lst.port, 'GET', '/stats')).status, 200); } finally { await lst.s.stop(); }
  let m = 0;
  const no = await up({ allow: ['ipad'], ts: { who: () => { m++; return m === 1 ? { user: 'u9', name: 'laptop', tagged: false } : { user: 'u1', name: 'pc', tagged: false }; } } });
  try { assert.strictEqual((await req(no.port, 'GET', '/stats')).status, 403); } finally { await no.s.stop(); }
});
test('whois is cached for 60 s (tailscale wrapper)', async () => {
  let runs = 0;
  const t = ts.create(async () => { runs++; return JSON.stringify({ Node: { Name: 'iPad.tail.ts.net.', User: 7 }, UserProfile: { ID: 7 } }); });
  const a = await t.whois('100.64.0.9', 0); await t.whois('100.64.0.9', 59000);
  assert.strictEqual(runs, 1); assert.deepStrictEqual(a, { user: '7', name: 'ipad', tagged: false });
  await t.whois('100.64.0.9', 61000); assert.strictEqual(runs, 2);
});
test('rate limit: 2 requests per second per source, refills over time', async () => {
  const { s, port, clock } = await up();
  try {
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await req(port, 'GET', '/stats')).status);
    assert.deepStrictEqual(codes, [200, 200, 429, 429]);
    clock.t += 1000;
    assert.strictEqual((await req(port, 'GET', '/stats')).status, 200);
    assert.strictEqual(s.counts().rateLimited, 2);
  } finally { await s.stop(); }
});
test('refuses to start when Tailscale is down, or the address is not a tailnet address', async () => {
  const mk = (ip, loop) => server.create({ tailscale: { ip4: async () => ip, whois: async () => null }, getSettings: () => ({}), getSnapshot: async () => ({}), allowLoopbackForTests: loop });
  for (const ip of [null, '0.0.0.0', '192.168.1.5', '127.0.0.1', '10.0.0.2', '100.128.0.1']) {
    const s = mk(ip, false); const r = await s.start();
    assert.strictEqual(r.ok, false, String(ip)); assert.strictEqual(s.running(), false);
  }
  assert.strictEqual((await mk(null, true).start()).reason, 'tailscale-down');
  assert.ok(ts.isTailnetIp('100.64.0.1') && ts.isTailnetIp('100.127.255.254') && !ts.isTailnetIp('100.63.0.1'));
});
test('the server follows the setting and stops when it is turned off or the app quits', async () => {
  const ui = { 'ui.shareStats': false, 'ui.shareStatsPort': 0 };
  const settings = { load: () => ({ ui }) };
  const t = fakeTs();
  const svc = share.create({ settings, getStats: async () => null, getGameMode: () => null, getGaming: () => null, tailscale: t, allowLoopbackForTests: true });
  await svc.sync(); assert.strictEqual(svc.server.running(), false);   // OFF by default
  ui['ui.shareStats'] = true; await svc.sync(); assert.strictEqual(svc.server.running(), true);
  const { port } = svc.server.address();
  assert.strictEqual((await req(port, 'GET', '/stats')).status, 200);
  ui['ui.shareStats'] = false; await svc.sync(); assert.strictEqual(svc.server.running(), false);
  await assert.rejects(req(port, 'GET', '/stats'));
  ui['ui.shareStats'] = true; await svc.sync(); assert.strictEqual(svc.server.running(), true);
  await svc.stop(); assert.strictEqual(svc.server.running(), false);
  // Tailscale down: turning it on does not start anything
  t.t.ip = null; await svc.sync(); assert.strictEqual(svc.server.running(), false);
});
test('only counts are kept', async () => {
  const { s, port } = await up();
  try { await req(port, 'GET', '/stats'); assert.deepStrictEqual(Object.keys(s.counts()).sort(), ['badMethod', 'forbidden', 'notFound', 'rateLimited', 'served']); } finally { await s.stop(); }
});
