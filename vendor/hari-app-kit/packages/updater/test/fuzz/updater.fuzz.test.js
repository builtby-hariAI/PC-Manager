// Built by Hari - MIT License
'use strict';
// Fuzz: the updater's trust path. Manifest + .sig parsing, version compare, downgrade / replay refusal, the signed-update
// oracle (verifyAnnouncedUpdate), the download host allowlist, settings/log files. Pure in-process: no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const sig = require('../../src/signature');
const { createUpdater } = require('../../src');
const { createFileLogger } = require('../../src/logger');
const H = require('../../../nearby/test/fuzz/fuzz-helper');

const b64 = (n) => crypto.randomBytes(n).toString('base64');
const SHA_A = b64(64); const SHA_B = b64(64);
const manifestFor = (v, shas = [SHA_A], channel = 'stable') => `version: ${v}\nhariExpires: '2999-01-01T00:00:00.000Z'\nhariAppId: o/r\nhariChannel: ${channel}\nfiles:\n${shas.map((s) => `  - url: App-Setup-${v}.exe\n    sha512: ${s}\n    size: 123\n`).join('')}path: App-Setup-${v}.exe\nsha512: ${shas[0]}\nreleaseDate: '2026-01-01T00:00:00.000Z'\n`;
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUB_PEM = publicKey.export({ type: 'spki', format: 'pem' });
const PRIV_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const PUB_RAW = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
const semver = (rng) => `${rng.range(0, 30)}.${rng.range(0, 30)}.${rng.range(0, 30)}${rng.bool(0.4) ? '-' + rng.pick(['alpha', 'beta', 'rc', 'beta.1', 'beta.2', 'rc.10', '1', '0.3', 'x-y']) : ''}${rng.bool(0.15) ? '+build.' + rng.int(9) : ''}`;

test('fuzz parseManifest: never throws, version and checksums are well formed', async () => {
  await H.fuzz('manifest-parse', (rng) => {
    const text = rng.bool(0.1) ? rng.nasty() : H.mutateText(rng, manifestFor('1.2.3', [SHA_A, SHA_B]));
    const m = H.typedOutcome(() => sig.parseManifest(text), () => H.brief(text)).value;
    assert.ok(m.version === null || /^[^\s'"]+$/.test(m.version), 'version ' + H.brief(m.version));
    for (const h of m.sha512) assert.match(h, /^[A-Za-z0-9+/=]+$/);
    assert.ok(m.sha512.length <= text.length / 8 + 1, 'more checksums than the text can hold');
  });
});

test('fuzz compareVersions: a total order (reflexive, antisymmetric, transitive), build metadata ignored, bad input a plain Error', async () => {
  await H.fuzz('semver', (rng) => {
    const a = semver(rng); const b = semver(rng); const c = semver(rng);
    const cmp = sig.compareVersions;
    assert.equal(cmp(a, a), 0);
    assert.equal(cmp(a, b) + 0, 0 - cmp(b, a) + 0, `antisymmetry ${a} ${b}`);
    if (cmp(a, b) <= 0 && cmp(b, c) <= 0) assert.ok(cmp(a, c) <= 0, `transitivity ${a} ${b} ${c}`);
    assert.equal(cmp(a, a.replace(/\+.*$/, '') + '+other'), 0, 'build metadata must be ignored');
    assert.equal(cmp('v' + a, a), 0);
    const bad = rng.bool(0.5) ? H.mutateText(rng, a) : rng.nasty();
    const r = H.typedOutcome(() => cmp(bad, a), () => H.brief(bad));
    if (r.ok) assert.ok([-1, 0, 1].includes(r.value)); else assert.ok(/bad version/.test(r.err.message));
    // release beats its own pre-release; numeric parts compare as numbers
    assert.equal(cmp('1.0.0', '1.0.0-rc.1'), 1); assert.equal(cmp('1.10.0', '1.9.0'), 1);
  });
});

test('fuzz verifyManifest: never throws, true only for the exact signed bytes and the right key', async () => {
  const manifest = manifestFor('2.0.0'); const good = sig.signManifest(manifest, PRIV_PEM);
  assert.equal(sig.verifyManifest(manifest, good, PUB_PEM), true);
  assert.equal(sig.verifyManifest(manifest, good, PUB_RAW), true);
  const other = crypto.generateKeyPairSync('ed25519').publicKey;
  await H.fuzz('verify', (rng) => {
    const choice = rng.int(6);
    const m = choice === 0 ? H.mutateText(rng, manifest) : manifest;
    const s = choice === 1 ? H.mutateText(rng, good) : choice === 2 ? rng.pick([null, undefined, 5, {}, [], '', ' ', 'AAAA', 'a'.repeat(100000), good + good, '\0']) : good;
    const k = choice === 3 ? rng.pick([null, undefined, '', 'x', {}, [], 5, PUB_PEM.slice(0, 60), PUB_RAW.slice(0, 20), H.mutateText(rng, PUB_RAW), other]) : choice === 4 ? other : PUB_PEM;
    const r = H.typedOutcome(() => sig.verifyManifest(m, s, k), () => H.brief([m.slice(0, 30), s, k])).value;
    assert.equal(typeof r, 'boolean');
    const shouldPass = m === manifest && s === good && k === PUB_PEM;
    // base64 decoding is lenient (stray characters are ignored), so the same 64 signature bytes may arrive spelled differently: fine
    const sameSig = typeof s === 'string' && Buffer.from(s, 'base64').equals(Buffer.from(good, 'base64'));
    const sameKey = k === PUB_PEM || (typeof k === 'string' && k.length < 200 && !k.includes('BEGIN') && Buffer.from(k, 'base64').equals(Buffer.from(PUB_RAW, 'base64')));
    if (r) assert.ok(m === manifest && sameSig && sameKey, 'accepted a forged input: ' + H.brief([m !== manifest, sameSig, sameKey, s, k && String(k).slice(0, 40)]));
    if (shouldPass) assert.equal(r, true);
    if (sameSig && m === manifest && sameKey && typeof k === 'string' && k === PUB_RAW) assert.equal(r, true);
  });
});

test('fuzz verifyAnnouncedUpdate (oracle): ok only when signed, same version, strictly newer, every checksum in the signed manifest', async () => {
  await H.fuzz('announced', async (rng) => {
    const V = semver(rng).replace(/\+.*$/, '');
    const cur = rng.bool(0.5) ? semver(rng) : V;
    const shas = [SHA_A, SHA_B];
    const flags = { tamper: rng.bool(0.15), badSig: rng.bool(0.1), otherKey: rng.bool(0.05), verMismatch: rng.bool(0.1), badSha: rng.bool(0.15), noSha: rng.bool(0.05), badCur: rng.bool(0.05) };
    const beta = rng.bool();
    const manifest = manifestFor(V, shas, beta ? 'beta' : 'stable');
    const signature = flags.badSig ? b64(64) : sig.signManifest(manifest, flags.otherKey ? crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) : PRIV_PEM);
    const served = flags.tamper ? manifest.replace(SHA_A, b64(64)) : manifest;
    const info = { version: flags.verMismatch ? semver(rng) : V, files: flags.noSha ? [] : [{ sha512: flags.badSha ? b64(64) : rng.pick(shas), url: 'x.exe' }] };
    const currentVersion = flags.badCur ? rng.pick(H.NASTY_STRINGS.filter((x) => x !== '')) : cur; // '' / missing is a separate known bug
    const urls = [];
    const fetch = async (u) => { urls.push(u); return u.endsWith('.sig') ? signature : served; };
    const r = await H.typedOutcomeAsync(() => sig.verifyAnnouncedUpdate({ info, publicKey: PUB_PEM, currentVersion, owner: 'o', repo: 'r', beta, fetch, platform: rng.pick(['win32', 'darwin', 'linux']) }), () => H.brief(info));
    assert.ok(r.ok, 'verifyAnnouncedUpdate must resolve, not throw');
    const res = r.value;
    assert.ok(typeof res.ok === 'boolean' && (res.ok || (typeof res.reason === 'string' && res.reason.length)), 'untyped result ' + H.brief(res));
    let newer = false; try { newer = sig.compareVersions(V, currentVersion) > 0; } catch { newer = false; }
    const expectOk = !flags.tamper && !flags.badSig && !flags.otherKey && !flags.verMismatch && !flags.badSha && !flags.noSha && newer;
    // verMismatch can still pass if the random second version equals V; the oracle then agrees with the code
    if (!(flags.verMismatch && info.version === V)) assert.equal(res.ok, expectOk, `expected ${expectOk}, got ${H.brief(res)} for ${H.brief({ V, cur: currentVersion, flags })}`);
    for (const u of urls) assert.ok(u.startsWith('https://github.com/o/r/releases/download/v'), 'fetched an unexpected url ' + u);
    if (res.ok) { assert.equal(res.version, V); assert.ok(newer, 'accepted a downgrade or replay'); }
  }, { maxCaseMs: 100 });
});

test('fuzz fetchText host allowlist: only https github.com / githubusercontent.com hosts are ever contacted', async () => {
  const https = require('node:https');
  const real = https.get; const contacted = [];
  https.get = (u) => { contacted.push(new URL(u).hostname); const e = new EventEmitter(); e.on = () => e; setImmediate(() => {}); throw new Error('stub: no network'); };
  try {
    await H.fuzz('fetch-host', async (rng) => {
      const base = rng.pick(['https://github.com/o/r/releases/download/v1/latest.yml', 'https://objects.githubusercontent.com/x', 'https://evil.example/github.com', 'https://github.com.evil.example/x', 'https://evilgithub.com/x', 'http://github.com/x', 'https://github.com@evil.example/x', 'https://GITHUB.COM/x', 'https://github.com:444/x', 'ftp://github.com/x', 'https://127.0.0.1/x', 'file:///etc/passwd', 'https://[::1]/x', 'https://github.com\\@evil.example/x', 'https://github.com%2eevil.example/x']);
      const url = rng.bool(0.5) ? base : H.mutateText(rng, base);
      contacted.length = 0;
      const r = await sig.fetchText(url).then((v) => ({ ok: true, value: v }), (e) => ({ ok: false, err: e }));
      if (!r.ok) assert.ok(r.err instanceof Error && (!(r.err instanceof TypeError) || r.err.code === 'ERR_INVALID_URL'), 'untyped: ' + r.err);
      for (const host of contacted) assert.match(host, /(^|\.)(github\.com|githubusercontent\.com)$/, 'contacted ' + host + ' for ' + url);
      if (!r.ok && contacted.length === 0) assert.ok(r.err instanceof Error);
    }, { maxCaseMs: 100 });
  } finally { https.get = real; }
});

test('fuzz updater settings file + options: damaged files and bad keys never crash startup; refusing is a typed Error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fz-upd-'));
  const au = () => { const e = new EventEmitter(); e.checkForUpdates = async () => {}; e.downloadUpdate = async () => {}; return e; };
  try {
    const file = path.join(dir, 'settings.json');
    await H.fuzz('updater-settings', (rng) => {
      const text = rng.pick(['{"beta":true}', '{"beta":false}', '', 'null', '[]', '{', '{"beta":"yes"}', H.mutateText(rng, '{"beta":true}'), JSON.stringify(H.mutateJson(rng, { beta: true }))]);
      fs.writeFileSync(file, text);
      const u = H.typedOutcome(() => createUpdater({ publicKey: PUB_PEM, owner: 'o', repo: 'r', settingsFile: file, autoUpdater: au(), currentVersion: '1.0.0' }), () => H.brief(text)).value;
      assert.ok(['stable', 'beta'].includes(u.getChannel()));
      const key = rng.pick([undefined, null, '', 'x', '   ', 5, {}, PUB_RAW.slice(0, 40), H.mutateText(rng, PUB_PEM), H.mutateText(rng, PUB_RAW)]);
      const r = H.typedOutcome(() => createUpdater({ publicKey: key, owner: 'o', repo: 'r', autoUpdater: au() }), () => H.brief(key));
      if (!r.ok) assert.ok(r.err instanceof Error);
      else assert.ok(key === PUB_RAW || key === PUB_PEM || (typeof key === 'string' && key.trim().length > 0), 'accepted a bad update key: ' + H.brief(key));
    }, { maxCaseMs: 100 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('fuzz file logger: odd arguments never throw; the log stays bounded across many writes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fz-log-'));
  try {
    const file = path.join(dir, 'u.log'); const log = createFileLogger(file, { maxBytes: 4096 });
    const circ = {}; circ.self = circ;
    await H.fuzz('logger', (rng) => {
      const arg = rng.pick([circ, null, undefined, 5n, Symbol('s'), new Error('boom'), 'x'.repeat(rng.pick([10, 500, 3000])), { a: 'b'.repeat(200) }, () => 1, rng.nasty()]);
      H.typedOutcome(() => log[rng.pick(['info', 'warn', 'error', 'debug'])](arg, rng.nasty()), () => 'logging must never throw');
    }, { maxCaseMs: 100 });
    const total = fs.readdirSync(dir).reduce((a, f) => a + fs.statSync(path.join(dir, f)).size, 0);
    assert.ok(total < 4096 * 2 + 70000 * 4, 'log grew without bound: ' + total);
    assert.ok(fs.readdirSync(dir).length <= 2, 'more than the log and one rotated copy: ' + fs.readdirSync(dir));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- known bugs ----------
test('updater/signature.js:39 parseManifest regex is cubic on blank lines (^\\s*-?\\s*sha512 spans newlines): 1500 empty lines take seconds, a 256 KB manifest never returns', () => {
  const t0 = Date.now();
  sig.parseManifest('version: 1.0.0\n' + '\n'.repeat(1500));
  assert.ok(Date.now() - t0 < 100, 'took ' + (Date.now() - t0) + ' ms');
});
test('updater/signature.js:90 verifyAnnouncedUpdate puts info.version (from the unsigned latest.yml) into the manifest URL unescaped: "../" segments redirect the fetch to another repo path', async () => {
  const urls = [];
  await sig.verifyAnnouncedUpdate({ info: { version: '1.0.0/../../../../other/repo/releases/download/v9', files: [{ sha512: SHA_A }] }, publicKey: PUB_PEM, currentVersion: '0.1.0', owner: 'o', repo: 'r', fetch: async (u) => { urls.push(u); return ''; } });
  assert.ok(urls.every((u) => !/\.\.|[?#\\]/.test(u)), 'fetched ' + urls[0]);
});
test('updater/signature.js:45 compareVersions parses numeric parts with + (float): versions above 2^53 compare equal, so a "newer" 9007199254740993.0.0 is treated as a replay (and 1.0.0-<huge> pre-release ids tie)', () => {
  assert.equal(sig.compareVersions('9007199254740993.0.0', '9007199254740992.0.0'), 1);
});
test('updater/logger.js:24 file logger has no per-line cap: one 5 MB message makes the log 5 MB (rotation only checks size BEFORE the append)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fz-log2-'));
  try {
    const f = path.join(dir, 'u.log'); const log = createFileLogger(f, { maxBytes: 4096 });
    log.error('x'.repeat(5 * 1024 * 1024));
    assert.ok(fs.statSync(f).size < 64 * 1024, 'log is ' + fs.statSync(f).size + ' bytes');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('updater/signature.js:95 verifyAnnouncedUpdate skips the downgrade/replay check when currentVersion is empty or missing (fail-open): a signed old release is accepted', async () => {
  const manifest = manifestFor('1.0.0'); const signature = sig.signManifest(manifest, PRIV_PEM);
  const fetch = async (u) => (u.endsWith('.sig') ? signature : manifest);
  for (const currentVersion of ['', undefined, null]) {
    const r = await sig.verifyAnnouncedUpdate({ info: { version: '1.0.0', files: [{ sha512: SHA_A }] }, publicKey: PUB_PEM, currentVersion, owner: 'o', repo: 'r', fetch });
    assert.equal(r.ok, false, 'accepted an update with currentVersion=' + H.brief(currentVersion));
  }
});
