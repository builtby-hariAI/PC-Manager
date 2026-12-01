// Built by Hari - MIT License
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { discoveryDir } = require('./secure');

const isPort = (p) => Number.isInteger(p) && p > 0 && p < 65536;

// The token path comes from a file any local process may have written, so it is only followed when it is a plain
// absolute path string to a regular file (never a number: that is a file descriptor and can block on stdin), and,
// when the caller names the folder the token must live in, only when it is inside that folder.
function readTokenFile(tokenPath, tokenDir) {
  if (typeof tokenPath !== 'string' || !tokenPath || tokenPath.length > 1024 || tokenPath.includes("\u0000") || !path.isAbsolute(tokenPath)) return null;
  if (tokenDir) {
    const rel = path.relative(path.resolve(tokenDir), path.resolve(tokenPath));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  }
  const st = fs.lstatSync(tokenPath);
  if (!st.isFile() || st.size > 256) return null;
  const t = fs.readFileSync(tokenPath, 'utf8').trim();
  return /^[0-9a-f]{64}$/.test(t) ? t : null;
}

// Find a running Hari app by name. Returns {app, port, token, ...} or null (also null if its pid is dead or the file is bad).
function findApp(name, { discoveryFolder, tokenDir } = {}) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(discoveryFolder || discoveryDir(), String(name).toLowerCase() + '.json'), 'utf8'));
    if (!d || typeof d !== 'object' || !isPort(d.port) || !Number.isInteger(d.pid)) return null;
    try { process.kill(d.pid, 0); } catch (e) { if (e.code !== 'EPERM') return null; }
    const token = readTokenFile(d.tokenPath, tokenDir);
    return token ? { ...d, token } : null;
  } catch { return null; }
}

// call('hariai', 'system_stats') or call(name, 'memory', {method:'POST', body}). Route is relative to /v1.
function call(name, route, { method = 'GET', body, discoveryFolder, timeout = 5000 } = {}) {
  const app = findApp(name, { discoveryFolder });
  if (!app) return Promise.reject(Object.assign(new Error(`app not running: ${name}`), { code: 'ENOAPP' }));
  const data = body === undefined ? null : JSON.stringify(body);
  const headers = { Authorization: 'Bearer ' + app.token };
  if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: app.port, path: '/v1/' + String(route).replace(/^\/+/, ''), method, headers, timeout }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* non-json */ }
        if (res.statusCode >= 400) return reject(Object.assign(new Error((json && json.error) || 'http_' + res.statusCode), { status: res.statusCode, body: json }));
        resolve(json);
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

module.exports = { findApp, call };
