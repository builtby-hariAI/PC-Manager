// Built by Hari - MIT License
'use strict';
// Help page data: Report a problem (a GitHub issue opened with the report prefilled), Ask HariAI (when it is running; otherwise
// the Get HariAI card), and the Discord link (a setting, empty until Hari has a server).
// The issue text holds only app version, Windows version, RAM and the health summary. No user name, PC name, paths or game titles,
// and nothing is sent anywhere: the page opens the prefilled issue in the browser and the user presses Submit.
const fs = require('fs');
const os = require('os');
const path = require('path');
const settings = require('../settings');
const hariai = require('./hariai');

const REPO = 'https://github.com/builtby-hariAI/PC-Manager';
const DISCORD_RX = /^https:\/\/(discord\.gg\/[A-Za-z0-9-]{2,40}|discord\.com\/invite\/[A-Za-z0-9-]{2,40})$/;
const PLACEHOLDER = 'https://discord.gg/your-invite';

// pure
function healthLines(health, max = 12) {
  const checks = health && Array.isArray(health.checks) ? health.checks : [];
  const bad = checks.filter((k) => k && (k.status === 'warn' || k.status === 'fail'));
  const out = bad.slice(0, max).map((k) => `- [${String(k.status).toUpperCase()}] ${String(k.name || k.id || '').slice(0, 60)}: ${String(k.value == null ? '' : k.value).slice(0, 80)}`);
  if (checks.length && !bad.length) out.push('- All health checks passed.');
  if (!checks.length) out.push('- (health check not run)');
  return out;
}

function issueUrl({ version, health, what = '', sys = {} }) {
  const s = { windows: `${os.version()} ${os.release()}`, ramGB: (os.totalmem() / 1024 ** 3).toFixed(1), ...sys };
  const body = [
    '**What happened?**', what || '(describe the problem here)', '',
    '**What did you expect?**', '', '',
    '---', `PC Manager ${version}`, `Windows: ${s.windows}`, `RAM: ${s.ramGB} GB`, '', '**Health summary**', ...healthLines(health),
  ].join('\n');
  const q = new URLSearchParams({ title: 'Problem: ', body, labels: 'bug' });
  return `${REPO}/issues/new?${q.toString().replace(/\+/g, '%20')}`;
}

function discordUrl(ui = settings.load().ui) {
  const v = ui && ui['ui.discordUrl'];
  return typeof v === 'string' && DISCORD_RX.test(v.trim()) ? v.trim() : null;
}

function hariaiState(kit) {
  const app = kit && kit.findApp('hariai');
  if (app) return { installed: true, running: true };
  const la = process.env.LOCALAPPDATA || '';
  const installed = ['HariAI', 'Programs/HariAI'].some((p) => fs.existsSync(path.join(la, p)));
  return { installed, running: false };
}
const loadKit = () => { try { return require('../../vendor/hari-app-kit/packages/local-api-base'); } catch { return null; } };

function info({ version, health, kit = loadKit() } = {}) {
  const st = hariaiState(kit);
  return {
    ok: true,
    report: { url: issueUrl({ version, health }), label: 'Report a problem' },
    askHariAI: st.running ? { available: true } : { available: false, installed: st.installed, card: hariai.card().card },
    discord: { url: discordUrl(), placeholder: PLACEHOLDER, label: 'Join the Discord' },
  };
}

// Ask HariAI: sends the question plus a small PC Manager summary (stats + health lines) to HariAI's own local API.
async function ask(body, { stats, health, kit = loadKit() } = {}) {
  const q = body && typeof body.question === 'string' ? body.question.trim() : '';
  if (!q || q.length > 1000) return { ok: false, message: 'Type a question first (up to 1000 characters).', code: 400 };
  if (!kit || !kit.findApp('hariai')) return hariai.card();
  try {
    const r = await kit.call('hariai', 'ask', { method: 'POST', body: { question: q, source: 'pc-manager', context: { stats: stats || null, health: healthLines(health, 20) } }, timeout: 60000 });
    return { ok: true, answer: r && (r.answer || r.text) ? String(r.answer || r.text) : '', raw: undefined };
  } catch (e) {
    return { ok: false, message: e && e.status === 404 ? 'This version of HariAI cannot answer from here yet.' : 'HariAI did not answer. Is it running?' };
  }
}

module.exports = { info, ask, issueUrl, healthLines, discordUrl, REPO, DISCORD_RX };
