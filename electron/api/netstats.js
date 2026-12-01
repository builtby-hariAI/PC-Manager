// Built by Hari - MIT License
'use strict';
// GET /api/netstats: the connection card for Network & activity. Local only, no internet host is ever contacted:
// the active adapter, its type, address and link speed (from os.networkInterfaces plus one read of `netsh wlan show interfaces`
// for Wi-Fi). Router ping, per-app traffic and the daily history need the old collector and stay empty for now.
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { cached } = require('./common');

const isWifi = (n) => /wi-?fi|wireless|wlan/i.test(n);
const isVirtual = (n) => /vethernet|virtual|vmware|vbox|loopback|tailscale|bluetooth|wsl|docker|hyper-v/i.test(n);

// pure: interfaces = os.networkInterfaces()
function pick(interfaces) {
  const cands = [];
  for (const [name, list] of Object.entries(interfaces || {})) {
    const v4 = (list || []).find((a) => a.family === 'IPv4' && !a.internal);
    if (!v4) continue;
    cands.push({ name, v4, virtual: isVirtual(name), link169: /^169\.254\./.test(v4.address) });
  }
  cands.sort((a, b) => (a.virtual - b.virtual) || (a.link169 - b.link169) || (isWifi(b.name) - isWifi(a.name)));
  const c = cands[0];
  if (!c) return null;
  const prefix = (c.v4.netmask || '').split('.').reduce((n, o) => n + (+o).toString(2).replace(/0/g, '').length, 0);
  return { adapter: c.name, description: c.name, type: isWifi(c.name) ? 'Wi-Fi' : 'Ethernet', linkSpeedBps: null, linkSpeed: null, localIp: c.v4.address, prefix: prefix || null, gateway: null, mac: c.v4.mac && c.v4.mac !== '00:00:00:00:00:00' ? c.v4.mac.toUpperCase().replace(/:/g, '-') : null, wifi: null, ping: null };
}

// pure: text of `netsh wlan show interfaces`
function parseWlan(txt) {
  const r = { ssid: null, signalPct: null, band: null, radio: null, channel: null, rxMbps: null, txMbps: null };
  for (const ln of String(txt || '').split(/\r?\n/)) {
    const m = /^\s*([^:]+?)\s*:\s*(.*)$/.exec(ln); if (!m) continue;
    const k = m[1].trim().toLowerCase(), v = m[2].trim();
    if (k === 'ssid') r.ssid = v || null;
    else if (k === 'signal') r.signalPct = parseInt(v, 10) || null;
    else if (k === 'band') r.band = v || null;
    else if (k === 'radio type') r.radio = v || null;
    else if (k === 'channel') r.channel = parseInt(v, 10) || null;
    else if (/^receive rate/.test(k)) r.rxMbps = parseFloat(v) || null;
    else if (/^transmit rate/.test(k)) r.txMbps = parseFloat(v) || null;
  }
  return r;
}

let wlanReader = () => new Promise((resolve) => execFile(path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'netsh.exe'), ['wlan', 'show', 'interfaces'], { timeout: 3000, windowsHide: true }, (e, out) => resolve(e ? '' : String(out))));
const setWlanReader = (f) => { wlanReader = f; };

const netstats = () => cached('netstats', 30000, async () => {
  const conn = pick(os.networkInterfaces());
  if (conn && conn.type === 'Wi-Fi') conn.wifi = parseWlan(await wlanReader());
  return { ok: true, generatedAt: new Date().toISOString(), connection: conn || { adapter: null, type: null, localIp: null, wifi: null, ping: null }, topApps: [], daily: [], activity: [], dataUsed: { daily: [] } };
});

module.exports = { netstats, pick, parseWlan, setWlanReader };
