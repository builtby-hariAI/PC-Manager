// Built by Hari - MIT License
'use strict';
// Serves the compact home view (the window's default page) from the pcm: protocol:
//   /home            compact.html with the per-launch token and version filled in
//   /home/compact.css, /home/compact.js, /home/cues.js   fixed files, nothing else is reachable
const fs = require('fs');
const path = require('path');

const CSP = "default-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const FILES = {
  '/home/compact.css': ['compact.css', 'text/css; charset=utf-8'],
  '/home/compact.js': ['compact.js', 'text/javascript; charset=utf-8'],
  '/home/cues.js': ['cues.js', 'text/javascript; charset=utf-8'],
  '/home/sensor-card.js': ['sensor-card.js', 'text/javascript; charset=utf-8'],
};
const htmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// -> { status, type, body, csp? } or null when the path is not ours
function serve(pathname, { token, version }) {
  if (pathname === '/home' || pathname === '/home/') {
    const html = fs.readFileSync(path.join(__dirname, 'compact.html'), 'utf8').replace('__HG_TOKEN__', htmlEsc(token)).replace('__VERSION__', htmlEsc(version));
    return { status: 200, type: 'text/html; charset=utf-8', body: html, csp: CSP, noStore: true };
  }
  const f = FILES[pathname];
  if (!f) return null;
  try { return { status: 200, type: f[1], body: fs.readFileSync(path.join(__dirname, f[0])), noStore: false }; } catch { return { status: 404, type: 'text/plain', body: 'Not found' }; }
}

module.exports = { serve, CSP };
