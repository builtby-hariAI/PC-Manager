// Built by Hari - MIT License
'use strict';
// Window background colour before the first paint: read from tokens.css (one source), so it can never drift from the theme.
const fs = require('fs');
const path = require('path');

const FALLBACK = { light: '#eef1fb', dark: '#181c3c' };
let cache = null;

function parse(css) {
  const out = { ...FALLBACK };
  const light = /:root\s*\{[^}]*?--bg:\s*(#[0-9a-f]{6})/i.exec(css);
  const dark = /:root\[data-theme="dark"\]\s*\{[^}]*?--bg:\s*(#[0-9a-f]{6})/i.exec(css);
  if (light) out.light = light[1];
  if (dark) out.dark = dark[1];
  return out;
}
function colors() {
  if (!cache) { try { cache = parse(fs.readFileSync(path.join(__dirname, 'tokens.css'), 'utf8')); } catch { cache = { ...FALLBACK }; } }
  return cache;
}
// dark: true | false (the OS preference, nativeTheme.shouldUseDarkColors)
const windowBg = (dark) => (dark ? colors().dark : colors().light);

module.exports = { windowBg, parse, FALLBACK };
