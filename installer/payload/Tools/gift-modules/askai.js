/* PC Manager: "Ask my local AI" hand-off.
   This module runs NO AI and makes no network calls of its own. It only writes a plain-text summary
   of the PC's own data (health, temperatures, crashes) and hands it to the local AI {{OWNER_NAME_JS}} already has:
   VS Code + Continue + Ollama on 127.0.0.1:11434.
   - With the helper add-on (askai-server-snippet.ps1): POST /api/askai { kind, text } writes
     <Developer>\AI\Ask-AI\question.md and opens it in VS Code.
   - Without it: "Copy summary" puts the same text on the clipboard.
   Adds: a card at the top of the AI page (#ai), an "Ask AI about this" link in Diagnostics (#diag)
   and in every opened crash in Stats > Crash history (.crash-detail). */
(() => {
  'use strict';

  // Developer folder (on the second drive): the helper fills the hg-devdir meta tag when it serves the page.
  const DEV_DIR = (function () { try { var m = document.querySelector('meta[name="hg-devdir"]'); var v = m && m.getAttribute('content'); if (v && v.indexOf('__') !== 0) return v; } catch (e) { } return 'Developer'; })();
  const QUESTION_PATH = DEV_DIR + '\\AI\\Ask-AI\\question.md';
  const KINDS = {
    health: { label: 'Explain my PC health', q: 'Explain my PC health in simple words. What looks good, what (if anything) needs attention, and what should I do about it? Use the data below.' },
    crash: { label: 'Why did my PC crash?', q: 'Why did my PC crash or restart? Use the crash details and the readings below. Tell me the most likely cause in simple words, how sure we can be, and the steps to try in order.' },
    temps: { label: 'Explain my temps', q: 'Explain my temperatures. Are the processor, graphics card and drives at healthy temperatures for these parts? What are normal idle and gaming ranges for my processor and graphics card? Use the data below.' }
  };
  const isObj = v => v != null && typeof v === 'object';
  const num = v => (v == null || v === '' || !isFinite(+v)) ? null : +v;
  function t2(c) { // both units, in the order chosen in Settings
    c = num(c); if (c == null) return 'no reading';
    const C = Math.round(c) + ' °C', F = Math.round(c * 9 / 5 + 32) + ' °F';
    let order = 'C'; try { order = window.HGCustomize ? window.HGCustomize.get('ui.tempOrder') : 'C'; } catch { /* default */ }
    return order === 'F' ? F + ' / ' + C : C + ' / ' + F;
  }
  const fanLabel = n => { try { return typeof window.HGFanName === 'function' ? window.HGFanName(n) : n; } catch { return n; } };
  const ctx = () => window.HGctx || null;
  function withTimeout(p, ms) { return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout')), ms); Promise.resolve(p).then(v => { clearTimeout(t); res(v); }, e => { clearTimeout(t); rej(e); }); }); }
  async function getJ(path, ms) { const c = ctx(); if (!c || !c.online) return null; try { return await withTimeout(c.api.get(path), ms || 8000); } catch { return null; } }
  function toast(m) { try { const c = ctx(); if (c && c.toast) c.toast(m); } catch { /* ignore */ } }
  function clean(s) { return String(s == null ? '' : s).replace(/[\u2013\u2014]/g, '-').replace(/\u0000/g, ''); }

  /* ---------- the summary ---------- */
  async function buildSummary(kind, extra) {
    const k = KINDS[kind] || KINDS.health;
    const c = ctx();
    const [health, crashes, sensorsApi] = await Promise.all([
      kind === 'temps' ? Promise.resolve(null) : getJ('/api/health', 30000),
      getJ('/api/crashes?range=30d', 10000),
      c && c.sensors && c.sensors() ? Promise.resolve(null) : getJ('/api/sensors', 6000)
    ]);
    const st = c && c.status ? c.status() : null;
    const se = (c && c.sensors && c.sensors()) || sensorsApi;
    const L = [];
    L.push('# Question for my local AI', '');
    L.push(k.q, '');
    L.push('How to ask: in VS Code press Ctrl+A to select this whole file, then Ctrl+L to send it to Continue, then type "Answer the question in this file" and press Enter.', '');
    L.push('## About me and this PC', '');
    L.push('- I am {{OWNER_NAME_JS}}. Please explain simply.');
    L.push('- PC: {{CPU_NAME_JS}}, {{GPU_FULL_JS}} {{GPU_VRAM_JS}}, {{RAM_DESC_JS}}, {{BOARD_NAME_JS}}, {{OS_NAME_JS}}. Games are on drive {{GAMES_DRIVE_JS}}.');
    L.push('- This data comes from "PC Manager", the PC dashboard my friend Hari built. Its raw data is in ' + DEV_DIR + '\\Start Here\\app\\telemetry\\ (live.json, history\\*.csv, crashes\\).');
    L.push('- Snapshot taken: ' + new Date().toLocaleString(), '');

    L.push('## Right now', '');
    if (se && isObj(se.cpu)) L.push('- Processor: ' + t2(se.cpu.packageTemp) + ', ' + (num(se.cpu.load) != null ? Math.round(se.cpu.load) + '% busy' : 'load unknown') + (num(se.cpu.packagePower) != null ? ', ' + Math.round(se.cpu.packagePower) + ' W' : '') + '. (Safe limit: about 89 °C / 192 °F; the app warns above 80 °C / 176 °F.)');
    else if (st && st.cpu) L.push('- Processor: ' + t2(st.cpu.tempC) + ', ' + (num(st.cpu.loadPct) != null ? st.cpu.loadPct + '% busy' : 'load unknown'));
    if (se && isObj(se.gpu)) L.push('- Graphics card: ' + t2(se.gpu.temp) + (num(se.gpu.hotspot) != null ? ' (hotspot ' + t2(se.gpu.hotspot) + ')' : '') + ', ' + (num(se.gpu.load) != null ? Math.round(se.gpu.load) + '% busy' : 'load unknown') + (num(se.gpu.power) != null ? ', ' + Math.round(se.gpu.power) + ' W of ' + Math.round(se.gpu.powerLimit || 250) + ' W limit' : '') + (num(se.gpu.vramUsedMB) != null ? ', video memory ' + se.gpu.vramUsedMB + ' of ' + se.gpu.vramTotalMB + ' MB' : '') + '. (The app warns above 78 °C / 172 °F.)');
    else if (st && st.gpu) L.push('- Graphics card: ' + t2(st.gpu.tempC) + ', ' + (st.gpu.utilPct != null ? st.gpu.utilPct + '% busy' : '') + (st.gpu.driver ? ', driver ' + st.gpu.driver : ''));
    if (se && isObj(se.ram)) L.push('- Memory: ' + se.ram.usedGB + ' of ' + se.ram.totalGB + ' GB used (' + se.ram.loadPct + '%)');
    else if (st && st.ram) L.push('- Memory: ' + st.ram.usedGB + ' of ' + st.ram.totalGB + ' GB used');
    if (se && Array.isArray(se.drives)) se.drives.forEach(d => L.push('- Drive ' + (d.letters || []).join(' ') + ' ' + clean(d.name) + ': ' + Math.round(d.freeGB) + ' GB free of ' + Math.round(d.totalGB) + ' GB, ' + t2(d.temp) + (d.lifePct != null ? ', health ' + d.lifePct + '%' : '')));
    else if (st && Array.isArray(st.drives)) st.drives.forEach(d => L.push('- Drive ' + d.letter + ': ' + Math.round(d.freeGB) + ' GB free of ' + Math.round(d.totalGB) + ' GB'));
    const fans = [];
    if (se && se.motherboard && Array.isArray(se.motherboard.fans)) se.motherboard.fans.forEach(f => { if (num(f.rpm)) fans.push(fanLabel(f.name) + ' ' + Math.round(f.rpm) + ' RPM'); });
    if (se && se.gpu && Array.isArray(se.gpu.fans)) se.gpu.fans.forEach(f => fans.push(fanLabel(f.name) + ' ' + (num(f.rpm) != null ? Math.round(f.rpm) + ' RPM' : 'no reading')));
    if (fans.length) L.push('- Fans: ' + fans.join(', '));
    if (st && st.uptime) L.push('- Time on since last start: ' + st.uptime);
    if (se && se.session && se.session.active) L.push('- Gaming right now for ' + Math.round(se.session.minutes) + ' min');   // never a game title in AI context
    if (!se && !st) L.push('- (Live readings were not available when this was made.)');
    L.push('');

    if (health && Array.isArray(health.checks)) {
      const bad = health.checks.filter(x => x.status === 'warn' || x.status === 'fail');
      L.push('## Health check (' + health.checks.length + ' checks, ' + bad.length + ' need attention)', '');
      health.checks.forEach(x => L.push('- [' + String(x.status || '').toUpperCase() + '] ' + clean(x.name) + ': ' + clean(x.value) + (x.status !== 'ok' && x.meaning ? '. ' + clean(x.meaning) : '')));
      L.push('');
    }

    const list = crashes && Array.isArray(crashes.crashes) ? crashes.crashes.filter(x => !x.simulated) : null;
    if (list) {
      L.push('## Crashes and unexpected restarts (last 30 days)', '');
      if (!list.length) L.push('- None recorded.');
      list.slice(0, 8).forEach(x => L.push('- ' + clean(x.time) + ': ' + clean(x.type || 'crash') + (x.likelyCause ? '. Likely cause: ' + clean(x.likelyCause) + (x.confidence ? ' (' + x.confidence + ' confidence)' : '') : '') + (x.bugcheck ? '. Blue screen code ' + clean(x.bugcheck) : '') + (x.app ? '. App: ' + clean(x.app) : '')));
      L.push('');
    }
    if (extra) { L.push('## What I was looking at in the app', '', clean(extra).slice(0, 6000), ''); }
    L.push('## How to read this', '');
    L.push('- Temperatures: most desktop processors idle around 35 to 55 °C (95 to 131 °F), game around 60 to 85 °C (140 to 185 °F) and slow down near their limit (often 90 to 100 °C, 194 to 212 °F). Graphics cards idle around 30 to 45 °C (86 to 113 °F) and game around 60 to 80 °C (140 to 176 °F).');
    L.push('- Crash types: "hard reset/power loss" means it switched off without warning (power, PSU or overheating), "BSOD" is a blue screen with a code, "WHEA" is a hardware error (often RAM/EXPO or CPU), "GPU driver crash" is a graphics driver reset.');
    return L.join('\n');
  }

  /* ---------- hand-off ---------- */
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
    try {
      const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
    } catch { return false; }
  }
  // The helper only accepts small request bodies (4 KB), so the text goes in 1000-character parts.
  async function sendToHelper(c, kind, text) {
    const post = b => withTimeout(c.api.post('/api/askai', b), 15000);
    const b = await post({ op: 'begin', kind });
    if (!b || !b.ok || !b.id) return null;
    const parts = [];
    for (let i = 0; i < text.length && parts.length < 64; i += 1000) parts.push(text.slice(i, i + 1000));
    for (let i = 0; i < parts.length; i++) { const r = await post({ op: 'part', id: b.id, i, data: parts[i] }); if (!r || !r.ok) return null; }
    return post({ op: 'end', id: b.id, open: true });
  }
  let busy = false;
  async function ask(kind, extra, statusEl) {
    if (busy) return; busy = true;
    const say = m => { if (statusEl) statusEl.textContent = m; };
    say('Collecting your PC data...');
    try {
      const text = await buildSummary(kind, extra);
      const c = ctx();
      let r = null;
      if (c && c.online) { try { r = await sendToHelper(c, kind, text); } catch { r = null; } }
      if (r && r.ok) {
        const m = r.opened ? 'Opened question.md in VS Code. Press Ctrl+A, then Ctrl+L, then ask.' : 'Saved question.md. ' + (r.message || 'Open it in VS Code, press Ctrl+A, then Ctrl+L.');
        say(m); toast(m);
      } else {
        const ok = await copyText(text);
        const m = ok ? 'Copied the summary. Open VS Code, press Ctrl+L and paste it with Ctrl+V.' : 'Could not copy automatically. Use "Copy summary" again.';
        say(m); toast(m);
      }
    } catch (e) { say('Something went wrong making the summary.'); }
    finally { busy = false; }
  }
  async function copyOnly(kind, statusEl) {
    const text = await buildSummary(kind);
    const ok = await copyText(text);
    const m = ok ? 'Summary copied. In VS Code press Ctrl+L and paste with Ctrl+V.' : 'Could not copy. Your browser blocked the clipboard.';
    if (statusEl) statusEl.textContent = m; toast(m);
  }

  /* ---------- UI ---------- */
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function info(id, text) {
    const c = ctx();
    try { if (c && c.info) { const r = c.info('askai.' + id, text); if (r && r.nodeType === 1) return r; } } catch { /* fall back */ }
    const b = el('button', 'hg-askai-i', 'ⓘ'); b.type = 'button'; b.title = text; b.setAttribute('aria-label', text); return b;
  }
  function aiCard() {
    const ai = document.getElementById('ai');
    if (!ai || ai.querySelector('.hg-askai')) return;
    const card = el('section', 'hg-askai');
    card.setAttribute('aria-labelledby', 'hg-askai-h');
    const head = el('div', 'hg-askai-head');
    const h = el('h3', null, 'Ask my local AI'); h.id = 'hg-askai-h';
    head.append(h, info('card', 'Makes a plain summary of your PC data (health, temperatures, crashes) and opens it in VS Code, where your local AI (Continue with Qwen3 8B through the AI program, Ollama) can read it. Nothing leaves this PC and this app runs no AI itself.'));
    const p = el('p', 'hg-askai-p');
    p.append('Pick a question. PC Manager writes your PC data into ', Object.assign(el('code', null, 'question.md in your AI folder'), { title: QUESTION_PATH }), ' and opens it in VS Code. Then press ', el('kbd', null, 'Ctrl'), '+', el('kbd', null, 'A'), ' and ', el('kbd', null, 'Ctrl'), '+', el('kbd', null, 'L'), ' and ask.');
    const row = el('div', 'hg-askai-row');
    const status = el('p', 'hg-askai-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    Object.keys(KINDS).forEach((k, i) => {
      const b = el('button', 'act' + (i === 0 ? ' primary' : ''), KINDS[k].label); b.type = 'button';
      b.addEventListener('click', () => ask(k, null, status));
      row.append(b);
    });
    const cp = el('button', 'act', 'Copy summary'); cp.type = 'button';
    cp.addEventListener('click', () => { copyOnly('health', status).catch(() => { status.textContent = 'Could not make the summary. Try again in a moment.'; }); });
    row.append(cp, info('copy', 'Copies the same summary to the clipboard instead of opening VS Code. Paste it into Continue (Ctrl+L, then Ctrl+V) or anywhere you like.'));
    const tip = el('p', 'hg-askai-tip');
    tip.append('The AI program (Ollama) must be running (open it from the Start menu). In VS Code, ', el('kbd', null, 'Ctrl'), '+', el('kbd', null, 'L'), ' always opens your local AI; type ', el('code', null, '/'), ' there for shortcuts like "Explain this error" and "Make a study plan".');
    card.append(head, p, row, status, tip);
    const svc = (ctx() && ctx().status && ctx().status()) || null;
    if (svc && svc.services && svc.services.ollama === false) status.textContent = 'The AI program (Ollama) is not running right now. Open it from the Start menu first, then ask.';
    const anchor = ai.querySelector('.grid') || ai.querySelector('.lede') || ai.firstElementChild;
    if (anchor && anchor.classList && anchor.classList.contains('grid')) ai.insertBefore(card, anchor);
    else if (anchor) anchor.after(card); else ai.append(card);
  }
  function askLink(kind, getExtra, label) {
    const wrap = el('span', 'hg-askai-linkwrap');
    const b = el('button', 'hg-askai-link', label || 'Ask AI about this'); b.type = 'button';
    const s = el('span', 'hg-askai-mini'); s.setAttribute('role', 'status'); s.setAttribute('aria-live', 'polite');
    b.addEventListener('click', () => ask(kind, getExtra ? getExtra() : null, s));
    wrap.append(b, info('link', 'Opens these details in VS Code so your local AI can explain them. Then press Ctrl+A and Ctrl+L. If that is not set up yet, the summary is copied so you can paste it.'), s);
    return wrap;
  }
  function diagLink() {
    const d = document.getElementById('diag');
    if (!d || d.querySelector('.hg-askai-linkwrap')) return;
    const anchor = d.querySelector('#hc-export');
    const link = askLink('health', () => { const l = d.querySelector('#hc-list'); return l && l.innerText.trim() ? 'Health check as shown in the app:\n' + l.innerText.trim() : null; });
    if (anchor && anchor.parentNode) anchor.parentNode.append(link); else (d.querySelector('.panel') || d).append(link);
  }
  function crashLinks(scope) {
    (scope || document).querySelectorAll('.crash-detail:not([data-askai])').forEach(det => {
      det.setAttribute('data-askai', '1');
      const btn = det.previousElementSibling && det.previousElementSibling.matches('button.crash') ? det.previousElementSibling : null;
      det.append(askLink('crash', () => ((btn ? btn.innerText.trim() + '\n' : '') + det.innerText.replace(/Ask AI about this.*$/s, '').trim()).slice(0, 6000), 'Ask AI about this crash'));
    });
  }
  function watchStats() {
    const s = document.getElementById('stats');
    if (!s || s.__askai) return; s.__askai = true;
    let t = 0;
    new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => crashLinks(s), 250); }).observe(s, { childList: true, subtree: true });
    crashLinks(s);
  }
  function start() {
    aiCard(); diagLink(); watchStats();
    window.addEventListener('hashchange', () => setTimeout(() => { aiCard(); diagLink(); watchStats(); }, 120));
    setTimeout(() => { aiCard(); diagLink(); watchStats(); }, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else setTimeout(start, 0);

  window.HGAskAI = { ask, buildSummary, copy: copyOnly, path: QUESTION_PATH, kinds: Object.keys(KINDS) };
})();
