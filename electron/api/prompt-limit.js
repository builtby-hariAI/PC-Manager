// Built by Hari - MIT License
'use strict';
// Prompt-fatigue limit for actions that can raise a UAC prompt (security review 10, M1): at most one attempt per MIN_GAP_MS and PER_HOUR in any rolling hour.
// Same idea as the Game Mode limit in gm-elevate.js. check() -> { ok:true } or { ok:false, rateLimited:true, retryAfterSec }.
const MIN_GAP_MS = 30 * 1000;
const PER_HOUR = 5;
function createLimiter({ now = Date.now, gapMs = MIN_GAP_MS, perHour = PER_HOUR } = {}) {
  let times = [];
  return function check() {
    const t = now();
    times = times.filter((x) => t - x < 3600000);
    const last = times[times.length - 1];
    if (last != null && t - last < gapMs) return { ok: false, rateLimited: true, retryAfterSec: Math.ceil((gapMs - (t - last)) / 1000) };
    if (times.length >= perHour) return { ok: false, rateLimited: true, retryAfterSec: Math.ceil((3600000 - (t - times[0])) / 1000) };
    times.push(t);
    return { ok: true };
  };
}
module.exports = { createLimiter, MIN_GAP_MS, PER_HOUR };
