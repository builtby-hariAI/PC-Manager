// Built by Hari - MIT License
'use strict';
// SHA-256 of every fix script (fixes/ps/*.ps1), written to fixes/hashes.json and baked into the app. The runner's elevated bootstrap copies each script
// into an admin-only folder and refuses to run it unless the COPY matches. Canonical hash: ONLY CR+LF pairs become LF (CRLF/LF checkouts hash the same); a lone CR changes the hash, because a CR ends a # comment line in PowerShell.
//   node scripts/fix-hashes.js           rewrite fixes/hashes.json
//   node scripts/fix-hashes.js --check   exit 1 when stale (the test suite does this)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const DIR = path.join(__dirname, '..', 'fixes', 'ps');
const OUT = path.join(__dirname, '..', 'fixes', 'hashes.json');
// Game Mode's one elevated script (installer/payload/GameMode/GameModeUpdates.ps1): its hash is baked into the app the same way (electron/api/gm-elevate.js)
const GM_FILE = path.join(__dirname, '..', 'installer', 'payload', 'GameMode', 'GameModeUpdates.ps1');
const GM_OUT = path.join(__dirname, '..', 'electron', 'api', 'gm-hashes.json');
const crlfToLf = (b) => Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
const canon = (f) => crypto.createHash('sha256').update(crlfToLf(fs.readFileSync(f))).digest('hex').toUpperCase();
function compute() { const o = {}; for (const n of fs.readdirSync(DIR).filter((x) => /\.ps1$/i.test(x)).sort()) o[n] = canon(path.join(DIR, n)); return o; }
function computeGm() { return { 'GameModeUpdates.ps1': canon(GM_FILE) }; }
function check() {
  const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const want = compute();
  return { ok: JSON.stringify(read(OUT)) === JSON.stringify(want) && JSON.stringify(read(GM_OUT)) === JSON.stringify(computeGm()), want };
}
if (require.main === module) {
  if (process.argv.includes('--check')) { const r = check(); console.log(r.ok ? 'fix hashes up to date' : 'fix hashes STALE: run node scripts/fix-hashes.js'); process.exit(r.ok ? 0 : 1); }
  fs.writeFileSync(OUT, JSON.stringify(compute(), null, 2) + '\n'); fs.writeFileSync(GM_OUT, JSON.stringify(computeGm(), null, 2) + '\n'); console.log('fix hashes written');
}
module.exports = { compute, computeGm, GM_OUT, check, canon, crlfToLf, OUT, DIR };
