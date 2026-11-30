// Built by Hari - MIT License
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { discoveryDir } = require('./secure');

// Find a running Hari app by name. Returns {app, port, token, ...} or null (also null if its pid is dead).
function findApp(name, { discoveryFolder } = {}) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(discoveryFolder || discoveryDir(), String(name).toLowerCase() + '.json'), 'utf8'));
    try { process.kill(d.pid, 0); } catch (e) { if (e.code !== 'EPERM') return null; }
    return { ...d, token: fs.readFileSync(d.tokenPath, 'utf8').trim() };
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
