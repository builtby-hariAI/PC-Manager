// Built by Hari - MIT License
'use strict';
// HariAI device sync: opt-in (off by default), LAN/Tailscale only, end-to-end encrypted, no cloud.
// Syncs memory.md, the notes folder and an allowlist of settings. Never logs, actions.log,
// tokens or models (there is simply no code path that reads them).
// Device roles: the hub holds the sensitive data and serves the home brain; satellites cache what
// they need and are wiped when unpaired. Deletes travel as tombstones (90 days, items go to Trash).
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const C = require('./crypto');
const { Store } = require('./store');
const { mergeMemoryDetailed, factKey } = require('./memory-merge');
const { Tombstones } = require('./tombstones');
const roles = require('./roles');
const brain = require('./brain');
const { chooseKeychain } = require('./keychain');
const notesSync = require('./notes-sync');
const { DEFAULT_ALLOWLIST, filterOut, mergeSettings } = require('./settings-sync');
const { readMemoryFile, parseMemory } = require('../local-api/memory');
const { safeRelPath, resolveNote, listNotes } = require('../local-api/notes');
const discovery = require('./discovery');
const ts = require('./tailscale');

const DEFAULT_PORT = 47821;
const MAX_MEMORY = 1024 * 1024;
const MAX_WANTS = 5000;
const b64 = (b) => b.toString('base64');
const unb64 = (s, len) => {
  const b = Buffer.from(String(s), 'base64');
  if (len && b.length !== len) throw new Error('bad field length');
  return b;
};
const isId = (s) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
const cleanCaps = (c) => (Array.isArray(c) ? c.filter((x) => typeof x === 'string' && /^[a-z-]{1,20}$/.test(x)).slice(0, 20) : []);
const cleanName = (s) => String(s || 'device').replace(/[^\w .-]/g, '').slice(0, 40) || 'device';

function createSyncService(opts) {
  // transport: 'tailscale' (default; listener bound ONLY to this device's Tailscale IP),
  // 'lan' (opt-in fallback for friends without Tailscale; binds all interfaces, pair with care),
  // or an explicit `host` (tests / manual). LAN discovery beacons are off unless lanDiscovery is true.
  const { dataDir, deviceName, memoryPath, notesDir, host: explicitHost, transport = 'tailscale',
    lanDiscovery = false, tailscale = {}, createServer = (h) => net.createServer(h), enabled = false,
    port = explicitHost || transport === 'lan' ? 0 : DEFAULT_PORT,
    settings = { allowlist: DEFAULT_ALLOWLIST, get: () => ({}), apply: () => {} },
    // keychain: 'auto' (OS keychain/DPAPI, file fallback), an adapter object, or null (owner-only file).
    keychain = null, safeStorage = null,
    hubNames = [],                           // device names that always default to hub (e.g. Hari's Mac)
    cache = { memory: true, notes: true },   // what a satellite keeps; a hub keeps everything
    provider = null,                         // model provider for the home brain (see brain.js)
    appOpen = () => true, gameMode = () => false, // the host app reports these
    probes = {},                             // { model(), voice() } -> true/false/undefined, for capability cards
    onWipe = () => {}, now = Date.now } = opts;
  const allowlist = settings.allowlist || DEFAULT_ALLOWLIST;
  const kc = keychain === 'auto' ? chooseKeychain({ dir: path.join(dataDir, 'sync', 'keys'), safeStorage }) : keychain;
  const store = new Store(dataDir, deviceName, { keychain: kc });
  const tombs = new Tombstones(store.dir, now);
  let brainBusy = false;
  let flushing = null;
  let isEnabled = enabled;
  let boundTailscale = false;
  let server = null;
  let pairing = null; // {onCode, approve, timeoutMs}
  let active = 0;

  const requireEnabled = () => { if (!isEnabled) throw new Error('sync_disabled'); };

  // ---------- roles ----------
  const roleFromName = () => (roles.effectiveRole({ setting: 'auto', auto: 'satellite' }, store.self.name, hubNames) === 'hub' ? 'hub' : null);
  const role = () => roles.effectiveRole(store.data.role, store.self.name, hubNames);
  const advertisedCaps = () => {
    const c = [];
    if (provider || (probes.model && probes.model() === true)) c.push('model');
    if (probes.voice && probes.voice() === true) c.push('voice');
    return c;
  };
  function notePeerInfo(peerId, r, caps) {
    const patch = { caps: cleanCaps(caps) };
    if (roles.ROLES.includes(r)) patch.role = r;
    store.touchPeer(peerId, patch);
  }
  // Which sensitive categories this device exchanges with a peer in this session.
  function plan(peerRole, peerSens) {
    const me = role();
    const sens = roles.sensitiveAllowed(me, peerRole) && peerSens !== false;
    return { sens, useMem: sens && (me === 'hub' || cache.memory !== false), useNotes: sens && (me === 'hub' || cache.notes !== false) };
  }
  // A satellite's cache is only a copy: unpairing from the hub (or a remote wipe from it) deletes it.
  function wipeLocal() {
    try { fs.rmSync(memoryPath, { force: true }); fs.rmSync(memoryPath + '.bak', { force: true }); } catch { /* best effort */ }
    for (const n of listNotes(notesDir)) { try { fs.rmSync(path.join(notesDir, ...n.path.split('/')), { force: true }); } catch { /* best effort */ } }
    fs.rmSync(tombs.trashDir, { recursive: true, force: true });
    tombs.s = { notes: {}, memory: {}, seenNotes: {}, seenFacts: [], trashFacts: [] };
    tombs.save();
    try { onWipe(); } catch { /* host hook */ }
  }

  // ---------- deletes: tombstones + Trash ----------
  const factKeys = (text) => parseMemory(text).entries.map(factKey);
  function detectLocalDeletes() {
    const cur = notesSync.buildManifest(notesDir);
    for (const [p, h] of Object.entries(tombs.s.seenNotes)) if (!cur[p] && !tombs.activeNote(p)) tombs.markNoteDeleted(p, h);
    const keys = new Set(factKeys(readMemory()));
    for (const k of tombs.s.seenFacts) if (!keys.has(k) && !tombs.activeFact(k)) tombs.markFactDeleted(k);
  }
  // Files with an active tombstone go to Trash; a file edited after the delete wins and revokes it.
  function applyNoteTombs() {
    for (const [p, T] of Object.entries(tombs.s.notes)) {
      if (!tombs.activeNote(p)) continue;
      const abs = resolveNote(notesDir, p);
      if (!abs) continue;
      if (notesSync.sha(fs.readFileSync(abs)) === T.h || Math.floor(fs.statSync(abs).mtimeMs) <= T.d) tombs.trashNote(notesDir, p);
      else tombs.revoke('notes', p);
    }
  }
  // Drop manifest entries the peer still has but we know were deleted; a newer remote edit revokes the delete.
  function reconcileRemote(remote) {
    for (const [p, R] of Object.entries(remote)) {
      const T = tombs.activeNote(p);
      if (!T) continue;
      if (R.h === T.h || R.m <= T.d) delete remote[p];
      else tombs.revoke('notes', p);
    }
    return remote;
  }
  function mergeMem(localText, remoteText) {
    const r = mergeMemoryDetailed(localText, remoteText, tombs.s.memory);
    const had = new Set(factKeys(localText));
    for (const e of r.removed) if (had.has(factKey(e))) tombs.trashFact(e);
    for (const k of r.revived) tombs.revoke('memory', k);
    return r.text;
  }

  // ---------- local state helpers ----------
  const readMemory = () => readMemoryFile(memoryPath);
  function writeMemory(text) {
    const cur = readMemory();
    if (text === cur) return false;
    if (cur) fs.copyFileSync(memoryPath, memoryPath + '.bak');
    fs.writeFileSync(memoryPath, text, 'utf8');
    return true;
  }
  const localSettings = () => filterOut(settings.get(), allowlist);
  function applySettingsFrom(remote) {
    const patch = mergeSettings(settings.get(), remote, allowlist);
    if (Object.keys(patch).length) settings.apply(patch);
    return Object.keys(patch).length;
  }
  // Snapshot the requested files before anything is applied, so a conflict never makes us
  // send back content we just received.
  function snapshotFiles(paths) {
    const out = [];
    for (const p of (paths || []).slice(0, MAX_WANTS)) {
      if (!safeRelPath(p)) continue;
      const abs = resolveNote(notesDir, p);
      if (!abs) continue;
      out.push({ t: 'file', path: p, m: Math.floor(fs.statSync(abs).mtimeMs), data: b64(fs.readFileSync(abs)) });
    }
    return out;
  }
  async function sendSnapshot(ch, files) {
    for (const f of files) await ch.send(f);
    await ch.send({ t: 'end' });
  }
  async function receiveFiles(ch, remote, local, base, peerName, summary) {
    for (;;) {
      const m = await ch.recv(30000);
      if (m.t === 'end') return;
      if (m.t !== 'file' || !remote[m.path]) throw new Error('unexpected message');
      const res = notesSync.applyFile(notesDir, m.path, Buffer.from(m.data, 'base64'), remote[m.path], local, base,
        { local: store.self.name, remote: peerName });
      if (res === 'updated') summary.notesUpdated++;
      else if (res === 'conflict') summary.conflicts++;
    }
  }
  function finishBase(peerId, p) {
    if (p.useNotes) {
      const base = {}; const seen = {};
      for (const [rel, v] of Object.entries(notesSync.buildManifest(notesDir))) { base[rel] = v.h; seen[rel] = v.h; }
      store.setBase(peerId, base);
      tombs.s.seenNotes = seen;
    }
    if (p.useMem) tombs.s.seenFacts = factKeys(readMemory());
    tombs.save();
    store.touchPeer(peerId, { lastSync: new Date().toISOString() });
  }

  // ---------- sync protocol (runs inside an authenticated SecureChannel) ----------
  const newSummary = () => ({ memoryChanged: false, notesUpdated: 0, conflicts: 0, settingsApplied: 0 });

  async function runInitiator(ch, peer) {
    const summary = newSummary();
    const mine = plan(peer.role, undefined);
    if (mine.sens) detectLocalDeletes();
    const localMem = readMemory();
    const local = notesSync.buildManifest(notesDir);
    await ch.send({ t: 'offer', role: role(), caps: advertisedCaps(), sens: mine.sens, settings: localSettings(),
      memory: mine.sens ? localMem : '', manifest: mine.sens ? local : {}, tombs: mine.sens ? tombs.exportTombs() : {} });
    const r = await ch.recv(30000);
    if (r.t === 'wipe' || r.t === 'unpair') { await applyControl(ch, peer, r.t); return { ...summary, ended: r.t }; }
    if (r.t !== 'reply' || typeof r.memory !== 'string' || r.memory.length > MAX_MEMORY) throw new Error('bad reply');
    notePeerInfo(peer.id, r.role, r.caps);
    const p = plan(roles.ROLES.includes(r.role) ? r.role : peer.role, r.sens);
    summary.settingsApplied = applySettingsFrom(r.settings);
    if (p.sens) tombs.mergeIn(r.tombs);
    if (p.useNotes) applyNoteTombs();
    if (p.useMem) summary.memoryChanged = writeMemory(mergeMem(localMem, r.memory));
    const localNow = p.useNotes ? notesSync.buildManifest(notesDir) : {};
    const remote = p.useNotes ? reconcileRemote(notesSync.cleanManifest(r.manifest)) : {};
    const base = store.getBase(peer.id);
    await ch.send({ t: 'want', paths: p.useNotes ? notesSync.planWants(localNow, remote, base) : [] });
    await sendSnapshot(ch, snapshotFiles(r.want));
    await receiveFiles(ch, remote, localNow, base, peer.name, summary);
    finishBase(peer.id, p);
    return summary;
  }

  async function runResponder(ch, peer, o) {
    const summary = newSummary();
    if (typeof o.memory !== 'string' || o.memory.length > MAX_MEMORY) throw new Error('bad offer');
    notePeerInfo(peer.id, o.role, o.caps);
    const p = plan(roles.ROLES.includes(o.role) ? o.role : peer.role, o.sens);
    if (p.sens) detectLocalDeletes();
    const mySettings = localSettings();
    summary.settingsApplied = applySettingsFrom(o.settings);
    if (p.sens) tombs.mergeIn(o.tombs);
    if (p.useNotes) applyNoteTombs();
    let merged = '';
    if (p.useMem) { merged = mergeMem(readMemory(), o.memory); summary.memoryChanged = writeMemory(merged); }
    const remote = p.useNotes ? reconcileRemote(notesSync.cleanManifest(o.manifest)) : {};
    const local = p.useNotes ? notesSync.buildManifest(notesDir) : {};
    const base = store.getBase(peer.id);
    await ch.send({ t: 'reply', role: role(), caps: advertisedCaps(), sens: p.sens, memory: merged, manifest: local, settings: mySettings,
      tombs: p.sens ? tombs.exportTombs() : {}, want: p.useNotes ? notesSync.planWants(local, remote, base) : [] });
    const w = await ch.recv(30000);
    if (w.t !== 'want' || !Array.isArray(w.paths)) throw new Error('bad want');
    const outgoing = snapshotFiles(w.paths);
    await receiveFiles(ch, remote, local, base, peer.name, summary);
    await sendSnapshot(ch, outgoing);
    finishBase(peer.id, p);
    return summary;
  }

  // ---------- unpair / remote wipe ----------
  // 'wipe' comes from a hub and is obeyed only by a satellite; 'unpair' just drops the pairing.
  async function applyControl(ch, peer, kind) {
    const fromHub = peer.role === 'hub';
    if (kind === 'wipe' && !(role() === 'satellite' && fromHub)) { await ch.send({ t: 'refused' }); return false; }
    if (kind === 'wipe' || (kind === 'unpair' && role() === 'satellite' && fromHub)) wipeLocal();
    store.removePeer(peer.id);
    await ch.send({ t: 'ok' });
    return true;
  }

  // Try to deliver queued wipe/unpair notices (also happens whenever that peer next connects).
  function flushPendingWipes() {
    if (flushing) return flushing;
    flushing = (async () => {
      const done = [];
      for (const peer of store.pending()) {
        if (!isEnabled || !peer.host || !peer.port) continue;
        let session;
        try {
          session = await openSession(peer, peer.host, peer.port);
          await session.ch.send({ t: peer.pending });
          const ack = await session.ch.recv(5000);
          if (ack.t === 'ok' || ack.t === 'refused') { store.removePeer(peer.id); done.push(peer.id); }
        } catch { /* offline: stays queued */ } finally { if (session) session.conn.close(); }
      }
      return done;
    })().finally(() => { flushing = null; });
    return flushing;
  }

  // ---------- authenticated session handshake (paired devices) ----------
  const transcript = (idI, ephI, nI, ephR, nR) => Buffer.concat([Buffer.from(idI, 'hex'), ephI, nI, ephR, nR]);

  async function connect(h, p) {
    const sock = net.connect({ host: h, port: p });
    sock.setNoDelay(true);
    await new Promise((res, rej) => { sock.once('connect', res); sock.once('error', rej); sock.setTimeout(10000, () => rej(new Error('connect timeout'))); });
    sock.setTimeout(0);
    return new C.Conn(sock);
  }

  // Mutual authentication with the pair key + fresh ephemeral keys; returns the encrypted channel.
  async function openSession(peer, h, p) {
    const conn = await connect(h, p);
    try {
      const pairKey = unb64(peer.pairKey, 32);
      const eph = C.newEphemeral(); const nI = require('node:crypto').randomBytes(16);
      await conn.sendJSON({ t: 'hello', id: store.self.id, eph: b64(eph.pub), n: b64(nI) });
      const r = await conn.recvJSON(10000);
      if (r.t !== 'hello-r') throw new Error('bad hello');
      const ephR = unb64(r.eph, 32); const nR = unb64(r.n, 16);
      const T = transcript(store.self.id, eph.pub, nI, ephR, nR);
      if (!C.safeEqual(unb64(r.mac, 32), C.hmac(pairKey, 'R', T))) throw new Error('peer authentication failed');
      await conn.sendJSON({ t: 'auth', mac: b64(C.hmac(pairKey, 'I', T)) });
      const keys = C.sessionKeys(C.dh(eph.privateKey, ephR), pairKey, Buffer.concat([Buffer.from('sync'), T]));
      return { conn, ch: new C.SecureChannel(conn, keys.i2r, keys.r2i) };
    } catch (e) { conn.close(); throw e; }
  }

  async function syncWith(peerId, addr = {}) {
    requireEnabled();
    const peer = store.getPeer(peerId);
    if (!peer || peer.pending) throw new Error('unknown_peer');
    const h = addr.host || peer.host; const p = addr.port || peer.port;
    if (!h || !p) throw new Error('no_address');
    const { conn, ch } = await openSession(peer, h, p);
    try {
      const summary = await runInitiator(ch, peer);
      if (store.getPeer(peerId)) store.touchPeer(peerId, { host: h, port: p });
      return summary;
    } finally { conn.close(); }
  }

  // Ask a paired device's model (the home brain). Streams tokens to onToken; resolves {text, tokens}.
  async function askHomeBrain(peerId, messages, onToken) {
    requireEnabled();
    const peer = store.getPeer(peerId);
    if (!peer || peer.pending) throw new Error('unknown_peer');
    if (!peer.host || !peer.port) throw new Error('no_address');
    const { conn, ch } = await openSession(peer, peer.host, peer.port);
    try { return await brain.request(ch, messages, onToken); } finally { conn.close(); }
  }

  async function handleSync(conn, hello) {
    if (!isId(hello.id)) throw new Error('bad id');
    const peer = store.getPeer(hello.id);
    if (!peer) throw new Error('unknown peer');
    const pairKey = unb64(peer.pairKey, 32);
    const ephI = unb64(hello.eph, 32); const nI = unb64(hello.n, 16);
    const eph = C.newEphemeral(); const nR = require('node:crypto').randomBytes(16);
    const T = transcript(hello.id, ephI, nI, eph.pub, nR);
    await conn.sendJSON({ t: 'hello-r', eph: b64(eph.pub), n: b64(nR), mac: b64(C.hmac(pairKey, 'R', T)) });
    const a = await conn.recvJSON(10000);
    if (a.t !== 'auth' || !C.safeEqual(unb64(a.mac, 32), C.hmac(pairKey, 'I', T))) throw new Error('peer authentication failed');
    const keys = C.sessionKeys(C.dh(eph.privateKey, ephI), pairKey, Buffer.concat([Buffer.from('sync'), T]));
    const ch = new C.SecureChannel(conn, keys.r2i, keys.i2r);
    const first = await ch.recv(30000);
    if (peer.pending) { // we unpaired this device: deliver the queued wipe/unpair instead of syncing
      await ch.send({ t: peer.pending });
      const ack = await ch.recv(5000);
      if (ack.t === 'ok' || ack.t === 'refused') store.removePeer(peer.id);
      return;
    }
    if (first.t === 'offer') await runResponder(ch, peer, first);
    else if (first.t === 'wipe' || first.t === 'unpair') await applyControl(ch, peer, first.t);
    else if (first.t === 'brain') {
      const ctx = { provider, appOpen, gameMode, busy: brainBusy, onAbort: (fn) => conn.sock.once('close', fn) };
      brainBusy = true;
      try { await brain.serve(ch, first, ctx); } finally { brainBusy = false; }
    }
  }

  // ---------- pairing (6-digit code, transcript-bound, commit-then-reveal) ----------
  // The code is a short authentication string derived from the whole key exchange. A
  // man-in-the-middle ends up with different keys on each side, so the codes differ; the
  // commitment stops it from grinding keys to force a match (1 in a million per attempt,
  // and each pairing window allows exactly one attempt).
  function openPairing({ onCode, approve, timeoutMs = 120000 }) {
    requireEnabled();
    if (typeof onCode !== 'function' || typeof approve !== 'function') throw new Error('onCode and approve are required');
    pairing = { onCode, approve, timeoutMs };
    const t = setTimeout(() => { if (pairing && pairing.t === t) pairing = null; }, timeoutMs);
    t.unref(); pairing.t = t;
  }
  const closePairing = () => { if (pairing) clearTimeout(pairing.t); pairing = null; };

  async function handlePair(conn, first) {
    const pw = pairing; closePairing(); // one attempt per window
    if (!pw) throw new Error('pairing not open');
    const crypto = require('node:crypto');
    const commit = unb64(first.c, 32);
    const eph = C.newEphemeral(); const nR = crypto.randomBytes(16);
    await conn.sendJSON({ t: 'pair-r', eph: b64(eph.pub), n: b64(nR) });
    const m = await conn.recvJSON(10000);
    const ephI = unb64(m.eph, 32); const nI = unb64(m.n, 16);
    if (m.t !== 'pair-i' || !C.safeEqual(C.sha256(ephI, nI), commit)) throw new Error('commitment mismatch');
    const T = Buffer.concat([ephI, nI, eph.pub, nR]);
    const secret = C.dh(eph.privateKey, ephI);
    const keys = C.sessionKeys(secret, Buffer.alloc(0), Buffer.concat([Buffer.from('pair'), T]));
    const ch = new C.SecureChannel(conn, keys.r2i, keys.i2r);
    const sas = C.sasFromTranscript(T);
    pw.onCode(sas);
    const msg = await ch.recv(pw.timeoutMs);
    if (msg.t !== 'pair-ok' || !isId(msg.id) || msg.id === store.self.id) throw new Error('bad pair-ok');
    const name = cleanName(msg.name);
    if (!(await pw.approve({ sas, peerName: name }))) throw new Error('pairing declined');
    const pairKey = C.hkdf(secret, T, 'hariai-pairkey');
    store.addPeer({ id: msg.id, name, pairKey: b64(pairKey), pairedAt: new Date().toISOString(), pending: null, role: roles.ROLES.includes(msg.role) ? msg.role : null });
    await ch.send({ t: 'pair-ok', id: store.self.id, name: store.self.name, role: role() });
  }

  async function pairWith({ host: h, port: p, promptCode, timeoutMs = 120000 }) {
    requireEnabled();
    const crypto = require('node:crypto');
    const conn = await connect(h, p);
    try {
      const eph = C.newEphemeral(); const nI = crypto.randomBytes(16);
      await conn.sendJSON({ t: 'pair-commit', c: b64(C.sha256(eph.pub, nI)) });
      const r = await conn.recvJSON(10000);
      if (r.t !== 'pair-r') throw new Error('bad pair reply');
      const ephR = unb64(r.eph, 32); const nR = unb64(r.n, 16);
      await conn.sendJSON({ t: 'pair-i', eph: b64(eph.pub), n: b64(nI) });
      const T = Buffer.concat([eph.pub, nI, ephR, nR]);
      const secret = C.dh(eph.privateKey, ephR);
      const keys = C.sessionKeys(secret, Buffer.alloc(0), Buffer.concat([Buffer.from('pair'), T]));
      const ch = new C.SecureChannel(conn, keys.i2r, keys.r2i);
      const sas = C.sasFromTranscript(T);
      const typed = String(await promptCode());
      if (!C.safeEqual(Buffer.from(typed), Buffer.from(sas))) throw new Error('code mismatch: pairing aborted (possible interception)');
      // Joining a device that was already set up: with the role on auto, this one becomes a satellite.
      if (store.data.role.setting === 'auto' && !store.listPeers().length && roleFromName() === null) { store.data.role.auto = 'satellite'; store._save(); }
      await ch.send({ t: 'pair-ok', id: store.self.id, name: store.self.name, role: role() });
      const done = await ch.recv(timeoutMs);
      if (done.t !== 'pair-ok' || !isId(done.id)) throw new Error('bad pair-ok');
      const pairKey = C.hkdf(secret, T, 'hariai-pairkey');
      store.addPeer({ id: done.id, name: cleanName(done.name), pairKey: b64(pairKey), host: h, port: p, pairedAt: new Date().toISOString(), pending: null, role: roles.ROLES.includes(done.role) ? done.role : null });
      return { id: done.id, name: cleanName(done.name) };
    } finally { conn.close(); }
  }

  // ---------- listener ----------
  async function onConnection(sock) {
    if (active >= 8) return sock.destroy();
    active++;
    const conn = new C.Conn(sock);
    sock.setNoDelay(true);
    try {
      if (boundTailscale && !ts.isTailscaleIp(sock.remoteAddress)) return; // tailnet peers only
      const first = await conn.recvJSON(10000);
      if (first.t === 'pair-commit') await handlePair(conn, first);
      else if (first.t === 'hello') await handleSync(conn, first);
    } catch { /* bad or unauthenticated peer: drop silently */ } finally { active--; conn.close(); }
  }

  return {
    store,
    get deviceId() { return store.self.id; },
    get deviceName() { return store.self.name; },
    get port() { return server ? server.address().port : null; },
    get enabled() { return isEnabled; },
    enable() { isEnabled = true; },
    disable() { isEnabled = false; closePairing(); return this.stop(); },
    async start() {
      requireEnabled();
      let bindHost = explicitHost;
      if (!bindHost) {
        if (transport === 'lan') bindHost = '0.0.0.0';
        else {
          const st = await ts.getStatus(tailscale);
          if (!st.running || !st.self) throw new Error('tailscale_not_running');
          bindHost = st.self.ip; boundTailscale = true; // never 0.0.0.0
        }
      }
      return new Promise((resolve, reject) => {
        server = createServer(onConnection);
        server.once('error', reject);
        server.listen(port, bindHost, () => resolve(server.address().port));
      });
    },
    // This device's own online Tailscale devices (same user), for the person to pick from.
    async listTailnetPeers() {
      const st = await ts.getStatus(tailscale);
      return st.peers;
    },
    stop() { closePairing(); return new Promise((r) => { if (!server) return r(); server.close(() => r()); server = null; }); },
    openPairing, closePairing, pairWith, syncWith,
    listPeers: () => store.listPeers(),
    // Unpairing a satellite from its hub wipes the satellite's cache; unpairing a satellite from the hub
    // queues a remote wipe that is delivered now if the satellite is reachable, otherwise on its next contact.
    unpair(id) {
      const peer = store.getPeer(id);
      if (!peer) return { removed: false, wipe: null, done: Promise.resolve([]) };
      const me = role();
      if (me === 'satellite' && peer.role === 'hub') { wipeLocal(); store.setPending(id, 'unpair'); }
      else store.setPending(id, me === 'hub' && peer.role === 'satellite' ? 'wipe' : 'unpair');
      const pending = store.getPeer(id).pending;
      if (pending === 'unpair' && (!peer.host || !peer.port)) store.removePeer(id); // nothing to deliver to; a wipe stays queued for its next contact
      const done = isEnabled && store.getPeer(id) ? flushPendingWipes() : Promise.resolve([]);
      return { removed: true, wipe: pending === 'wipe' ? 'queued' : (me === 'satellite' && peer.role === 'hub' ? 'local' : null), done };
    },
    flushPendingWipes,
    forgetAll() { closePairing(); store.forgetAll(); tombs.s = { notes: {}, memory: {}, seenNotes: {}, seenFacts: [], trashFacts: [] }; tombs.save(); },
    // ---- roles, capabilities, deletes, home brain ----
    get role() { return role(); },
    get keyStorage() { return store.keyStorage; },
    setRole(r) {
      if (!roles.SETTINGS.includes(r)) throw new Error('bad_role');
      store.data.role.setting = r; store._save();
      return role();
    },
    get hubConflict() { return role() === 'hub' && store.listPeers().some((p) => p.role === 'hub'); },
    async capabilities() {
      let tsUp;
      try { tsUp = (await ts.getStatus(tailscale)).running; } catch { tsUp = false; }
      const model = provider ? true : probes.model && probes.model();
      return roles.describeCapabilities({ role: role(), have: { tailscale: tsUp, model, voice: probes.voice && probes.voice() }, peers: store.listPeers() });
    },
    // Local delete helpers: the item goes to Trash and a tombstone is recorded so the delete propagates.
    deleteNote(rel) {
      const abs = safeRelPath(rel) && resolveNote(notesDir, rel);
      if (!abs) return false;
      tombs.markNoteDeleted(rel, notesSync.sha(fs.readFileSync(abs)));
      tombs.trashNote(notesDir, rel); tombs.save();
      return true;
    },
    deleteMemoryFact(fact) {
      const k = factKey({ fact });
      const text = readMemory();
      const hit = parseMemory(text).entries.find((e) => factKey(e) === k);
      if (!hit) return false;
      const { text: next } = mergeMemoryDetailed(text, '', { [k]: { d: Date.now() + 86400000 * 2, r: 0 } });
      writeMemory(next); tombs.trashFact(hit); tombs.markFactDeleted(k); tombs.save();
      return true;
    },
    listTrash: () => tombs.listTrash(),
    restoreNote: (rel, deletedAt) => tombs.restoreNote(notesDir, rel, deletedAt),
    restoreMemoryFact(fact) {
      const k = factKey({ fact });
      const i = tombs.s.trashFacts.findIndex((f) => factKey(f) === k);
      if (i < 0) return false;
      const [e] = tombs.s.trashFacts.splice(i, 1);
      const cur = readMemory();
      writeMemory(mergeMemoryDetailed(cur, `- ${e.fact} (source: ${e.source}, date: ${e.date})
`, {}).text);
      tombs.revoke('memory', k); tombs.save();
      return true;
    },
    askHomeBrain,
    announce: (o) => { if (!lanDiscovery) throw new Error('lan_discovery_off'); return discovery.announce({ id: store.self.id, name: store.self.name, port: server.address().port }, o); },
    scan: (ms, o) => { if (!lanDiscovery) throw new Error('lan_discovery_off'); return discovery.scan(ms, { ignoreId: store.self.id, ...o }); },
  };
}

module.exports = { createSyncService, DEFAULT_ALLOWLIST };
