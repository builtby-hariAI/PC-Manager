// Built by Hari - MIT License
'use strict';
// Pure: PC Manager's own readings -> the PeerStats snapshot (HariAI stats feed schema, message "stats", spec 1).
// Rule: unknown stays null, it is NEVER turned into 0. Stats only: no process names, no window titles, no game name.
const SPEC = 1;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clampInt = (v, lo, hi) => { const n = num(v); return n == null ? null : Math.min(hi, Math.max(lo, Math.round(n))); };
const gb = (v) => { const n = num(v); return n == null || n < 0 ? null : Math.round(n * 10) / 10; };
const bool = (v) => (typeof v === 'boolean' ? v : null);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// src: { stats: api/stats result | null, gameMode: { active } | null, detect: { detected } | null }; meta: { seq, ts }
function buildSnapshot(src, meta) {
  const s = obj(src && src.stats), gm = obj(src && src.gameMode), det = obj(src && src.detect);
  const have = !!(src && src.stats);
  const cpu = obj(s.cpu), gpu = obj(s.gpu), ram = obj(s.ram);
  const rpms = Array.isArray(s.fans) ? s.fans.map((f) => clampInt(obj(f).rpm, 1, 99999)).filter((x) => x != null).slice(0, 6) : [];
  return {
    t: 'stats', v: SPEC, seq: meta.seq, ts: meta.ts,
    src: !have ? 'none' : s.source === 'basic' ? 'basic' : 'sensors',
    age: have ? clampInt(s.ageSec, 0, 86400) : null,
    cpu: { load: clampInt(cpu.loadPct, 0, 100), temp: clampInt(cpu.tempC, 0, 150) },
    gpu: { load: clampInt(gpu.loadPct, 0, 100), temp: clampInt(gpu.tempC, 0, 150), vram_used: clampInt(gpu.vramUsedMB, 0, 1048576), vram_total: clampInt(gpu.vramTotalMB, 0, 1048576) },
    ram: { used: gb(ram.usedGB), total: gb(ram.totalGB) },
    fans: rpms.length ? rpms : null,
    game_mode: bool(gm.active),
    gaming: bool(det.detected),
  };
}
module.exports = { SPEC, buildSnapshot };
