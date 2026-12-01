// Built by Hari - MIT License
'use strict';
// Pure: PC Manager's readings -> the snapshot the Mac hub's "Gaming PC" page reads (same shape as the Mac's ../api/mac).
// Rule: unknown is null, NEVER 0. Read-only: nothing here touches a game process; FPS has no safe source yet, so it is always null.
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pos = (v) => { const n = num(v); return n != null && n > 0 ? n : null; };      // temps and watts at or below 0 mean "no sensor"
const r0 = (v) => { const n = num(v); return n == null ? null : Math.round(n); };
const r1 = (v) => { const n = num(v); return n == null ? null : Math.round(n * 10) / 10; };
const pct = (v) => { const n = num(v); return n == null || n < 0 || n > 100 ? null : Math.round(n); };
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);
const MB = 1048576;

function fansOf(s) {
  const out = [];
  const add = (a, prefix) => list(a).forEach((f, i) => { f = obj(f); const rpm = pos(f.rpm); if (rpm) out.push({ name: String(f.name || `${prefix} ${i + 1}`).slice(0, 40), rpm: Math.round(rpm), pct: pct(f.pct) }); });
  add(obj(s.gpu).fans, 'GPU fan'); add(obj(s.motherboard).fans, 'Fan');
  return out.slice(0, 8);
}
function drivesOf(s, st) {
  const live = list(s.drives).filter((d) => num(obj(d).totalGB) != null);
  if (live.length) return live.slice(0, 12).map((d) => ({ name: (list(d.letters).join(' ') || String(d.name || 'Drive')).slice(0, 30), used: r1(num(d.usedGB) != null ? d.usedGB : num(d.totalGB) - num(d.freeGB)), total: r1(d.totalGB) }));
  return list(st.drives).filter((d) => num(obj(d).totalGB) != null).slice(0, 12).map((d) => ({ name: String(d.letter || 'Drive').slice(0, 30), used: num(d.freeGB) != null ? r1(d.totalGB - d.freeGB) : null, total: r1(d.totalGB) }));
}

// src: { sensors, status, procs: [{name,cpu,ramMB}] | null, game: { game, since, fps } | null, host }; meta: { ts }
function buildHubSnapshot(src, meta) {
  const s = obj(src && src.sensors), st = obj(src && src.status), cpu = obj(s.cpu), gpu = obj(s.gpu), ram = obj(s.ram), mb = obj(s.motherboard), net = s.network ? obj(s.network) : null;
  const sramTotal = num(ram.totalGB) != null ? ram.totalGB : obj(st.ram).totalGB, sramUsed = num(ram.usedGB) != null ? ram.usedGB : obj(st.ram).usedGB;
  const up = net ? num(net.upBps) : null, down = net ? num(net.downBps) : null;
  const w = [pos(cpu.packagePower), pos(gpu.power)].filter((x) => x != null);
  const hide = !!(src && src.hideNames);   // ui.shareStatsApps off: no program names, no game name leave this PC
  const g = src && src.game ? { game: hide ? 'Game' : String(src.game.game || 'game').slice(0, 60), since: src.game.since || null, fps: num(src.game.fps) } : null;
  const apps = !hide && src && Array.isArray(src.procs) ? src.procs.slice(0, 3).map((a) => ({ name: a.name, cpu: num(a.cpu), ramMB: num(a.ramMB) })) : [];
  const gpuLoad = pct(gpu.load != null ? gpu.load : obj(st.gpu).utilPct), gpuTemp = r0(pos(gpu.temp != null ? gpu.temp : obj(st.gpu).tempC));
  const hasGpu = gpu.name || obj(st.gpu).name;
  return {
    ok: true,
    host: typeof (src && src.host) === 'string' && src.host ? src.host : null,
    ts: meta.ts,
    cpu: { load: pct(cpu.load != null ? cpu.load : obj(st.cpu).loadPct), temp: r0(pos(cpu.packageTemp != null ? cpu.packageTemp : obj(st.cpu).tempC)) },
    gpu: hasGpu || gpuLoad != null || gpuTemp != null
      ? { name: String(gpu.name || obj(st.gpu).name || '').slice(0, 60) || null, load: gpuLoad, temp: gpuTemp, vramUsed: r0(num(gpu.vramUsedMB) != null ? gpu.vramUsedMB : obj(st.gpu).vramUsedMB), vramTotal: r0(num(gpu.vramTotalMB) != null ? gpu.vramTotalMB : obj(st.gpu).vramTotalMB) }
      : { name: null, load: null, temp: null, vramUsed: null, vramTotal: null },
    ram: { used: r1(sramUsed), total: r1(sramTotal) },
    drives: drivesOf(s, st),
    fans: fansOf(s),
    // rxBps/txBps are bytes per second (the contract); down/up are the same in MB/s, which the hub page also accepts
    network: { rxBps: down == null ? null : Math.round(down), txBps: up == null ? null : Math.round(up), down: down == null ? null : r1(down / MB), up: up == null ? null : r1(up / MB) },
    power: { watts: w.length ? r1(w.reduce((a, b) => a + b, 0)) : null },
    temps: {
      cpu: r0(pos(cpu.packageTemp)), gpu: r0(pos(gpu.temp)), gpuHotspot: r0(pos(gpu.hotspot)), gpuMemory: r0(pos(gpu.memJunction)),
      system: r0(pos(mb.systemTemp)), vrm: r0(pos(mb.vrmTemp)), chipset: r0(pos(mb.chipsetTemp)),
    },
    topApps: apps,
    game: g ? { ...g, name: g.game, gpuTemp } : null,   // name/gpuTemp: aliases the hub page also reads
  };
}

// light poll body for GET /stats/game
const buildGameFeed = (game, meta, opts = {}) => ({ ok: true, ts: meta.ts, game: game ? { game: opts.hideNames ? 'Game' : String(game.game).slice(0, 60), since: game.since || null, fps: num(game.fps) } : null });

// tracks game on/off so "since" is when the game was first seen. detectNamed() -> { detected, name }; fps() -> number | null (no safe source today: null)
function createGameTracker({ detectNamed, fps = () => null, now = Date.now }) {
  let cur = null;
  return async function current() {
    let d = null; try { d = await detectNamed(); } catch { d = null; }
    if (!d || !d.detected) { cur = null; return null; }
    const name = d.name || 'game';
    if (!cur || cur.game !== name) cur = { game: name, since: new Date(now()).toISOString() };
    let f = null; try { f = num(await fps()); } catch { f = null; }
    return { game: cur.game, since: cur.since, fps: f };
  };
}
module.exports = { buildHubSnapshot, buildGameFeed, createGameTracker };
