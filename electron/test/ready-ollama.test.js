// Built by Hari - MIT License
'use strict';
// The "Local AI engine" ready row and the Game Mode unload look for Ollama in the SAME place (electron/api/ollama-host.js):
// HARIAI_OLLAMA_HOST, then OLLAMA_HOST, then 127.0.0.1:11434; 0.0.0.0 is this PC; a host on another machine is refused.
// The row's wording matches what HariAI really does: friends download Ollama from ollama.com, HariAI starts it when they chat.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const oh = require('../api/ollama-host');
const ready = require('../api/ready');

test('ollama host: HARIAI_OLLAMA_HOST, then OLLAMA_HOST, then 127.0.0.1:11434; 0.0.0.0 = this PC; remote hosts refused', () => {
  assert.deepEqual(oh.resolve({}), { host: '127.0.0.1', port: 11434 });
  assert.deepEqual(oh.resolve({ OLLAMA_HOST: '127.0.0.1:11500' }), { host: '127.0.0.1', port: 11500 });
  assert.deepEqual(oh.resolve({ OLLAMA_HOST: '0.0.0.0:11600' }), { host: '127.0.0.1', port: 11600 }, '0.0.0.0 means this PC');
  assert.deepEqual(oh.resolve({ OLLAMA_HOST: '0.0.0.0' }), { host: '127.0.0.1', port: 11434 });
  assert.deepEqual(oh.resolve({ OLLAMA_HOST: 'http://localhost:11700/' }), { host: '127.0.0.1', port: 11700 });
  assert.deepEqual(oh.resolve({ OLLAMA_HOST: '[::1]:11800' }), { host: '::1', port: 11800 });
  assert.deepEqual(oh.resolve({ OLLAMA_HOST: ':11900' }), { host: '127.0.0.1', port: 11900 });
  assert.deepEqual(oh.resolve({ HARIAI_OLLAMA_HOST: '127.0.0.1:12000', OLLAMA_HOST: '127.0.0.1:11500' }), { host: '127.0.0.1', port: 12000 }, 'HariAI\'s own setting wins');
  assert.deepEqual(oh.resolve({ HARIAI_OLLAMA_HOST: '  ', OLLAMA_HOST: '127.0.0.1:11500' }), { host: '127.0.0.1', port: 11500 }, 'a blank value is skipped');
  for (const remote of ['192.168.1.20:11434', 'http://example.com:11434', 'gpu-box', '100.64.0.7', '[fe80::1]:11434', 'localhost.evil.com:11434']) {
    assert.equal(oh.resolve({ OLLAMA_HOST: remote }), null, remote + ' is refused');
  }
  assert.equal(oh.resolve({ HARIAI_OLLAMA_HOST: '10.0.0.5:11434', OLLAMA_HOST: '127.0.0.1:11434' }), null, 'a remote HariAI host is refused, not silently swapped');
  assert.equal(oh.resolve({ OLLAMA_HOST: '127.0.0.1:99999' }), null, 'a bad port is refused');
});

test('ready row: checks the shared host (a local listener on OLLAMA_HOST\'s port is seen), never connects to a refused host', async () => {
  assert.equal(await ready.portOpen(null), false);
  const srv = net.createServer((s) => s.destroy());
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const port = srv.address().port;
    assert.equal(await ready.portOpen(oh.resolve({ OLLAMA_HOST: `0.0.0.0:${port}` })), true);
    assert.equal(await ready.portOpen(oh.resolve({ HARIAI_OLLAMA_HOST: `127.0.0.1:${port}` })), true);
  } finally { srv.close(); }
  // both callers use the one helper; no hard-coded 11434 is left in either
  for (const f of ['ready.js', 'gamemode.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'api', f), 'utf8');
    assert.match(src, /require\('\.\/ollama-host'\)/, f); assert.doesNotMatch(src, /11434/, f);
  }
});

test('ready row wording: Ollama comes from ollama.com and HariAI starts it when you chat (it does not "set it up")', () => {
  const r = ready.assemble({ ollamaUp: false, ollamaInstalled: false }).rows.find((x) => x.id === 'ollama');
  assert.equal(r.state, 'missing');
  assert.match(r.info, /ollama\.com/); assert.match(r.info, /HariAI starts it/);
  assert.doesNotMatch(r.info, /sets it up/);
});
