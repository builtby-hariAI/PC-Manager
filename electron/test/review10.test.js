// Built by Hari - MIT License
'use strict';
// Review 10 M1: the admin setup (UAC prompt) is rate limited, in the limiter and through the real router route.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os'), path = require('path'), fs = require('fs');
const { createLimiter } = require('../api/prompt-limit');

test('limiter: one attempt per 30 s and 5 per rolling hour', () => {
  let t = 1000000; const chk = createLimiter({ now: () => t });
  assert.strictEqual(chk().ok, true);
  assert.deepStrictEqual(chk(), { ok: false, rateLimited: true, retryAfterSec: 30 });
  t += 29000; assert.strictEqual(chk().ok, false);
  for (let i = 0; i < 4; i++) { t += 31000; assert.strictEqual(chk().ok, true, 'attempt ' + (i + 2)); }
  t += 31000; const r = chk(); assert.strictEqual(r.ok, false); assert.strictEqual(r.rateLimited, true, 'sixth in the hour refused');
  t += 3600000; assert.strictEqual(chk().ok, true, 'the window rolls');
});

test('POST /api/admin/setup: the second call inside 30 s raises no prompt', async () => {
  require('../settings').init(fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-r10-')));
  const ts = require('../api/trusted-store'); const real = ts.defaultStore; let prompts = 0;
  ts.defaultStore = () => ({ setup: async () => { prompts++; return { ok: true }; }, status: () => ({}) });
  try {
    const router = require('../api/router');
    const call = () => router.route({ method: 'POST', url: 'pcm://app/api/admin/setup', token: 't', headerToken: 't', bodyText: '' });
    assert.strictEqual((await call()).json.ok, true);
    const r = await call(); assert.strictEqual(r.json.ok, false); assert.strictEqual(r.json.rateLimited, true);
    assert.strictEqual(prompts, 1, 'only one UAC prompt');
  } finally { ts.defaultStore = real; }
});
