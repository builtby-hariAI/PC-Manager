// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

// Well-known per-user folder where every Hari app drops its discovery file.
function discoveryDir() {
  if (process.env.HARI_APPS_DIR) return path.join(process.env.HARI_APPS_DIR, 'discovery');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'HariApps', 'discovery');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'HariApps', 'discovery');
  return path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'HariApps', 'discovery');
}

function restrictToOwner(file, isDir) {
  if (process.platform === 'win32') {
    execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:${isDir ? '(OI)(CI)F' : 'F'}`], { stdio: 'ignore' });
  } else fs.chmodSync(file, isDir ? 0o700 : 0o600);
}

// True when no broad group (Everyone, Users, Authenticated Users) can access the file.
function isOwnerOnly(file) {
  if (process.platform !== 'win32') return (fs.statSync(file).mode & 0o077) === 0;
  const out = execFileSync('icacls', [file], { encoding: 'utf8' });
  const aces = out.split(/\r?\n/).filter((l) => /:\(/.test(l));
  return aces.length > 0 && !aces.some((l) => /(Everyone|BUILTIN\\Users|Authenticated Users)/i.test(l));
}

function ensureToken(dir, name = 'local-api.token', { rotate = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  if (!rotate) {
    try { const t = fs.readFileSync(file, 'utf8').trim(); if (/^[0-9a-f]{64}$/.test(t)) return { token: t, tokenPath: file }; } catch { /* create below */ }
  }
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, token + '\n', { mode: 0o600 });
  try { restrictToOwner(file, false); } catch { /* checked by isOwnerOnly */ }
  return { token, tokenPath: file };
}

module.exports = { discoveryDir, restrictToOwner, isOwnerOnly, ensureToken };
