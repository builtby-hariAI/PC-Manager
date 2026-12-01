'use strict';
// Off-screen check of the paged Settings. Never shows a window (show:false, x:-10000) and uses a throwaway user-data dir.
// Run:  node_modules/.bin/electron scripts/settings-shots.js [outDir]
// For every topic and page at 1920x1080 and 1366x768 it checks: no overflow, no scrollbar, nothing clipped, the page fits
// the panel. Each screenshot is named from the page label read right before the capture (it waits for the view to settle
// and re-reads the label after the capture, so a file never carries another page's name). Also captures the visible
// keyboard focus ring after a Tab key press, in light and dark.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const REPO = path.resolve(__dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(REPO, 'settings-shots'));
const SIZES = [[1920, 1080], [1366, 768]];
const THEME = process.argv[3] === 'dark' ? 'dark' : 'light'; // the theme the page captures and contrast check run in
app.setPath('userData', path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-shots-')), 'ud'));
const page = require(path.join(REPO, 'electron', 'page.js'));

let HTML = '';
const srv = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u === '/' || u === '/index.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(HTML); }
  if (u.startsWith('/theme/')) { const f = path.join(REPO, 'electron', u); if (fs.existsSync(f)) { res.writeHead(200, { 'content-type': f.endsWith('.css') ? 'text/css' : 'font/woff2' }); return res.end(fs.readFileSync(f)); } }
  if (u === '/api/settings') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"settings":{"ui":{}}}'); }
  res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}');
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

// In-page helpers (run inside the window).
const HELPERS = `(() => {
  const root = () => document.querySelector('.hg-settings .hg-settings');
  const label = () => { const m = /Page (\\d+) of (\\d+)/.exec(root().querySelector('.hg-settings-pagelabel').textContent); return m ? { p: +m[1], n: +m[2] } : { p: 1, n: 1 }; };
  const raf = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const docOverflow = () => ({ sh: document.documentElement.scrollHeight, ih: window.innerHeight, sw: document.documentElement.scrollWidth, iw: window.innerWidth });
  const problems = (tag) => {
    const r0 = root(), prob = [];
    const panel = r0.querySelector('.hg-settings-panel'), pr = panel.getBoundingClientRect();
    r0.querySelectorAll('.hg-settings-page *').forEach(el => {
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) return;
      if (r.bottom > pr.bottom + 1.5 || r.right > pr.right + 1.5 || r.left < pr.left - 1.5) prob.push(tag + ' sticks out: ' + el.tagName + '.' + String(el.className).slice(0, 40));
    });
    r0.querySelectorAll('*').forEach(el => {
      if (el.closest('.hg-settings-measure,.hg-settings-src,.hg-settings-sr') || el.type === 'file' || el.closest('svg')) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.display === 'inline') return;
      if ((el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) || (el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0 && cs.overflowY !== 'visible'))
        prob.push(tag + ' clips content: ' + el.tagName + '.' + String(el.className).slice(0, 40));
      if (/(auto|scroll)/.test(cs.overflowX + cs.overflowY)) prob.push(tag + ' has scroll overflow: ' + el.className);
    });
    const d = docOverflow();
    if (d.sh > d.ih + 1 || d.sw > d.iw + 1) prob.push(tag + ' document scrolls: ' + JSON.stringify(d));
    const pager = r0.querySelector('.hg-settings-pager').getBoundingClientRect();
    if (pager.bottom > window.innerHeight + 1 || pager.top < pr.bottom - 1.5) prob.push(tag + ' pager misplaced');
    return prob;
  };
  // how much of the panel the page leaves empty (px), and the panel height
  const slack = () => { const r0 = root(), pn = r0.querySelector('.hg-settings-panel').getBoundingClientRect(), pg = r0.querySelector('.hg-settings-page'); const last = pg.lastElementChild; return { slack: Math.round(pn.bottom - (last ? last.getBoundingClientRect().bottom : pn.top)), panel: Math.round(pn.height) }; };
  // WCAG contrast of every piece of text on the page: colour over the nearest opaque backgrounds (alpha composited)
  const parse = c => { const m = /rgba?\\(([^)]+)\\)/.exec(c); if (!m) return null; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const bgOf = el => { const stack = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; } } let b = { r: 255, g: 255, b: 255, a: 1 }; for (let i = stack.length - 1; i >= 0; i--) b = over(stack[i], b); return b; };
  const contrast = (tag) => {
    const out = [];
    root().querySelectorAll('*').forEach(el => {
      if (el.closest('.hg-settings-measure,.hg-settings-src,.hg-settings-sr') || el.disabled || el.closest('svg')) return;
      const own = Array.from(el.childNodes).filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
      if (!own || !el.getClientRects().length) return;
      const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.opacity === '0') return;
      const fg0 = parse(cs.color); if (!fg0) return;
      const bg = bgOf(el), fg = over(fg0, bg);
      const L1 = lum(fg), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      const px = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight, 10) >= 700;
      const need = (px >= 24 || (px >= 18.66 && bold)) ? 3 : 4.5;
      if (ratio < need) out.push(tag + ' low contrast ' + ratio.toFixed(2) + ' (<' + need + '): "' + own.slice(0, 30) + '" ' + el.tagName + '.' + String(el.className).slice(0, 30));
    });
    return out;
  };
  window.__h = { root, label, raf, problems, slack, docOverflow, contrast };
  return true;
})()`;

async function settle(wc, want) {
  // wait until the label (and the selected tab) match and stay put for two frames
  for (let i = 0; i < 80; i++) {
    const s = await wc.executeJavaScript('(async()=>{await window.__h.raf();const l=window.__h.label();const t=document.querySelector(".hg-settings .hg-settings-tab[aria-selected=true]");return {p:l.p,n:l.n,topic:t&&t.getAttribute("data-topic")}})()');
    if ((!want.topic || s.topic === want.topic) && (!want.p || s.p === want.p)) { await sleep(60); const s2 = await wc.executeJavaScript('(()=>{const l=window.__h.label();return {p:l.p,n:l.n}})()'); if (s2.p === s.p && s2.n === s.n) return s; }
    await sleep(40);
  }
  throw new Error('view did not settle on ' + JSON.stringify(want));
}

async function shoot(wc, file) {
  const img = await wc.capturePage();
  fs.writeFileSync(file, img.toPNG());
}

async function runSize(w, h) {
  const dir = path.join(OUT, w + 'x' + h);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const win = new BrowserWindow({ show: false, x: -10000, y: -10000, width: w, height: h, useContentSize: true, frame: false });
  const wc = win.webContents;
  await win.loadURL('http://127.0.0.1:' + srv.address().port + '/');
  await sleep(1500);
  await wc.executeJavaScript("(function(){var b=[...document.querySelectorAll('button')].find(function(x){return /Let's go/.test(x.textContent)});if(b)b.click();true})()");
  await sleep(2500);
  await wc.executeJavaScript("(function(){var k=[...document.querySelectorAll('button')].find(function(x){return /Skip tour/.test(x.textContent)});if(k)k.click();true})()");
  // the window frame can make the inner size a few px off: nudge until it is exactly w x h
  outer: for (let dx = 0; dx >= -4; dx--) for (let dy = 0; dy >= -4; dy--) { win.setContentSize(w + dx, h + dy); await sleep(120); const sz = await wc.executeJavaScript('[innerWidth,innerHeight]'); if (sz[0] === w && sz[1] === h) break outer; }
  const inner = await wc.executeJavaScript('[innerWidth,innerHeight]');
  await wc.executeJavaScript('location.hash="#settings"; true');
  await sleep(3000);
  if (!(await wc.executeJavaScript('!!document.querySelector(".hg-settings .hg-settings")'))) { win.destroy(); return { error: 'settings view did not render', inner }; }
  await wc.executeJavaScript(HELPERS);
  const rep = { inner, topics: [], problems: [], contrast: [], files: 0 };
  await wc.executeJavaScript(`document.documentElement.setAttribute('data-theme','${THEME}'); true`); await sleep(300);
  const tabs = await wc.executeJavaScript('[...document.querySelectorAll(".hg-settings .hg-settings-tab")].map(t=>({id:t.getAttribute("data-topic"),label:t.textContent.trim()}))');
  rep.tabRows = await wc.executeJavaScript('new Set([...document.querySelectorAll(".hg-settings .hg-settings-tab")].map(t=>Math.round(t.getBoundingClientRect().top))).size');
  rep.problems.push(...await wc.executeJavaScript('window.__h.problems("initial")'));
  for (const t of tabs) {
    await wc.executeJavaScript(`document.querySelector('.hg-settings .hg-settings-tab[data-topic="${t.id}"]').click(); true`);
    let s = await settle(wc, { topic: t.id, p: 1 });
    const n = s.n, entry = { id: t.id, label: t.label, pages: n, slack: [] };
    for (let p = 1; p <= n; p++) {
      if (p > 1) { await wc.executeJavaScript(`document.querySelector('.hg-settings .hg-settings-pgbtn:last-child').click(); true`); await settle(wc, { topic: t.id, p }); }
      // read the label, capture, read it again: a file is only written under the page it really shows
      let ok = false;
      for (let tries = 0; tries < 5 && !ok; tries++) {
        const a = await wc.executeJavaScript('window.__h.label()');
        const img = await wc.capturePage();
        const b = await wc.executeJavaScript('window.__h.label()');
        if (a.p === p && b.p === p && a.n === n && b.n === n) { fs.writeFileSync(path.join(dir, `${t.id}-p${p}of${n}.png`), img.toPNG()); rep.files++; ok = true; }
        else await settle(wc, { topic: t.id, p });
      }
      if (!ok) rep.problems.push(`${t.id} p${p}/${n}: could not capture a stable page`);
      rep.problems.push(...await wc.executeJavaScript(`window.__h.problems(${JSON.stringify(t.id + ' p' + p + '/' + n)})`));
      rep.contrast.push(...await wc.executeJavaScript(`window.__h.contrast(${JSON.stringify(t.id + ' p' + p + '/' + n)})`));
      entry.slack.push((await wc.executeJavaScript('window.__h.slack()')).slack);
    }
    // Previous walks back to page 1
    for (let p = n; p > 1; p--) { await wc.executeJavaScript(`document.querySelector('.hg-settings .hg-settings-pgbtn:first-child').click(); true`); await settle(wc, { topic: t.id, p: p - 1 }); }
    rep.topics.push(entry);
  }
  rep.panel = (await wc.executeJavaScript('window.__h.slack()')).panel;
  rep.lock = await wc.executeJavaScript('document.documentElement.classList.contains("hg-settings-lock")');
  rep.finalDoc = await wc.executeJavaScript('window.__h.docOverflow()');

  // keyboard focus ring: first Tab press after landing on the page, light and dark
  rep.focus = {};
  for (const theme of ['light', 'dark']) {
    await wc.executeJavaScript(`document.documentElement.setAttribute('data-theme','${theme}'); document.activeElement && document.activeElement.blur && document.activeElement.blur(); document.querySelector('.hg-settings .hg-settings-tab[data-topic="${tabs[0].id}"]').click(); true`);
    await settle(wc, { topic: tabs[0].id, p: 1 });
    await wc.executeJavaScript('document.body.focus(); window.scrollTo(0,0); true');
    // real key events, so :focus-visible applies. The window is hidden and off-screen; wc.focus() only gives the page
    // itself focus (otherwise :focus never matches). Tab until the first topic tab has it (at most 30 presses).
    wc.focus(); await sleep(150);
    for (let k = 0; k < 30; k++) {
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' }); await sleep(100);
      if (await wc.executeJavaScript(`!!document.activeElement && document.activeElement.classList.contains('hg-settings-tab')`)) break;
    }
    const f = await wc.executeJavaScript(`(()=>{const e=document.activeElement;if(!e||e===document.body)return null;const cs=getComputedStyle(e);return {doc:document.hasFocus(),tag:e.tagName,cls:String(e.className).slice(0,40),inSettings:!!e.closest('.hg-settings'),fv:e.matches(':focus-visible'),outlineStyle:cs.outlineStyle,outlineWidth:cs.outlineWidth,outlineColor:cs.outlineColor,offset:cs.outlineOffset,bg:getComputedStyle(document.body).backgroundColor}})()`);
    rep.focus[theme] = f;
    await shoot(wc, path.join(dir, `focus-${theme}.png`));
  }
  await wc.executeJavaScript(`document.documentElement.setAttribute('data-theme','dark'); true`);
  win.destroy();
  return rep;
}

app.on('window-all-closed', () => {});
process.on('unhandledRejection', e => console.log('UNHANDLED', e && e.message));
app.whenReady().then(async () => {
  let code = 0;
  try {
    HTML = page.build({ file: path.join(REPO, 'installer', 'payload', 'StartHere', 'index.html'), token: 'abc', version: '0.0.0-test', showSplash: false });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    fs.mkdirSync(OUT, { recursive: true });
    const results = {};
    for (const [w, h] of SIZES) results[w + 'x' + h] = await runSize(w, h);
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(results, null, 1));
    for (const k of Object.keys(results)) {
      const r = results[k];
      if (r.error) { console.log(k, 'ERROR', r.error); code = 1; continue; }
      const total = r.topics.reduce((a, t) => a + t.pages, 0);
      console.log(k, 'inner', JSON.stringify(r.inner), 'panel', r.panel, 'topics', r.topics.length, 'pages', total, 'files', r.files, 'tabRows', r.tabRows, 'lock', r.lock, 'problems', r.problems.length, 'lowContrast', r.contrast.length);
      r.contrast.slice(0, 25).forEach(p => console.log('  ~ ' + p));
      console.log('  ' + r.topics.map(t => t.id + ':' + t.pages).join(' '));
      console.log('  focus', JSON.stringify(r.focus));
      r.problems.slice(0, 25).forEach(p => console.log('  - ' + p));
      if (r.problems.length || r.files !== total) code = 1;
    }
  } catch (e) { console.log('FATAL', e.stack); code = 1; }
  srv.close(); app.exit(code);
});
