// Built by Hari - MIT License
'use strict';
// SHA-256 of every fix script (fixes/ps/*.ps1), written to fixes/hashes.json and baked into the app. The runner's elevated bootstrap copies each script
// into an admin-only folder and refuses to run it unless the COPY matches. Canonical hash: CR bytes removed (CRLF/LF checkouts hash the same).
//   node scripts/fix-hashes.js           rewrite fixes/hashes.json
//   node scripts/fix-hashes.js --check   exit 1 when stale (the test suite does this)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const DIR = path.join(__dirname, '..', 'fixes', 'ps');
const OUT = path.join(__dirname, '..', 'fixes', 'hashes.json');
const canon = (f) => crypto.createHash('sha256').update(Buffer.from(fs.readFileSync(f).filter((x) => x !== 13))).digest('hex').toUpperCase();
function compute() { const o = {}; for (const n of fs.readdirSync(DIR).filter((x) => /\.ps1$/i.test(x)).sort()) o[n] = canon(path.join(DIR, n)); return o; }
function check() { let cur = null; try { cur = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { /* missing */ } const want = compute(); return { ok: JSON.stringify(cur) === JSON.stringify(want), want }; }
if (require.main === module) {
  if (process.argv.includes('--check')) { const r = check(); console.log(r.ok ? 'fix hashes up to date' : 'fix hashes STALE: run node scripts/fix-hashes.js'); process.exit(r.ok ? 0 : 1); }
  fs.writeFileSync(OUT, JSON.stringify(compute(), null, 2) + '\n'); console.log('fix hashes written');
}
module.exports = { compute, check, canon, OUT, DIR };
