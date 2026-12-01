// Built by Hari - MIT License
'use strict';
// GET /api/energy?range=7d|30d|90d[&rest=60]  (port of the old HGEnergy snippet)
// Each 10 s CSV row counts for min(gap to the previous row, 10 s); gaps (PC off/asleep) count for nothing.
// Estimate only: CPU package power + GPU board power + a fixed "rest of system" figure. Not a wall-meter reading.
const path = require('path');
const { readJson, cached, ymd, isoLocal, parseLocal, dayCsv } = require('./common');
const { dataDir } = require('./history');

const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const kwh = (j) => Math.round(j / 3600000 * 10000) / 10000;

class Energy {
  constructor(readFrom, rangeFrom, to, bucketSec, restW, sessions) {
    this.readFrom = +readFrom; this.rangeFrom = +rangeFrom; this.to = +to; this.bucketMs = bucketSec * 1000; this.restW = restW;
    this.sess = sessions;                       // [{s,e}] ms, sorted by start
    this.sessJ = sessions.map(() => 0); this.sessSec = sessions.map(() => 0);
    this.days = new Map();                      // yyyy-MM-dd -> [totJ, cpuJ, gpuJ, restJ, sec]
    this.heatSum = new Array(168).fill(0); this.heatN = new Array(168).fill(0);
    this.buckets = new Map();                   // idx -> [w, cpu, gpu, n]
    this.split = new Array(6).fill(0);          // gamingJ gamingSec activeJ activeSec idleJ idleSec
    this.rows = 0; this.peakW = 0; this.peakT = 0; this.rangeJ = 0; this.rangeSec = 0;
  }
  findSession(t) {
    let lo = 0, hi = this.sess.length - 1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (this.sess[m].s <= t) lo = m + 1; else hi = m - 1; }
    return hi >= 0 && t < this.sess[hi].e ? hi : -1;
  }
  addCsv(text) {
    if (!text) return;
    const lines = text.split('\n');
    if (lines.length < 2) return;
    const head = lines[0].trim().replace(/^\uFEFF/, '').split(',');
    const iCpu = head.indexOf('cpu_power'), iGpu = head.indexOf('gpu_power'), iCl = head.indexOf('cpu_load'), iGl = head.indexOf('gpu_load');
    if (iCpu < 0 && iGpu < 0) return;
    const num = (s) => { if (s === undefined || s === '') return null; const v = Number(s); return Number.isFinite(v) ? v : null; };
    let prev = 0, lastCpuT = 0, lastGpuT = 0, lastCpu = 0, lastGpu = 0;
    for (let i = 1; i < lines.length; i++) {
      const ln = lines[i].replace(/\r$/, '');
      if (ln.length < 19) continue;
      const c = ln.split(',');
      const ts = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(c[0]) ? parseLocal(c[0]) : null;
      if (!ts) continue;
      const t = +ts;
      if (t < this.readFrom || t > this.to) { prev = t; continue; }
      let dt = 10000;
      if (prev > 0 && t > prev && t - prev < 10000) dt = t - prev;
      if (prev > 0 && t <= prev) { prev = t; continue; }   // duplicate / out of order row
      prev = t;
      let cpu, gpu, v;
      if (iCpu >= 0 && (v = num(c[iCpu])) !== null && v >= 0 && v < 1000) { cpu = v; lastCpu = v; lastCpuT = t; } else cpu = lastCpuT > 0 && t - lastCpuT <= 60000 ? lastCpu : 0;
      if (iGpu >= 0 && (v = num(c[iGpu])) !== null && v >= 0 && v < 2000) { gpu = v; lastGpu = v; lastGpuT = t; } else gpu = lastGpuT > 0 && t - lastGpuT <= 60000 ? lastGpu : 0;
      const sec = dt / 1000, w = cpu + gpu + this.restW;
      this.rows++;
      const day = c[0].substring(0, 10);
      let d = this.days.get(day);
      if (!d) { d = [0, 0, 0, 0, 0]; this.days.set(day, d); }
      d[0] += w * sec; d[1] += cpu * sec; d[2] += gpu * sec; d[3] += this.restW * sec; d[4] += sec;
      if (t < this.rangeFrom) continue;
      this.rangeJ += w * sec; this.rangeSec += sec;
      if (w > this.peakW) { this.peakW = w; this.peakT = t; }
      const hx = ((ts.getDay() + 6) % 7) * 24 + ts.getHours();
      this.heatSum[hx] += w; this.heatN[hx]++;
      const bk = Math.floor((t - this.rangeFrom) / this.bucketMs);
      let b = this.buckets.get(bk);
      if (!b) { b = [0, 0, 0, 0]; this.buckets.set(bk, b); }
      b[0] += w; b[1] += cpu; b[2] += gpu; b[3]++;
      const s = this.findSession(t);
      if (s >= 0) { this.sessJ[s] += w * sec; this.sessSec[s] += sec; this.split[0] += w * sec; this.split[1] += sec; continue; }
      let cl = -1, gl = -1;
      if (iCl >= 0 && (v = num(c[iCl])) !== null && v >= 0 && v <= 100) cl = v;
      if (iGl >= 0 && (v = num(c[iGl])) !== null && v >= 0 && v <= 100) gl = v;
      const idle = cl >= 0 && cl < 15 && (gl < 0 || gl < 15) && gpu < 60;
      if (idle) { this.split[4] += w * sec; this.split[5] += sec; } else { this.split[2] += w * sec; this.split[3] += sec; }
    }
  }
}

function loadSessions(dir, readFrom) {
  const raw = readJson(path.join(dir, 'sessions.json'));
  const out = [];
  for (const s of Array.isArray(raw) ? raw : []) {
    const a = parseLocal(s.start || s.startTime);
    if (!a) continue;
    let b = parseLocal(s.end);
    if (!b) b = new Date(+a + (Number(s.durationMin) || 0) * 60000);
    if (b < readFrom || b <= a) continue;
    out.push({ s: +a, e: +b, start: isoLocal(a), dur: r1((b - a) / 60000) });   // never a game title (hard rule)
  }
  return out.sort((x, y) => x.s - y.s);
}

async function energy(query, now = new Date()) {
  const range = query.get('range') || '7d';
  const days = { '7d': 7, '30d': 30, '90d': 90 }[range];
  if (!days) return { ok: false, message: 'range must be 7d, 30d or 90d', code: 400 };
  let restW = 60;
  const rq = query.get('rest');
  if (rq) { const v = Number(rq); if (Number.isFinite(v) && v >= 0 && v <= 400) restW = r1(v); else return { ok: false, message: 'rest must be 0-400 W', code: 400 }; }
  const dir = dataDir();
  return cached(`energy|${dir}|${range}|${restW}`, 600000, () => {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const rangeFrom = new Date(today); rangeFrom.setDate(today.getDate() - (days - 1));
    const weekFrom = new Date(today); weekFrom.setDate(today.getDate() - ((today.getDay() + 6) % 7));
    const monthFrom = new Date(today.getFullYear(), today.getMonth(), 1);
    const readFrom = new Date(Math.min(+rangeFrom, +weekFrom, +monthFrom));
    const bucketSec = { '7d': 600, '30d': 1800, '90d': 7200 }[range];
    const sess = loadSessions(dir, readFrom);
    const h = new Energy(readFrom, rangeFrom, now, bucketSec, restW, sess);
    const histDir = path.join(dir, 'history');
    for (let d = new Date(readFrom); d <= today; d.setDate(d.getDate() + 1)) h.addCsv(dayCsv(histDir, d));

    const sumDays = (from) => { const f = ymd(from); let t = 0; for (const [k, v] of h.days) if (k >= f) t += v[0]; return kwh(t); };
    const dayList = [];
    for (let d = new Date(rangeFrom); d <= today; d.setDate(d.getDate() + 1)) {
      const k = ymd(d), v = h.days.get(k);
      dayList.push(v ? { date: k, kwh: kwh(v[0]), cpuKwh: kwh(v[1]), gpuKwh: kwh(v[2]), restKwh: kwh(v[3]), hours: r2(v[4] / 3600) } : { date: k, kwh: 0, cpuKwh: 0, gpuKwh: 0, restKwh: 0, hours: 0 });
    }
    const line = { t: [], total: [], cpu: [], gpu: [] };
    for (const bk of [...h.buckets.keys()].sort((a, b) => a - b)) {
      const b = h.buckets.get(bk);
      line.t.push(h.rangeFrom + bk * h.bucketMs + h.bucketMs / 2); line.total.push(r1(b[0] / b[3])); line.cpu.push(r1(b[1] / b[3])); line.gpu.push(r1(b[2] / b[3]));
    }
    const heatW = [], heatN = [];
    for (let r = 0; r < 7; r++) {
      const rw = [], rn = [];
      for (let c = 0; c < 24; c++) { const i = r * 24 + c; rn.push(h.heatN[i]); rw.push(h.heatN[i] > 0 ? r1(h.heatSum[i] / h.heatN[i]) : null); }
      heatW.push(rw); heatN.push(rn);
    }
    const top = [];
    sess.forEach((s, i) => { if (h.sessSec[i] >= 60) top.push({ title: 'Gaming session', start: s.start, durationMin: s.dur, kwh: kwh(h.sessJ[i]), avgW: r1(h.sessJ[i] / h.sessSec[i]), coveredMin: r1(h.sessSec[i] / 60) }); });
    top.sort((a, b) => b.kwh - a.kwh);
    const sp = h.split;
    return {
      ok: true, range, restW, from: isoLocal(rangeFrom), to: isoLocal(now), bucketSec, samples: h.rows, generatedAt: isoLocal(now),
      totals: {
        todayKwh: sumDays(today), weekKwh: sumDays(weekFrom), monthKwh: sumDays(monthFrom), rangeKwh: kwh(h.rangeJ), rangeHours: r2(h.rangeSec / 3600),
        avgW: h.rangeSec > 0 ? r1(h.rangeJ / h.rangeSec) : null, peakW: r1(h.peakW), peakAt: h.peakT > 0 ? isoLocal(new Date(h.peakT)) : null,
        weekFrom: ymd(weekFrom), monthFrom: ymd(monthFrom),
      },
      days: dayList, line, heat: { rows: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], w: heatW, n: heatN },
      split: { gaming: { kwh: kwh(sp[0]), hours: r2(sp[1] / 3600) }, active: { kwh: kwh(sp[2]), hours: r2(sp[3] / 3600) }, idle: { kwh: kwh(sp[4]), hours: r2(sp[5] / 3600) } },
      topSessions: top.slice(0, 10),
      method: 'Estimate: CPU package power + GPU board power from sensors, plus a fixed rest-of-system figure. Not a wall-meter reading.',
    };
  });
}

module.exports = { energy, Energy };
