// Built by Hari - MIT License
'use strict';
// Update settings for PC Manager. Hari's answers (30 Nov 2026): check on launch and DAILY, quiet download, install on next launch,
// never during Game Mode, Beta channel is an opt-in setting. Updates come from GitHub Releases of builtby-hariAI/PC-Manager.
const OWNER = 'builtby-hariAI';
const REPO = 'PC-Manager';
const DAILY_MS = 24 * 60 * 60 * 1000;
// Security review (30 Nov 2026): installing on its own is tied to the kit's Ed25519 public key (AUTO_INSTALL below): with no key the updater is off and
// NOTHING installs; with a key, signed manifests are verified and install-on-next-launch applies (a beta also gets the "Install now" button).
// PUBLIC_KEY: paste the Ed25519 PUBLIC key here (PEM, or 32 raw bytes in base64) once Hari has created the update-signing key with the kit's
// scripts/gen-update-key.js (the private key stays on his PC / Mac keychain, never in the repo). While this is empty the updater is OFF: the kit refuses
// to run without a key, so no update can be checked, downloaded or installed. Releases are signed by scripts/release.ps1 (kit sign-update.js).
const PUBLIC_KEY = 'Y/rJhgXZYdwZXlD61wkPaMfRUDy1VGqJLb4DP7NfGF4=';   // Ed25519 public key made by Hari (30 Nov 2026); the private key never enters this repo
const AUTO_INSTALL = !!PUBLIC_KEY;   // with signed manifests verified, install-on-next-launch applies again
const BETA_KEY = 'ui.updateBeta';          // settings.json -> ui["ui.updateBeta"] (default off = Stable channel)

/**
 * Dev-only feed override, used by the local fake-release test. It is honoured only when ALL of these hold:
 * PCM_DEV=1, PCM_DEV_UPDATE_URL is plain http, and the host is exactly 127.0.0.1 or localhost. Anything else is ignored,
 * so no one can point a real install at another server through an environment variable.
 * Returns the URL string or null.
 */
function devFeedUrl(env = process.env) {
  if (env.PCM_DEV !== '1' || !env.PCM_DEV_UPDATE_URL) return null;
  try {
    const u = new URL(env.PCM_DEV_UPDATE_URL);
    if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname)) return null;
    return u.toString().replace(/\/?$/, '/');
  } catch { return null; }
}

/** Dev-only: PCM_DEV_AUTO_INSTALL=1 (with the loopback feed) turns install-on-quit back on, to test that path. */
const autoInstall = (env = process.env, feed = null) => AUTO_INSTALL || (!!feed && env.PCM_DEV === '1' && env.PCM_DEV_AUTO_INSTALL === '1');

module.exports = { OWNER, REPO, DAILY_MS, PUBLIC_KEY, AUTO_INSTALL, BETA_KEY, devFeedUrl, autoInstall };
