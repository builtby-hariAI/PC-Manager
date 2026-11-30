// Built by Hari - MIT License
'use strict';
// GET /api/history?range=1h|24h|7d|30d|90d|all&series=a,b  (same answer as the old Get-HGHistory2)
// 1h..30d read the 10-second CSVs (and month zips); 90d and all read daily-summary.csv (<col>_avg) plus today's raw CSV.
const fs = require('fs');
const path = require('path');
const platform = require('../platform');
const { readText, readJson, cached, isoLocal, parseLocal, dayCsv, ymd } = require('./common');

const SPANS = { '1h': 1 / 24, '24h': 1, '7d': 7, '30d': 30, '90d': 90, all: 36500 };

const dataDir = () => platform.telemetryDirs().find((d) => fs.existsSync(path.join(d, 'history')) || fs.existsSync(path.join(d, 'state.json'))) || platform.telemetryDirs()[0];

function knownColumns(dir) {
  const st = readJson(path.join(dir, 'state.json'));
  if (st && Array.isArray(st.csvColumns)) return st.csvColumns;
  try {
    const f = fs.readdirSync(path.join(dir, 'history')).filter((n) => /^\d{4}-\d\d-\d\d\.csv$/.test(n)).sort().pop();
    if (f) return String(readText(path.join(dir, 'history', f)) || '').split(/\r?\n/)[0].split(',').slice(1);
  } catch { /* no history yet */ }
  return [];
}

function normRange(r) {
  const m = /^(\d{1,5})(h|d)$/.exec(r);
  if (!m) return r;
  const hrs = +m[1] * (m[2] === 'd' ? 24 : 1);
  return hrs <= 1 ? '1h' : hrs <= 24 ? '24h' : hrs <= 168 ? '7d' : hrs <= 720 ? '30d' : hrs <= 2160 ? '90d' : 'all';
}

class Hist {
  constructor(from, to, n, want) {
    this.from = from; this.to = to; this.n = Math.max(1, n); this.want = want;
    this.bucketSec = Math.max(1, (to - from) / 1000 / this.n);
    this.sum = Array.from({ length: this.n }, () => new Array(want.length).fill(0));
    this.cnt = Array.from({ length: this.n }, () => new Array(want.length).fill(0));
  }
  addCsv(text, suffix) {
    if (!text) return;
    const lines = text.split(/\r?\n/);
    const cols = lines[0].split(',').map((s) => s.trim());
    const idx = this.want.map((w) => { let k = -1; for (let c = 1; c < cols.length; c++) if (cols[c] === w + suffix) k = c; return k; });
    for (let i = 1; i < lines.length; i++) {
      const p = lines[i].split(',');
      if (p.length < 2) continue;
      const t = parseLocal(p[0]);
      if (!t || t < this.from || t > this.to) continue;
      let b = Math.floor((t - this.from) / 1000 / this.bucketSec);
      if (b >= this.n) b = this.n - 1;
      if (b < 0) continue;
      this.want.forEach((w, k) => {
        const c = idx[k];
        if (c < 0 || c >= p.length || p[c].trim() === '') return;
        const v = Number(p[c]);
        if (!Number.isFinite(v)) return;
        if ((w.endsWith('_load') || w.endsWith('_pct')) && (v < 0 || v > 100)) return;   // the collector once wrote 6e10
        this.sum[b][k] += v; this.cnt[b][k]++;
      });
    }
  }
  result() {
    const t = []; const series = this.want.map(() => []);
    for (let b = 0; b < this.n; b++) {
      if (!this.cnt[b].some((c) => c > 0)) continue;
      t.push(isoLocal(new Date(this.from.getTime() + (b + 0.5) * this.bucketSec * 1000)));
      this.want.forEach((_, k) => series[k].push(this.cnt[b][k] > 0 ? Math.round(this.sum[b][k] / this.cnt[b][k] * 100) / 100 : null));
    }
    return { t, series };
  }
}

async function history(query, now = new Date()) {
  const range = normRange(query.get('range') || '24h');
  if (!(range in SPANS)) return { ok: false, message: 'range must be 1h, 24h, 7d, 30d, 90d or all', code: 400 };
  const dir = dataDir();
  const known = knownColumns(dir);
  let series = (query.get('series') || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!series.length) series = ['cpu_temp', 'cpu_load', 'gpu_temp', 'gpu_load', 'gpu_power', 'ram_used_gb'].filter((c) => known.includes(c));
  const bad = series.filter((s) => !/^[a-z0-9_]{1,40}$/.test(s) || !known.includes(s));
  if (bad.length || series.length > 12) return { ok: false, message: 'unknown series: ' + bad.join(', '), known, code: 400 };
  return cached(`hist|${dir}|${range}|${series.join(',')}`, range === '1h' || range === '24h' ? 10000 : 120000, () => {
    const to = now; const histDir = path.join(dir, 'history');
    let from, h, source;
    if (range === '90d' || range === 'all') {
      const text = readText(path.join(histDir, 'daily-summary.csv'));
      if (range === 'all') {
        const first = text ? parseLocal((text.split(/\r?\n/)[1] || '').split(',')[0]) : null;
        from = first || new Date(to.getTime() - 90 * 86400000);
      } else { from = new Date(to.getTime() - 90 * 86400000); from.setHours(0, 0, 0, 0); }
      h = new Hist(from, to, 600, series);
      if (text) h.addCsv(text, '_avg');
      h.addCsv(readText(path.join(histDir, ymd(to) + '.csv')), '');   // today is not in the summary yet
      source = 'daily-summary';
    } else {
      from = new Date(to.getTime() - SPANS[range] * 86400000);
      h = new Hist(from, to, 600, series);
      for (let d = new Date(from.getFullYear(), from.getMonth(), from.getDate()); d <= to; d.setDate(d.getDate() + 1)) h.addCsv(dayCsv(histDir, d), '');
      source = 'raw-10s';
    }
    const r = h.result();
    const out = {}; series.forEach((s, i) => { out[s] = r.series[i]; });
    return { ok: true, range, source, from: isoLocal(from), to: isoLocal(to), stepSec: Math.floor(h.bucketSec), points: r.t.length, columns: known, t: r.t, series: out };
  });
}

module.exports = { history, Hist, normRange, knownColumns, dataDir };
