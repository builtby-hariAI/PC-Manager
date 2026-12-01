// Built by Hari - MIT License
'use strict';
// Preloaded into every test process (node --require): remembers each temp folder made with fs.mkdtemp / mkdtempSync / fs.promises.mkdtemp inside the OS temp
// folder and removes them when the process ends, so `npm test` leaves nothing behind. Best effort: a folder still in use is skipped.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const made = new Set();
const tmp = path.resolve(os.tmpdir());
const track = (p) => { try { const r = path.resolve(String(p)); if (r.startsWith(tmp + path.sep) && r.length > tmp.length + 3) made.add(r); } catch { /* ignore */ } return p; };

const sync = fs.mkdtempSync;
fs.mkdtempSync = (...a) => track(sync.apply(fs, a));
const cb = fs.mkdtemp;
fs.mkdtemp = (...a) => { const last = a.length - 1; if (typeof a[last] === 'function') { const f = a[last]; a[last] = (e, p) => { if (!e) track(p); f(e, p); }; } return cb.apply(fs, a); };
const pr = fs.promises.mkdtemp;
fs.promises.mkdtemp = async (...a) => track(await pr.apply(fs.promises, a));

process.on('exit', () => {
  for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* still in use: leave it */ } }
});
