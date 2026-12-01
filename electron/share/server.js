// Built by Hari - MIT License
'use strict';
// Opt-in, READ-ONLY stats endpoint for the owner's own devices on Tailscale. Two routes: GET /stats and GET /stats/game.
// Binds ONLY to this PC's Tailscale IPv4 (never 0.0.0.0, never the LAN). Every request is checked against Tailscale whois.
// Logs nothing but counts.
const http = require('http');
const { isTailnetIp } = require('./tailscale');

const DEFAULT_PORT = 47870;
const RATE = 2;   // requests per second per source

function create({ tailscale, getSnapshot, getGame, getSettings, now = Date.now, allowLoopbackForTests = false }) {
  let srv = null, bound = null, seq = 0;
  const counts = { served: 0, forbidden: 0, notFound: 0, badMethod: 0, rateLimited: 0 };
  const buckets = new Map();   // src -> { tokens, at }

  const rate = (src) => {
    const t = now();
    let b = buckets.get(src);
    if (!b) { if (buckets.size > 500) buckets.clear(); b = { tokens: RATE, at: t }; buckets.set(src, b); }
    b.tokens = Math.min(RATE, b.tokens + ((t - b.at) / 1000) * RATE); b.at = t;
    if (b.tokens < 1) return false;
    b.tokens -= 1; return true;
  };

  // Allow-list entries (ui.shareStatsAllow) match on something a peer cannot choose (security review 5, M4). The short device name is NOT matched any more:
  // a node shared into the tailnet from another tailnet picks its own hostname. An entry is one of
  //   a stable node id (Node.StableID / Node.ID, e.g. "nABC123CNTRL"), the full MagicDNS name ("ipad.tail1234.ts.net"), or "user:<login>" (UserProfile.LoginName).
  const entryMatches = (e, peer) => {
    const x = String(e).trim();
    if (!x) return false;
    if (peer.id && x === peer.id) return true;
    const l = x.toLowerCase();
    if (l.startsWith('user:')) return !!peer.login && l.slice(5).trim() === peer.login;
    return l.includes('.') && !!peer.fqdn && l === peer.fqdn;
  };
  async function allowed(src) {
    const set = getSettings();
    const peer = await tailscale.whois(src, now());
    if (!peer) return false;
    const list = Array.isArray(set.allow) ? set.allow : [];
    if (list.some((e) => entryMatches(e, peer))) return true;
    if (peer.shared || peer.tagged || peer.user == null) return false;   // a shared-in node is never "mine" unless explicitly allowed above
    const me = bound ? await tailscale.whois(bound.ip, now()) : null;
    return !!(me && me.user != null && me.user === peer.user);
  }

  function send(res, code, body, extra = {}) {
    const text = body == null ? '' : JSON.stringify(body);
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(text), ...extra });
    res.end(text);
  }

  async function handle(req, res) {
    try {
      const src = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
      if (!rate(src)) { counts.rateLimited++; return send(res, 429, { ok: false }, { 'retry-after': '1' }); }
      if (!(await allowed(src))) { counts.forbidden++; return send(res, 403, { ok: false }); }
      const path = (req.url || '').split('?')[0];
      if (path !== '/stats' && !(path === '/stats/game' && getGame)) { counts.notFound++; return send(res, 404, { ok: false }); }
      if (req.method !== 'GET') { counts.badMethod++; return send(res, 405, { ok: false }, { allow: 'GET' }); }
      const snap = path === '/stats/game' ? await getGame({ seq: ++seq, ts: now() }) : await getSnapshot({ seq: ++seq, ts: now() });
      counts.served++;
      return send(res, 200, snap);
    } catch { try { send(res, 500, { ok: false }); } catch { /* socket gone */ } }
  }

  // Resolves { ok:true, ip, port } or { ok:false, reason }. Refuses when Tailscale is down.
  async function start() {
    if (srv) return { ok: true, ...bound };
    const ip = await tailscale.ip4();
    if (!ip) return { ok: false, reason: 'tailscale-down' };
    const loop = allowLoopbackForTests && /^127\./.test(ip);
    if (!isTailnetIp(ip) && !loop) return { ok: false, reason: 'not-a-tailscale-address' };
    const set = getSettings();
    const port = Number.isInteger(set.port) && ((set.port >= 1024 && set.port <= 65535) || (set.port === 0 && loop)) ? set.port : DEFAULT_PORT;
    const s = http.createServer(handle);
    s.headersTimeout = 5000; s.requestTimeout = 5000; s.keepAliveTimeout = 2000; s.maxHeadersCount = 40;
    const r = await new Promise((resolve) => {
      s.once('error', (e) => resolve({ ok: false, reason: e && e.code === 'EADDRINUSE' ? 'port-in-use' : 'listen-failed' }));
      s.listen({ host: ip, port }, () => resolve({ ok: true }));
    });
    if (!r.ok) { try { s.close(); } catch { /* not listening */ } return r; }
    srv = s; bound = { ip, port: s.address().port };
    return { ok: true, ...bound };
  }

  async function stop() {
    const s = srv; srv = null; bound = null; buckets.clear();
    if (!s) return;
    await new Promise((resolve) => { s.close(() => resolve()); if (s.closeAllConnections) s.closeAllConnections(); });
  }

  return { start, stop, running: () => !!srv, address: () => bound, counts: () => ({ ...counts }) };
}
module.exports = { create, DEFAULT_PORT };
