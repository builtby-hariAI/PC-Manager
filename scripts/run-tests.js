// Built by Hari - MIT License
'use strict';
// One root test runner: for every package (plus template/ and spec/) it builds an EXPLICIT list of
// *.test.js files and runs `node --test <files>`. No shell globs, so it behaves the same on Windows,
// Mac and Linux. A package with no test files is reported, not hidden. Exit 1 if anything fails.
//   npm test
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const units = [
  ...fs.readdirSync(path.join(root, 'packages'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => 'packages/' + e.name),
  'template', 'spec',
];
const SKIP = new Set(['node_modules', 'dist', 'out', '.git']);
function tests(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...tests(p));
    else if (/\.test\.(js|mjs|cjs)$/.test(e.name)) out.push(p);
  }
  return out.sort();
}

let failed = 0; let total = 0;
for (const u of units) {
  const files = tests(path.join(root, u));
  if (!files.length) { console.log(`-- ${u}: no tests`); continue; }
  console.log(`== ${u} (${files.length} file${files.length === 1 ? '' : 's'})`);
  const r = spawnSync(process.execPath, ['--test', ...files], { cwd: path.join(root, u), stdio: 'inherit' });
  total += files.length;
  if (r.status !== 0) { failed++; console.log(`!! ${u} FAILED`); }
}
console.log(failed ? `\ntest FAILED in ${failed} unit(s)` : `\ntest OK (${total} test files)`);
process.exit(failed ? 1 : 0);
