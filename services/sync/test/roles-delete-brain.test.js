// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSyncService } = require('..');
const { Store } = require('../store');
const { Tombstones, TTL_MS } = require('../tombstones');
const { mergeMemory } = require('../memory-merge');
const { createMockProvider } = require('../brain');
const keychain = require('../keychain');
const roles = require('../roles');

function device(name, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hari-rdb-${name}-`));
  const notesDir = path.join(dir, 'notes'); fs.mkdirSync(notesDir);
  const memoryPath = path.join(dir, 'memory.md');
  const svc = createSyncService({ dataDir: path.join(dir, 'data'), deviceName: name, memoryPath, notesDir, host: '127.0.0.1', enabled: true, ...extra });
  return { svc, dir, notesDir, memoryPath };
}
// A listens, B pairs into A (so B is the newcomer).
async function pair(A, B) {
  await A.svc.start();
  let setCode; const codeP = new Promise((r) => (setCode = r));
  A.svc.openPairing({ onCode: setCode, approve: async () => true });
  await B.svc.pairWith({ host: '127.0.0.1', port: A.svc.port, promptCode: () => codeP });
}
const syncBA = (A, B) => B.svc.syncWith(A.svc.deviceId);
const note = (d, rel, text, mtimeMs) => {
  const abs = path.join(d.notesDir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  if (mtimeMs) fs.utimesSync(abs, new Date(mtimeMs), new Date(mtimeMs));
};
const has = (d, rel) => fs.existsSync(path.join(d.notesDir, ...rel.split('/')));
const mem = (...facts) => facts.map(([f, date]) => `- ${f} (source: owner, date: ${date})`).join('\n') + '\n';
const stop = async (...ds) => { for (const d of ds) await d.svc.stop(); };

// ---------- roles ----------
test('first device is hub, a newly paired device joins as satellite, roles are exchanged', async () => {
  const A = device('A'); const B = device('B');
  assert.equal(A.svc.role, 'hub'); assert.equal(B.svc.role, 'hub'); // each works alone as a hub
  await pair(A, B);
  assert.equal(A.svc.role, 'hub'); assert.equal(B.svc.role, 'satellite');
  assert.equal(A.svc.listPeers()[0].role, 'satellite');
  assert.equal(B.svc.listPeers()[0].role, 'hub');
  await stop(A);
});

test('settings override auto; configured hub name (Hari\'s Mac) stays hub even when it joins', async () => {
  const A = device('A'); const M = device('Hari-MacBook', { hubNames: ['macbook'] });
  await pair(A, M);
  assert.equal(M.svc.role, 'hub');
  assert.equal(M.svc.hubConflict, true);
  assert.equal(M.svc.setRole('satellite'), 'satellite');
  assert.equal(M.svc.hubConflict, false);
  assert.throws(() => M.svc.setRole('boss'), /bad_role/);
  M.svc.setRole('auto');
  assert.equal(M.svc.role, 'hub');
  await stop(A);
});

test('satellite to satellite never exchanges sensitive data; settings still can', async () => {
  const H = device('H'); const S1 = device('S1'); const S2 = device('S2');
  await pair(H, S1); await pair(S1, S2);
  assert.equal(S2.svc.role, 'satellite');
  fs.writeFileSync(S1.memoryPath, mem(['likes tea', '2026-11-01']));
  note(S1, 'a.md', 'secret plans');
  await S2.svc.syncWith(S1.svc.deviceId);
  assert.equal(fs.existsSync(S2.memoryPath), false);
  assert.equal(has(S2, 'a.md'), false);
  await stop(H, S1);
});

test('satellite cache policy: a satellite that does not cache notes never receives them', async () => {
  const H = device('H'); const S = device('S', { cache: { memory: true, notes: false } });
  await pair(H, S);
  note(H, 'n.md', 'hub note'); fs.writeFileSync(H.memoryPath, mem(['fact one', '2026-11-01']));
  await syncBA(H, S);
  assert.equal(has(S, 'n.md'), false);
  assert.match(fs.readFileSync(S.memoryPath, 'utf8'), /fact one/);
  await stop(H);
});

test('capability list: missing parts become "add this" cards, a hub with a model offers the home brain', async () => {
  const c = roles.describeCapabilities({ role: 'hub', have: { tailscale: false, model: false, voice: undefined, peers: false }, peers: [] });
  assert.deepEqual(c.missing.map((m) => m.id), ['tailscale', 'model', 'peers']); // voice unknown: no card
  assert.ok(c.missing.every((m) => m.title && m.action));
  const d = roles.describeCapabilities({ role: 'satellite', have: { tailscale: true, model: false, peers: true },
    peers: [{ name: 'Mac', role: 'hub', capabilities: ['model'] }] });
  assert.ok(d.have.includes('home-brain')); assert.equal(d.missing.length, 0);
  const e = roles.describeCapabilities({ role: 'satellite', have: { tailscale: true, model: true, peers: false }, peers: [] });
  assert.ok(e.missing.some((m) => m.id === 'hub'));
  // service wiring: probes feed the list; the advertised caps reach the peer
  const H = device('H', { provider: createMockProvider(), probes: { voice: () => false } });
  const cap = await H.svc.capabilities();
  assert.ok(cap.missing.some((m) => m.id === 'voice'));
  assert.ok(cap.have.includes('model'));
  const S = device('S'); await pair(H, S); await syncBA(H, S);
  assert.deepEqual(S.svc.listPeers()[0].capabilities, ['model']);
  await stop(H);
});

// ---------- unpair wipes the satellite ----------
test('hub unpairs a satellite: remote wipe deletes its cache; satellite is no longer paired', async () => {
  const H = device('H'); const S = device('S');
  await pair(H, S);
  fs.writeFileSync(H.memoryPath, mem(['fact one', '2026-11-01'])); note(H, 'a.md', 'hello');
  await syncBA(H, S);
  assert.equal(has(S, 'a.md'), true);
  await S.svc.start();
  H.svc.store.touchPeer(S.svc.deviceId, { host: '127.0.0.1', port: S.svc.port });
  const r = H.svc.unpair(S.svc.deviceId);
  assert.equal(r.wipe, 'queued');
  assert.equal(H.svc.listPeers().length, 0);
  await r.done;
  assert.equal(has(S, 'a.md'), false);
  assert.equal(fs.existsSync(S.memoryPath), false);
  assert.equal(S.svc.listPeers().length, 0);
  assert.equal(H.svc.store.pending().length, 0); // delivered
  assert.equal(has(H, 'a.md'), true);            // the hub keeps its data
  await stop(H, S);
});

test('wipe queued while the satellite is offline is delivered when it next connects', async () => {
  const H = device('H'); const S = device('S');
  await pair(H, S);
  note(H, 'a.md', 'hello'); await syncBA(H, S);
  const r = H.svc.unpair(S.svc.deviceId); // satellite address unknown: stays queued
  assert.equal(r.wipe, 'queued'); await r.done;
  assert.equal(H.svc.store.pending().length, 1);
  const res = await syncBA(H, S); // satellite calls the hub; the hub answers with the wipe
  assert.equal(res.ended, 'wipe');
  assert.equal(has(S, 'a.md'), false);
  assert.equal(S.svc.listPeers().length, 0);
  for (let i = 0; i < 50 && H.svc.store.pending().length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(H.svc.store.pending().length, 0);
  await stop(H);
});

test('a satellite unpairing from its hub wipes its own cache; a satellite cannot wipe a hub', async () => {
  const H = device('H'); const S = device('S');
  await pair(H, S);
  note(H, 'a.md', 'hello'); fs.writeFileSync(H.memoryPath, mem(['fact one', '2026-11-01']));
  await syncBA(H, S);
  assert.equal(has(S, 'a.md'), true);
  const r = S.svc.unpair(H.svc.deviceId);
  assert.equal(r.wipe, 'local');
  assert.equal(has(S, 'a.md'), false); assert.equal(fs.existsSync(S.memoryPath), false);
  await r.done;
  assert.equal(has(H, 'a.md'), true);
  // hub refuses a wipe request from a satellite
  const H2 = device('H2'); const S2 = device('S2'); await pair(H2, S2);
  note(H2, 'k.md', 'keep'); await syncBA(H2, S2);
  S2.svc.store.setPending(H2.svc.deviceId, 'wipe');
  S2.svc.store.touchPeer(H2.svc.deviceId, { role: 'satellite' });
  await S2.svc.flushPendingWipes();
  assert.equal(has(H2, 'k.md'), true);
  await stop(H, H2);
});

// ---------- delete propagation ----------
test('deleted note does not come back; it goes to Trash on the other device and can be restored', async () => {
  const H = device('H'); const S = device('S');
  await pair(H, S);
  note(H, 'a.md', 'one'); note(H, 'dir/b.md', 'two');
  await syncBA(H, S);
  assert.equal(has(S, 'a.md'), true);
  fs.rmSync(path.join(H.notesDir, 'a.md')); // hub deletes directly on disk
  await syncBA(H, S); // hub notices (seen state), satellite trashes
  assert.equal(has(S, 'a.md'), false);
  assert.equal(has(H, 'a.md'), false);
  await syncBA(H, S); await syncBA(H, S);
  assert.equal(has(S, 'a.md'), false); assert.equal(has(H, 'a.md'), false); // stays deleted
  assert.equal(has(S, 'dir/b.md'), true);
  const trash = S.svc.listTrash().filter((t) => t.kind === 'note');
  assert.equal(trash.length, 1); assert.equal(trash[0].path, 'a.md');
  assert.equal(fs.readFileSync(path.join(S.dir, 'data', 'sync', 'trash', 'notes', String(trash[0].deletedAt), 'a.md'), 'utf8'), 'one');
  // restore on the satellite brings it back everywhere
  S.svc.restoreNote('a.md', trash[0].deletedAt);
  await syncBA(H, S);
  assert.equal(fs.readFileSync(path.join(H.notesDir, 'a.md'), 'utf8'), 'one');
  assert.equal(has(S, 'a.md'), true);
  await stop(H);
});

test('delete via deleteNote on the satellite reaches the hub; an edit made after the delete wins', async () => {
  const H = device('H'); const S = device('S');
  await pair(H, S);
  note(H, 'a.md', 'one'); note(H, 'b.md', 'bee'); await syncBA(H, S);
  assert.equal(S.svc.deleteNote('a.md'), true);
  assert.equal(S.svc.deleteNote('../x.md'), false);
  S.svc.deleteNote('b.md');
  note(H, 'b.md', 'bee edited later', Date.now() + 5000); // hub edits b after the delete
  await syncBA(H, S);
  assert.equal(has(H, 'a.md'), false);
  assert.equal(fs.readFileSync(path.join(H.notesDir, 'b.md'), 'utf8'), 'bee edited later');
  assert.equal(fs.readFileSync(path.join(S.notesDir, 'b.md'), 'utf8'), 'bee edited later');
  await stop(H);
});

test('deleted memory fact stays deleted, lands in Trash, and can be restored', async () => {
  const H = device('H'); const S = device('S');
  await pair(H, S);
  fs.writeFileSync(H.memoryPath, mem(['likes tea', '2026-11-01'], ['lives in Leeds', '2026-11-02']));
  await syncBA(H, S);
  assert.match(fs.readFileSync(S.memoryPath, 'utf8'), /likes tea/);
  assert.equal(S.svc.deleteMemoryFact('Likes  tea'), true);
  assert.doesNotMatch(fs.readFileSync(S.memoryPath, 'utf8'), /likes tea/);
  await syncBA(H, S); await syncBA(H, S);
  for (const d of [H, S]) {
    const t = fs.readFileSync(d.memoryPath, 'utf8');
    assert.doesNotMatch(t, /likes tea/); assert.match(t, /lives in Leeds/);
  }
  assert.equal(H.svc.listTrash().some((t) => t.kind === 'memory' && t.fact === 'likes tea'), true);
  assert.equal(S.svc.restoreMemoryFact('likes tea'), true);
  await syncBA(H, S);
  assert.match(fs.readFileSync(H.memoryPath, 'utf8'), /likes tea/);
  assert.match(fs.readFileSync(S.memoryPath, 'utf8'), /likes tea/);
  await stop(H);
});

test('tombstones: memory merge honours them, a later-dated re-add wins, and they expire after 90 days', () => {
  const key = 'likes tea';
  const tombs = { [key]: { d: Date.parse('2026-11-10T12:00:00Z'), r: 0 } };
  assert.doesNotMatch(mergeMemory(mem(['likes tea', '2026-11-01']), mem(['likes tea', '2026-11-05']), tombs), /likes tea/);
  assert.match(mergeMemory('', mem(['likes tea', '2026-11-12']), tombs), /likes tea/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-tomb-'));
  let clock = Date.now();
  const t = new Tombstones(dir, () => clock);
  t.markNoteDeleted('a.md', ''); t.markFactDeleted('x'); t.save();
  clock += TTL_MS - 1000;
  assert.ok(t.activeNote('a.md')); t.prune(); assert.ok(t.activeFact('x'));
  clock += 2000; t.prune();
  assert.equal(t.activeNote('a.md'), null); assert.equal(t.activeFact('x'), null);
  assert.deepEqual(t.exportTombs(), { notes: {}, memory: {} });
  // hostile tombstones from a peer are ignored
  t.mergeIn({ notes: { '../evil.md': { d: 1, r: 0 }, 'ok.md': { d: 'x' } }, memory: { '': { d: 1 } } });
  assert.deepEqual(t.exportTombs(), { notes: {}, memory: {} });
});

// ---------- home brain ----------
test('home brain streams tokens from a paired device; refused in Game Mode, app closed, or without a model', async () => {
  let game = false; let open = true;
  const H = device('H', { provider: createMockProvider({ reply: () => 'one two three four' }), gameMode: () => game, appOpen: () => open });
  const S = device('S');
  await pair(H, S);
  const got = [];
  const res = await S.svc.askHomeBrain(H.svc.deviceId, [{ role: 'user', content: 'hi' }], (t) => got.push(t));
  assert.equal(res.text, 'one two three four'); assert.equal(got.length, 4); assert.equal(res.tokens, 4);
  game = true;
  await assert.rejects(S.svc.askHomeBrain(H.svc.deviceId, [{ role: 'user', content: 'hi' }]), /brain_refused:game_mode/);
  game = false; open = false;
  await assert.rejects(S.svc.askHomeBrain(H.svc.deviceId, [{ role: 'user', content: 'hi' }]), /brain_refused:app_closed/);
  open = true;
  await assert.rejects(S.svc.askHomeBrain(H.svc.deviceId, [{ role: 'bogus', content: 'hi' }]), /brain_refused:bad_request/);
  const N = device('N'); await pair(N, S);
  await assert.rejects(S.svc.askHomeBrain(N.svc.deviceId, [{ role: 'user', content: 'hi' }]), /brain_refused:no_model/);
  await stop(H, N);
});

test('home brain is for paired devices only', async () => {
  const H = device('H', { provider: createMockProvider() }); const X = device('X');
  await H.svc.start();
  const peer = { id: 'a'.repeat(32), pairKey: Buffer.alloc(32, 1).toString('base64'), host: '127.0.0.1', port: H.svc.port };
  X.svc.store.addPeer({ ...peer, name: 'H' });
  await assert.rejects(X.svc.askHomeBrain(peer.id, [{ role: 'user', content: 'hi' }]));
  await H.svc.stop();
});

// ---------- keychain ----------
function fakeKeychain() {
  const m = new Map();
  return { name: 'fake', available: () => true, get: (a) => (m.has(a) ? m.get(a) : null), set: (a, s) => m.set(a, s), delete: (a) => m.delete(a), m };
}

test('pair keys go to the keychain adapter, not peers.json, and are removed on unpair', async () => {
  const kc = fakeKeychain();
  const H = device('H'); const S = device('S', { keychain: kc });
  await pair(H, S);
  assert.equal(S.svc.keyStorage, 'fake');
  assert.equal(kc.m.size, 1);
  const raw = fs.readFileSync(path.join(S.dir, 'data', 'sync', 'peers.json'), 'utf8');
  assert.ok(!raw.includes(kc.m.values().next().value));
  const res = await syncBA(H, S); assert.ok(res);
  await S.svc.unpair(H.svc.deviceId).done;
  assert.equal(kc.m.size, 0);
  assert.equal(H.svc.listPeers().length, 0); // the hub was told
  await stop(H);
});

test('keychain failure falls back to the owner-only file, and file keys migrate into a keychain later', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-kc-'));
  const broken = { name: 'broken', available: () => true, get: () => { throw new Error('x'); }, set: () => { throw new Error('x'); }, delete: () => {} };
  const s1 = new Store(dir, 'D', { keychain: broken });
  const id = 'b'.repeat(32);
  s1.addPeer({ id, name: 'P', pairKey: 'KEY1', pairedAt: 'now' });
  assert.equal(s1.getPeer(id).pairKey, 'KEY1');
  const kc = fakeKeychain();
  const s2 = new Store(dir, 'D', { keychain: kc });
  assert.equal(kc.m.get(`pair:${id}`), 'KEY1');
  assert.equal(s2.getPeer(id).pairKey, 'KEY1');
  assert.ok(!fs.readFileSync(path.join(dir, 'sync', 'peers.json'), 'utf8').includes('KEY1'));
});

test('macOS adapter drives the `security` CLI; chooseKeychain picks by platform', () => {
  const calls = [];
  const exec = (cmd, args) => { calls.push([cmd, ...args]); return args[0] === 'find-generic-password' ? 'sekret\n' : ''; };
  const mac = keychain.macKeychain({ exec, platform: 'darwin' });
  mac.set('pair:x', 'sekret');
  assert.equal(mac.get('pair:x'), 'sekret');
  mac.delete('pair:x');
  assert.deepEqual(calls.map((c) => c[1]), ['add-generic-password', 'find-generic-password', 'delete-generic-password']);
  assert.equal(keychain.chooseKeychain({ dir: os.tmpdir(), platform: 'darwin', exec }).name, 'macos-keychain');
  assert.equal(keychain.chooseKeychain({ dir: os.tmpdir(), platform: 'linux' }), null);
  const ss = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().slice(4) };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-ss-'));
  const e = keychain.chooseKeychain({ dir, platform: 'win32', safeStorage: ss });
  assert.equal(e.name, 'electron-safestorage');
  e.set('a', 'v'); assert.equal(e.get('a'), 'v');
  assert.ok(!fs.readdirSync(dir).some((f) => fs.readFileSync(path.join(dir, f), 'utf8') === 'v'));
});

test('Windows DPAPI adapter round-trips through PowerShell and stores only ciphertext', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-dpapi-'));
  const kc = keychain.chooseKeychain({ dir });
  assert.equal(kc.name, 'windows-dpapi');
  kc.set('pair:test', 'correct horse battery staple');
  assert.equal(kc.get('pair:test'), 'correct horse battery staple');
  for (const f of fs.readdirSync(dir)) assert.ok(!fs.readFileSync(path.join(dir, f), 'utf8').includes('correct horse'));
  kc.delete('pair:test'); assert.equal(kc.get('pair:test'), null);
});
