// Built by Hari - MIT License
'use strict';
// Third-party notices for the Electron app, generated from the PRODUCTION dependency tree (package-lock.json, entries not marked dev) plus the
// vendored kit and bundled font. Fails (exit 1) when any dependency is GPL/AGPL, non-commercial, UNLICENSED or has no licence at all.
//   node scripts/gen-notices.js            writes build/THIRD-PARTY-NOTICES-APP.txt (release.ps1 runs this; the file ships in resources/licenses)
//   node scripts/gen-notices.js --check    only the licence check (used by the test suite)
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'build', 'THIRD-PARTY-NOTICES-APP.txt');
// refused: GPL / AGPL (but LGPL is a different, weaker licence and is only flagged), non-commercial, no licence
const BAD = /(^|[^L])GPL|AGPL|NON-?COMMERCIAL|\bNC\b|UNLICENSED|SEE LICENSE IN|^$/i;

function licenseOf(pj) {
  const l = pj.license || (Array.isArray(pj.licenses) ? pj.licenses.map((x) => x.type || x).join(' OR ') : pj.licenses && (pj.licenses.type || pj.licenses));
  return typeof l === 'object' && l ? l.type || '' : String(l || '');
}
/** OR: fine when at least ONE alternative is acceptable (we may choose it). AND: every part must be acceptable. */
function acceptable(expr) {
  const e = String(expr).trim().replace(/[()]/g, '');
  if (!e) return false;
  if (/\sAND\s/i.test(e)) return e.split(/\s+AND\s+/i).every((x) => acceptable(x));
  return e.split(/\s+OR\s+/i).some((x) => !BAD.test(x.trim()));
}

function productionPackages() {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const out = [];
  for (const [p, info] of Object.entries(lock.packages || {})) {
    if (!p || info.dev || info.devOptional) continue;                 // '' = the root project
    const dir = path.join(ROOT, p);
    let pj; try { pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { pj = { name: p.replace(/^.*node_modules\//, ''), version: info.version, license: info.license }; }
    let text = '';
    for (const n of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'license', 'COPYING']) { try { text = fs.readFileSync(path.join(dir, n), 'utf8'); break; } catch { /* next */ } }
    out.push({ name: pj.name || p, version: pj.version || info.version, license: licenseOf(pj) || info.license || '', homepage: pj.homepage || (pj.repository && (pj.repository.url || pj.repository)) || '', text });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function extras() {
  const kit = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor', 'hari-app-kit', 'KIT-VERSION.json'), 'utf8')); } catch { return null; } })();
  const out = [];
  if (kit) out.push({ name: 'hari-app-kit (updater, local-api-base)', version: kit.commit.slice(0, 10), license: 'MIT', homepage: 'Built by Hari', text: fs.readFileSync(path.join(ROOT, 'vendor', 'hari-app-kit', 'LICENSE'), 'utf8') });
  const ofl = path.join(ROOT, 'electron', 'theme', 'fonts', 'OFL.txt');
  if (fs.existsSync(ofl)) out.push({ name: 'Inter (font)', version: '', license: 'OFL-1.1', homepage: 'https://rsms.me/inter/', text: fs.readFileSync(ofl, 'utf8') });
  return out;
}

function check(pkgs = productionPackages()) {
  return pkgs.filter((p) => !acceptable(p.license)).map((p) => `${p.name}@${p.version}: ${p.license || '(no licence)'}`);
}

function render(pkgs) {
  const L = ['PC Manager: third-party notices (generated from the production dependency tree)', 'Built by Hari - MIT License', '',
    'The native sensor libraries (LibreHardwareMonitorLib, HidSharp, DiskInfoToolkit, RAMSPDToolkit, BlackSharp) are covered by the files in the licenses folder next to this one.', ''];
  const seen = new Set();
  for (const p of [...pkgs, ...extras()]) {
    const key = p.name + '@' + p.version; if (seen.has(key)) continue; seen.add(key);
    L.push('='.repeat(78), `${p.name} ${p.version}  [${p.license}]`, p.homepage ? String(p.homepage) : '', '', (p.text || '(licence text not included in the package; see the licence name above)').trim(), '');
  }
  return L.join('\n');
}

function main() {
  const pkgs = productionPackages();
  const bad = check(pkgs);
  if (bad.length) { console.error('LICENCE CHECK FAILED (GPL/AGPL/NC/UNLICENSED/missing):\n  ' + bad.join('\n  ')); process.exit(1); }
  if (process.argv.includes('--check')) { console.log(`licence check OK (${pkgs.length} production packages)`); return; }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, render(pkgs));
  console.log(`wrote ${path.relative(ROOT, OUT)} (${pkgs.length} packages + vendored)`);
}
if (require.main === module) main();
module.exports = { productionPackages, check, render, acceptable, BAD, OUT };
