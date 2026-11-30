// Built by Hari - MIT License
'use strict';
// Generic loopback API base: 127.0.0.1 only, bearer token, Host/Origin checks, body limits,
// route registration under /v1, GET /v1 root listing, and a discovery file so apps find each other.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { discoveryDir, restrictToOwner, ensureToken, isOwnerOnly } = require('./secure');
const client = require('./client');

const API_VERSION = 1;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

// writeEnabled: boolean or () => boolean. While false the API is read-only: a POST/PUT/PATCH to a registered
// route answers 403 read_only (spec local-api.md). GET /v1 reports it as readOnly.
function createLocalApi({ appName, appVersion = '0.0.0', dataDir, discoveryFolder, port = 0, maxBody = 16 * 1024, writeEnabled = false } = {}) {
  if (typeof appName !== 'string' || !NAME_RE.test(appName)) throw new Error('appName required (letters, digits, - _)');
  const app = appName.toLowerCase(); // the spec's discovery "app" is lower case
  const canWrite = () => (typeof writeEnabled === 'function' ? !!writeEnabled() : !!writeEnabled);
  if (!dataDir) throw new Error('dataDir is required');
  let { token, tokenPath } = ensureToken(dataDir);
  let tokenHash = crypto.createHash('sha256').update(token).digest();
  const dDir = discoveryFolder || discoveryDir();
  const discoveryPath = path.join(dDir, appName.toLowerCase() + '.json');
  const routes = new Map(); // "METHOD /v1/path" -> handler
  let server = null;
  let boundPort = null;

  const send = (res, code, body) => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Content-Length': Buffer.byteLength(data) });
    res.end(data);
  };
  const err = (res, code, error, extra) => send(res, code, { error, ...extra });
  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBody) { reject(Object.assign(new Error('too large'), { code: 413 })); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
  const authorized = (req) => {
    const m = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization || '');
    return !!m && crypto.timingSafeEqual(crypto.createHash('sha256').update(m[1]).digest(), tokenHash);
  };

  async function handle(req, res) {
    if (!LOOPBACK.has(req.socket.remoteAddress)) return err(res, 403, 'loopback_only');
    const host = (req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return err(res, 403, 'bad_host');
    if (req.headers.origin) return err(res, 403, 'cors_not_allowed');
    if (!authorized(req)) { res.setHeader('WWW-Authenticate', 'Bearer'); return err(res, 401, 'unauthorized'); }
    const url = new URL(req.url, 'http://127.0.0.1');
    const route = url.pathname.replace(/\/+$/, '') || '/';
    if (route === '/v1') {
      if (req.method !== 'GET') return err(res, 405, 'method_not_allowed');
      const eps = [...new Set([...routes.keys()].map((k) => k.split(' ')[1]))];
      return send(res, 200, { api: app + '-local', apiVersion: API_VERSION, appVersion, readOnly: !canWrite(), endpoints: eps });
    }
    const h = routes.get(req.method + ' ' + route);
    if (!h) {
      const known = [...routes.keys()].some((k) => k.split(' ')[1] === route);
      return known ? err(res, 405, 'method_not_allowed') : err(res, 404, 'not_found');
    }
    if (req.method !== 'GET' && !canWrite()) return err(res, 403, 'read_only');
    let body;
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return err(res, 415, 'json_required');
      // A declared length is checked before reading: a malformed one is 400, one over the limit is 413 at once.
      const declared = req.headers['content-length'];
      if (declared !== undefined) {
        if (!/^[0-9]{1,15}$/.test(declared)) { res.setHeader('Connection', 'close'); return err(res, 400, 'bad_content_length'); }
        if (Number(declared) > maxBody) { res.setHeader('Connection', 'close'); return err(res, 413, 'body_too_large'); }
      }
      try { body = JSON.parse((await readBody(req)) || 'null'); } catch (e) {
        return e.code === 413 ? err(res, 413, 'body_too_large') : err(res, 400, 'bad_json');
      }
    }
    const out = await h({ query: url.searchParams, body, req });
    if (out === undefined || out === null) return err(res, 503, 'unavailable');
    if (typeof out === 'object' && Number.isInteger(out.status) && 'json' in out) return send(res, out.status, out.json);
    return send(res, 200, out);
  }

  const api = {
    tokenPath, discoveryPath,
    get port() { return boundPort; },
    get token() { return token; },
    // Rotate the bearer token: a new random token is written to the same owner-only file and the old one stops
    // working at once (requests are compared against the new hash; the compare is constant time). Callers re-read
    // the token file (findApp does). Call it after the owner revokes access, or on a schedule.
    rotateToken() {
      ({ token, tokenPath } = ensureToken(dataDir, 'local-api.token', { rotate: true }));
      tokenHash = crypto.createHash('sha256').update(token).digest();
      return token;
    },
    // route('GET', 'ping', handler): path is relative to /v1. handler({query, body, req}) returns JSON or {status, json}.
    route(method, p, handler) {
      if (server) throw new Error('register routes before start()');
      routes.set(method.toUpperCase() + ' /v1/' + p.replace(/^\/+/, ''), handler);
      return api;
    },
    get(p, h) { return api.route('GET', p, h); },
    post(p, h) { return api.route('POST', p, h); },
    start() {
      return new Promise((resolve, reject) => {
        server = http.createServer({ maxHeaderSize: 8192 }, (req, res) => {
          handle(req, res).catch(() => { if (!res.headersSent) err(res, 500, 'internal_error'); else res.destroy(); });
        });
        server.headersTimeout = 10000; server.requestTimeout = 10000; server.keepAliveTimeout = 2000;
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          boundPort = server.address().port;
          fs.mkdirSync(dDir, { recursive: true });
          const disc = { app, appVersion, apiVersion: API_VERSION, host: '127.0.0.1', port: boundPort, tokenPath, pid: process.pid };
          fs.writeFileSync(discoveryPath, JSON.stringify(disc, null, 2) + '\n');
          try { restrictToOwner(discoveryPath, false); } catch { /* not secret: token is a separate file */ }
          resolve(boundPort);
        });
      });
    },
    stop() {
      return new Promise((resolve) => {
        // Only remove the discovery file if it is still ours: a newer instance of the same app may have replaced it.
        try {
          const cur = JSON.parse(fs.readFileSync(discoveryPath, 'utf8'));
          if (cur && cur.pid === process.pid && cur.port === boundPort) fs.unlinkSync(discoveryPath);
        } catch { /* already gone or unreadable */ }
        if (!server) return resolve();
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
  return api;
}

module.exports = { createLocalApi, API_VERSION, discoveryDir, ensureToken, isOwnerOnly, ...client };
