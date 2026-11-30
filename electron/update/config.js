// Built by Hari - MIT License
'use strict';
// Update settings for PC Manager. Hari's answers (30 Nov 2026): check on launch and DAILY, quiet download, install on next launch,
// never during Game Mode, Beta channel is an opt-in setting. Updates come from GitHub Releases of builtby-hariAI/PC-Manager.
const OWNER = 'builtby-hariAI';
const REPO = 'PC-Manager';
const DAILY_MS = 24 * 60 * 60 * 1000;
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

module.exports = { OWNER, REPO, DAILY_MS, BETA_KEY, devFeedUrl };
