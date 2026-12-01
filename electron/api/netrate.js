// Built by Hari - MIT License
'use strict';
// Network throughput (network.rxBps / txBps in the shared stats) WITHOUT admin and without the sensor collector.
// `netstat -e` prints the interface byte counters (received / sent, all adapters together) and needs no elevation.
// The counters are read at most once per MIN_MS and turned into bytes per second from the change between two reads.
// Locale-proof: the first line made of a label and exactly two numbers is the "Bytes" row, whatever language Windows is in.
// A counter that went backwards (adapter reset, reboot) or a gap that is too long gives null for that sample, never a negative or a made-up number.
const path = require('path');
const { execFile } = require('child_process');

const MIN_MS = 1000;       // read the counters at most once a second
const MAX_GAP_MS = 60000;  // a longer gap says nothing about "now"
const SETTLE_MS = 600;     // first ever call: take a second reading this much later so there is a rate to show

// pure: text of `netstat -e` -> { rx, tx } (bytes) or null
function parseNetstat(txt) {
  for (const ln of String(txt || '').split(/\r?\n/)) {
    const m = /^\s*\S[^\d\r\n]*?\s+(\d{1,20})\s+(\d{1,20})\s*$/.exec(ln);
    if (m) return { rx: Number(m[1]), tx: Number(m[2]) };
  }
  return null;
}

const defaultRead = () => new Promise((resolve) => {
  execFile(path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'netstat.exe'), ['-e'], { timeout: 3000, windowsHide: true }, (err, out) => resolve(err ? null : parseNetstat(String(out))));
});

function createMeter({ read = defaultRead, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last = null;                      // { t, rx, tx }
  let rate = { rxBps: null, txBps: null };
  let busy = null;
  async function sample() {
    const c = await read();
    const t = now();
    if (!c || !Number.isFinite(c.rx) || !Number.isFinite(c.tx)) { last = null; rate = { rxBps: null, txBps: null }; return; }
    if (last && t > last.t && t - last.t <= MAX_GAP_MS && c.rx >= last.rx && c.tx >= last.tx) {
      const s = (t - last.t) / 1000;
      rate = { rxBps: Math.round((c.rx - last.rx) / s), txBps: Math.round((c.tx - last.tx) / s) };
    } else rate = { rxBps: null, txBps: null };
    last = { t, rx: c.rx, tx: c.tx };
  }
  // -> { rxBps, txBps } (numbers, or null while there is no valid pair of readings)
  async function current() {
    if (busy) return busy;
    if (last && now() - last.t < MIN_MS) return rate;
    busy = (async () => {
      const first = !last;
      await sample();
      if (first && last) { await sleep(SETTLE_MS); await sample(); }
      return rate;
    })().finally(() => { busy = null; });
    return busy;
  }
  return { current, sample, _state: () => ({ last, rate }) };
}

const shared = createMeter();
module.exports = { parseNetstat, createMeter, current: () => shared.current(), MIN_MS, MAX_GAP_MS };
