// Built by Hari - MIT License
'use strict';
// The name the greeting may use: the Windows account name when it looks like a person's name, else '' (the greeting then says just "Good evening").
// Never a placeholder and never a hard-coded name. Nothing leaves the PC.
const os = require('os');

const GENERIC = /^(you|user|users|admin|administrator|owner|guest|default|defaultuser|pc|home|player|gamer|student|public|temp|wdagutilityaccount)$/i;

// pure: the first usable name from a typed one (Settings) or an account name, tidied: letters, spaces, apostrophes, dashes; 1..24 chars
function cleanName(raw) {
  let n = String(raw == null ? '' : raw).replace(/[^A-Za-z\u00c0-\u024f '\-.]/g, ' ').replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 24).trim();
  if (!n || GENERIC.test(n) || (n.match(/[A-Za-zÀ-ɏ]/g) || []).length < 2) return '';
  if (n === n.toLowerCase()) n = n.replace(/(^|[ '-])([a-z\u00e0-\u024f])/g, (m, a, b) => a + b.toUpperCase());   // account names are often all lower case
  return n;
}

// custom = ui["ui.greetName"] from settings (may be '' or the build's default placeholder)
function displayName(custom, info) {
  const typed = cleanName(custom);
  if (typed) return typed;
  let u = info;
  if (u === undefined) { try { u = os.userInfo(); } catch { u = null; } }
  return cleanName(u && u.username);
}

// The name the welcome offers to start from: %LOCALAPPDATA%\HariApps\welcome.json {"name": "..."} (written by the USB installer) when it holds a usable name,
// else the Windows account name when it reads like a person's name, else ''. env is passed in so tests never touch the real folder.
function welcomeName(env = process.env, info) {
  try {
    const base = env.LOCALAPPDATA;
    if (base) {
      const file = require('path').join(base, 'HariApps', 'welcome.json');
      if (require('fs').statSync(file).size > 4096) throw new Error('too big');   // a name file is tiny; anything bigger is not ours
      const j = JSON.parse(require('fs').readFileSync(file, 'utf8'));
      const n = cleanName(j && j.name);
      if (n) return n;
    }
  } catch { /* no file, or not readable: fall back to the account name */ }
  return displayName('', info);
}

module.exports = { cleanName, displayName, welcomeName, GENERIC };
