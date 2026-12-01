// Built by Hari - MIT License
'use strict';
// RAM: the installed shortcuts must pass --js-flags=--max-semi-space-size=1 (main-process V8 flag, cannot be set at runtime).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
test('electron-builder nsis includes the shortcut script, which passes the semi-space flag on both shortcuts', () => {
  assert.match(fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8'), /include:\s*scripts\/nsis\/pcm-shortcuts\.nsh/);
  const nsh = fs.readFileSync(path.join(root, 'scripts', 'nsis', 'pcm-shortcuts.nsh'), 'utf8');
  assert.match(nsh, /!macro customInstall/);
  assert.strictEqual((nsh.match(/CreateShortCut "\$new(Desktop|StartMenu)Link" "\$appExe" "--js-flags=--max-semi-space-size=1"/g) || []).length, 2);
});
