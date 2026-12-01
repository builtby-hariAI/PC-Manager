// Built by Hari - MIT License
'use strict';
// One small, stable "stats" shape for the compact home tiles (GET /api/home) and the kit local API (GET /v1/system_stats,
// the shared `system_stats` tool name). Built from the same sensor/status readers as the full dashboard.
const platform = require('../platform');
const netrate = require('./netrate');

const num = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const rnd = (v) => { const n = num(v); return n == null ? null : Math.round(n); };
// power draw: a missing sensor (null, absent, 0 or negative = "not read", as the collector writes it) stays null; it is never turned into 0 or NaN
const watts = (v) => { const n = num(v); return n == null || n <= 0 ? null : Math.round(n * 10) / 10; };
const bps = (v) => { const n = num(v); return n == null || n < 0 ? null : Math.round(n); };
const r1 = (v) => { const n = num(v); return n == null ? null : Math.round(n * 10) / 10; };

// pure: sensors = readSensors() result, status = systemStatus() result (either may be null)
function build(sensors, status, extra = {}) {
  const s = sensors || {}, st = status || {};
  const { network, ...more } = extra;
  const net = network || {};
  const fans = [];
  const addFans = (list, prefix) => { for (const f of Array.isArray(list) ? list : []) { const rpm = rnd(f && f.rpm); if (rpm && rpm > 0) fans.push({ name: String((f.name || prefix)).slice(0, 40), rpm }); } };
  addFans(s.gpu && s.gpu.fans, 'GPU fan');
  addFans(s.motherboard && s.motherboard.fans, 'Fan');
  const ramTotal = r1((s.ram && s.ram.totalGB) != null ? s.ram.totalGB : st.ram && st.ram.totalGB), ramUsed = r1((s.ram && s.ram.usedGB) != null ? s.ram.usedGB : st.ram && st.ram.usedGB);
  const gpu = s.gpu && (s.gpu.name || s.gpu.temp != null || s.gpu.load != null) ? s.gpu : null;
  return {
    ok: true,
    source: s.available === false ? 'basic' : 'sensors',
    cpu: { name: (s.cpu && s.cpu.name) || null, loadPct: rnd(s.cpu && s.cpu.load != null ? s.cpu.load : st.cpu && st.cpu.loadPct), tempC: rnd(s.cpu && s.cpu.packageTemp > 0 ? s.cpu.packageTemp : st.cpu && st.cpu.tempC) },
    gpu: gpu ? { name: gpu.name || null, loadPct: rnd(gpu.load), tempC: rnd(gpu.temp), vramUsedMB: rnd(gpu.vramUsedMB), vramTotalMB: rnd(gpu.vramTotalMB) } : (st.gpu ? { name: st.gpu.name, loadPct: rnd(st.gpu.utilPct), tempC: rnd(st.gpu.tempC), vramUsedMB: rnd(st.gpu.vramUsedMB), vramTotalMB: rnd(st.gpu.vramTotalMB) } : null),
    ram: { usedGB: ramUsed, totalGB: ramTotal, pct: ramTotal ? Math.round(100 * ramUsed / ramTotal) : null },
    power: { cpuW: watts(s.cpu && (s.cpu.power != null ? s.cpu.power : s.cpu.powerW)), gpuW: watts(gpu && (gpu.power != null ? gpu.power : gpu.powerW)), dramW: watts(s.ram && (s.ram.power != null ? s.ram.power : s.ram.powerW)) },
    fans: fans.slice(0, 6),
    drives: (st.drives || []).map((d) => ({ letter: d.letter, freeGB: r1(d.freeGB), totalGB: r1(d.totalGB) })),
    network: { rxBps: bps(net.rxBps), txBps: bps(net.txBps) },   // from the main process (netrate.js), no admin needed; null until two readings exist
    ageSec: rnd(s.ageSec),
    ...more,
  };
}

async function stats(extra) {
  const [sensors, status, network] = await Promise.all([platform.readSensors().catch(() => null), platform.systemStatus().catch(() => null), netrate.current().catch(() => null)]);
  return build(sensors, status, { network, ...extra });
}

module.exports = { build, stats, watts };
