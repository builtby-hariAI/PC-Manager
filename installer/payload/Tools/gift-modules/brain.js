/* PC Manager: BRAIN view ({{AI_NAME_JS}} > Brain). Browse and search his {{AI_NAME_JS}} vault inside the app. Read-only.
   Data (helper add-on brain-server-snippet.ps1, all on 127.0.0.1):
     GET /api/brain/tree, /api/brain/note?path=, /api/brain/search?q=, /api/brain/recent, /api/brain/version
     POST /api/brain/open {path, app:'obsidian'|'vscode'}
   "Me" panel uses the memory routes from aichat-server-snippet.ps1 when they are live:
     GET /api/ai/memory/today -> {facts, questions}; POST /api/ai/memory/answer {i,q,text}; /keep {id}; /edit {id,text}; /forget {id}
   and falls back to reading 02 Areas/Me/Profile.md and Brain Questions.md through the brain routes.
   Ask about this note: HGAIChat.attach(path) from Talk (aichat.js; or sessionStorage 'hg-chat-attach'), then #aichat.
   Also sets sessionStorage 'hg.ai.attachNote' and fires 'hg:ai-attach-note'. Canvas/Base files, or no Talk: copied as a question.
   Live: polls /api/brain/version every 3 s while the view is visible. Class prefix hg-br-. No em or en dashes in copy. */
(function () {
  'use strict';
  window.HGViews = window.HGViews || {};

  var PROFILE = '02 Areas/Me/Profile.md', QUESTIONS = '02 Areas/Me/Brain Questions.md';
  var HOME = '07 MOCs/Home.md', START = '00 Start Here.md', INDEX = '10 Wiki/index.md';
  var LS = 'hg.brain.v1', POLL_MS = 3000, POLL_BACKOFF = [3000, 5000, 10000];
  var MSG_DOWN = 'Can\'t reach the app right now. It may be restarting.';
  /* 'missing' = the app answered but the note is not there; 'down' = no answer (network error, timeout, restart) */
  function errKind(e) { var m = String(e && e.message || ''); return /not in your vault|not a note path|^Not found$|said 404|said 400/i.test(m) ? 'missing' : 'down'; }
  var FRIENDLY = { 'inbox': 'Inbox', 'projects': 'Projects', 'areas': 'Areas', 'resources': 'Resources', 'archive': 'Archive', 'daily': 'Daily notes',
    'zettelkasten': 'Permanent notes', 'mocs': 'Maps of content', 'skills': 'AI skills', 'ai': 'AI agents', 'wiki': 'AI wiki', 'chats': 'Chats',
    'raw': 'Sources (raw)', 'attachments': 'Attachments', 'templates': 'Templates', 'weekly': 'Weekly notes', 'me': 'Me' };

  /* ---------------- helpers ---------------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function nodash(s) { return String(s == null ? '' : s).replace(/\s*[\u2013\u2014]\s*/g, ', '); }
  function lsGet() { try { return JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch (e) { return {}; } }
  function lsPut(o) { try { var c = lsGet(); for (var k in o) c[k] = o[k]; localStorage.setItem(LS, JSON.stringify(c)); } catch (e) { /* storage full or blocked: fine */ } }
  function SV(p, w) { return '<svg viewBox="0 0 24 24" width="' + (w || 16) + '" height="' + (w || 16) + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>'; }
  var I = {
    brain: SV('<path d="M9 4.5a3 3 0 0 0-5 2.3 3 3 0 0 0-1 5.2 3.2 3.2 0 0 0 2.5 5A3 3 0 0 0 9 19.5V4.5z"/><path d="M15 4.5a3 3 0 0 1 5 2.3 3 3 0 0 1 1 5.2 3.2 3.2 0 0 1-2.5 5A3 3 0 0 1 15 19.5V4.5z"/><path d="M9 4.5a3 3 0 0 1 6 0M9 19.5a3 3 0 0 0 6 0"/>'),
    search: SV('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/>'),
    folder: SV('<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>', 15),
    note: SV('<path d="M7 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-9.5A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5z"/><path d="M14 3.5V8h4"/>', 14),
    table: SV('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 10h17M3.5 15h17M10 4.5v15"/>', 14),
    board: SV('<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/><path d="M10.5 7h4a2 2 0 0 1 2 2v4.5"/>', 14),
    chev: SV('<path d="M9 6l6 6-6 6"/>', 14),
    back: SV('<path d="M15 6l-6 6 6 6"/>', 16),
    obsidian: SV('<path d="M12 2.8l6.5 4.6-1.6 10.1L12 21.2l-4.9-3.7-1.6-10.1z"/><path d="M12 2.8L9.5 12l2.5 9.2M12 2.8l2.6 9.2-2.6 9.2"/>'),
    code: SV('<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>'),
    ask: SV('<path d="M4.5 5.5h15a1.5 1.5 0 0 1 1.5 1.5v8.5a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V17h-1A1.5 1.5 0 0 1 3 15.5V7a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M12 9.2v.1M12 11.5v2.5"/>'),
    link: SV('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>', 14),
    clip: SV('<path d="M20 11.5l-8.3 8.3a5 5 0 0 1-7.1-7.1l8.7-8.7a3.4 3.4 0 0 1 4.8 4.8L9.4 17.5a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/>', 14),
    star: SV('<path d="M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.8l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/>', 14),
    chat: SV('<path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 17h-8l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5z"/>', 14),
    menu: SV('<path d="M4 7h16M4 12h16M4 17h10"/>'),
    x: SV('<path d="M6 6l12 12M18 6L6 18"/>', 14)
  };
  function relTime(ms) {
    if (!ms) return '';
    var d = (Date.now() - ms) / 1000;
    if (d < 45) return 'just now';
    if (d < 3600) return Math.round(d / 60) + ' min ago';
    if (d < 86400) return Math.round(d / 3600) + ' h ago';
    if (d < 172800) return 'yesterday';
    if (d < 7 * 86400) return Math.round(d / 86400) + ' days ago';
    var dt = new Date(ms); return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: dt.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  }
  function friendlySeg(seg, depth) {
    var bare = String(seg).replace(/^\d+\s+/, ''), k = bare.toLowerCase();
    if (depth && k === 'wiki') return 'Pages';   /* 10 Wiki/wiki/... reads "AI wiki / Pages" */
    return FRIENDLY[k] || bare;
  }
  function friendlyFolder(path) { return path ? path.split('/').map(function (s, i) { return friendlySeg(s, i); }).join(' / ') : 'Vault'; }
  function baseName(p) { var n = String(p || '').split('/').pop(); return n.replace(/\.md$/i, ''); }
  function slug(s) { return String(s || '').toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 80); }
  function todayKey() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function kindIcon(k) { return k === 'base' ? I.table : k === 'canvas' ? I.board : I.note; }
  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t).then(function () { return true; }, function () { return legacyCopy(t); });
    return Promise.resolve(legacyCopy(t));
  }
  function legacyCopy(t) { try { var a = document.createElement('textarea'); a.value = t; a.setAttribute('readonly', ''); a.style.position = 'fixed'; a.style.opacity = '0'; document.body.appendChild(a); a.select(); var ok = document.execCommand('copy'); a.remove(); return ok; } catch (e) { return false; } }

  /* ---------------- markdown (Obsidian flavoured, everything escaped; no raw HTML) ---------------- */
  function Renderer(resolve) { this.resolve = resolve; }
  Renderer.prototype.inline = function (s) {
    var ph = [], self = this;
    function keep(html) { ph.push(html); return '\u0000' + (ph.length - 1) + '\u0000'; }
    s = String(s);
    s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, function (m, t, c) { return keep('<code>' + esc(c.trim()) + '</code>'); });
    s = s.replace(/(!?)\[\[([^\]\n]+?)\]\]/g, function (m, bang, inner) {
      var bar = inner.indexOf('|'), target = bar >= 0 ? inner.slice(0, bar) : inner, alias = bar >= 0 ? inner.slice(bar + 1) : '';
      target = target.replace(/\\$/, '');
      var hash = target.search(/[#^]/), file = hash >= 0 ? target.slice(0, hash) : target, head = hash >= 0 ? target.slice(hash + 1) : '';
      var path = file ? self.resolve(file.trim()) : '__self__';
      var label = alias || (file ? baseName(file) + (head ? ' > ' + head.replace(/^\^/, '') : '') : head);
      if (bang) return keep('<a href="#" class="hg-br-embed' + (path ? '' : ' hg-br-miss') + '" data-to="' + esc(path || '') + '" data-h="' + esc(head) + '" title="Embedded: ' + esc(file || head) + '">' + I.clip + '<span>' + esc(label) + '</span></a>');
      if (!path) return keep('<span class="hg-br-wl hg-br-miss" title="No note with this name yet">' + esc(label) + '</span>');
      return keep('<a href="#" class="hg-br-wl" data-to="' + esc(path) + '" data-h="' + esc(head) + '">' + esc(label) + '</a>');
    });
    s = s.replace(/!\[([^\]\n]*)\]\(([^)\s]+)[^)]*\)/g, function (m, alt, url) { return keep('<span class="hg-br-embed hg-br-ext" title="' + esc(url) + '">' + I.clip + '<span>' + esc(alt || 'image') + '</span></span>'); });
    s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, function (m, txt, url) {
      if (/^https?:\/\//i.test(url)) return keep('<a class="hg-br-ext" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer" title="' + esc(url) + '">' + esc(txt) + '</a>');
      var u = url; try { u = decodeURIComponent(url); } catch (e) { /* keep */ }
      if (/\.md(#.*)?$/i.test(u) || !/[:]/.test(u)) { var hp = u.split('#'), p = self.resolve(hp[0]); if (p) return keep('<a href="#" class="hg-br-wl" data-to="' + esc(p) + '" data-h="' + esc(hp[1] || '') + '">' + esc(txt) + '</a>'); }
      return keep('<span class="hg-br-wl hg-br-miss" title="' + esc(url) + '">' + esc(txt) + '</span>');
    });
    s = s.replace(/<!--[\s\S]*?-->/g, '');
    s = esc(s);
    s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<b><i>$1</i></b>')
      .replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>').replace(/__([^_\n]+?)__/g, '<b>$1</b>')
      .replace(/(^|[^\w*])\*([^*\n]+?)\*(?!\w)/g, '$1<i>$2</i>').replace(/(^|[^\w])_([^_\n]+?)_(?!\w)/g, '$1<i>$2</i>')
      .replace(/~~([^~\n]+?)~~/g, '<s>$1</s>').replace(/==([^=\n]+?)==/g, '<mark>$1</mark>')
      .replace(/(^|[\s(])#([A-Za-z][\w/-]{1,40})/g, '$1<span class="hg-br-tag">#$2</span>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:)])/g, function (m, pre, url) { return pre + '<a class="hg-br-ext" href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + '</a>'; });
    return s.replace(/\u0000(\d+)\u0000/g, function (m, i) { return ph[+i]; });
  };
  Renderer.prototype.splitRow = function (line) {
    var t = line.trim().replace(/^\|/, '').replace(/\|$/, ''), out = [], cur = '', depth = 0;
    for (var i = 0; i < t.length; i++) {
      var c = t[i];
      if (c === '\\' && t[i + 1] === '|') { cur += '|'; i++; continue; }
      if (c === '[' && t[i + 1] === '[') { depth++; cur += '[['; i++; continue; }
      if (c === ']' && t[i + 1] === ']' && depth > 0) { depth--; cur += ']]'; i++; continue; }
      if (c === '|' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
      cur += c;
    }
    out.push(cur.trim()); return out;
  };
  Renderer.prototype.list = function (items, i, ind) {
    var ord = items[i].ord, html = ord ? '<ol>' : '<ul>', self = this;
    while (i < items.length && items[i].ind >= ind) {
      var it = items[i], body = it.text, cls = '';
      var task = /^\[([ xX\/\-><!?*])\]\s+([\s\S]*)$/.exec(body);
      if (task) {
        var done = task[1] !== ' ';
        cls = ' class="hg-br-task' + (done ? ' done' : '') + '"';
        body = '<input type="checkbox" disabled tabindex="-1"' + (done ? ' checked' : '') + ' aria-label="' + (done ? 'done' : 'not done') + '"><span>' + self.inline(task[2]) + '</span>';
      } else body = self.inline(body);
      i++;
      if (i < items.length && items[i].ind > it.ind) { var r = self.list(items, i, items[i].ind); body += r.html; i = r.next; }
      html += '<li' + cls + '>' + body + '</li>';
    }
    return { html: html + (ord ? '</ol>' : '</ul>'), next: i };
  };
  var CALLOUT = { note: 'info', info: 'info', todo: 'info', abstract: 'muted', summary: 'muted', tldr: 'muted', tip: 'ok', hint: 'ok', important: 'info', success: 'ok', check: 'ok', done: 'ok',
    question: 'warn', help: 'warn', faq: 'warn', warning: 'warn', caution: 'warn', attention: 'warn', failure: 'bad', fail: 'bad', missing: 'bad', danger: 'bad', error: 'bad', bug: 'bad', example: 'muted', quote: 'muted', cite: 'muted' };
  Renderer.prototype.block = function (md, depth) {
    depth = depth || 0;
    var lines = String(md || '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'), out = [], i = 0, self = this;
    var isList = function (l) { return /^(\s*)([-*+]|\d+[.)])\s+/.test(l); };
    var isBlockStart = function (l) { return /^\s*(#{1,6}\s|```|~~~|>|\|)/.test(l) || isList(l) || /^\s*(---+|\*\*\*+|___+)\s*$/.test(l); };
    while (i < lines.length) {
      var line = lines[i], m;
      if (!line.trim()) { i++; continue; }
      if (/^\s*<!--/.test(line)) { while (i < lines.length && lines[i].indexOf('-->') < 0) i++; i++; continue; }
      if ((m = /^\s*(```+|~~~+)\s*([\w+-]*)/.exec(line))) {
        var fence = m[1], lang = m[2].toLowerCase(), code = []; i++;
        while (i < lines.length && lines[i].trim().indexOf(fence) !== 0) { code.push(lines[i]); i++; }
        i++;
        var live = /^(dataview|dataviewjs|base|query|tasks)$/.test(lang);
        out.push((live ? '<div class="hg-br-cap">A live ' + esc(lang === 'base' ? 'table' : 'query') + ' in Obsidian. Open the note there to see its results.</div>' : '') + '<pre class="hg-br-pre"' + (lang ? ' data-lang="' + esc(lang) + '"' : '') + '><code>' + esc(code.join('\n')) + '</code></pre>');
        continue;
      }
      if ((m = /^\s*\$\$/.exec(line))) { var mth = [line.replace(/^\s*\$\$/, '')]; i++; while (i < lines.length && !/\$\$\s*$/.test(lines[i])) { mth.push(lines[i]); i++; } if (i < lines.length) mth.push(lines[i].replace(/\$\$\s*$/, '')); i++; out.push('<pre class="hg-br-pre" data-lang="math"><code>' + esc(mth.join('\n').trim()) + '</code></pre>'); continue; }
      if ((m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line))) { var lv = m[1].length, txt = m[2]; out.push('<h' + lv + ' class="hg-br-h" id="hg-br-h-' + slug(txt) + '">' + self.inline(txt) + '</h' + lv + '>'); i++; continue; }
      if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
      if (/^\s*>/.test(line)) {
        var q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        var cm = /^\[!([\w-]+)\]([+-]?)\s*(.*)$/.exec(q[0] || '');
        if (cm && depth < 4) {
          var type = cm[1].toLowerCase(), tone = CALLOUT[type] || 'info', title = cm[3] || (type.charAt(0).toUpperCase() + type.slice(1)), inner = self.block(q.slice(1).join('\n'), depth + 1);
          if (cm[2]) out.push('<details class="hg-br-callout" data-tone="' + tone + '"' + (cm[2] === '+' ? ' open' : '') + '><summary class="hg-br-co-t">' + self.inline(title) + '</summary><div class="hg-br-co-b">' + inner + '</div></details>');
          else out.push('<div class="hg-br-callout" data-tone="' + tone + '"><div class="hg-br-co-t">' + self.inline(title) + '</div>' + (inner ? '<div class="hg-br-co-b">' + inner + '</div>' : '') + '</div>');
        } else out.push('<blockquote>' + self.block(q.join('\n'), depth + 1) + '</blockquote>');
        continue;
      }
      if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
        var head = self.splitRow(line), al = self.splitRow(lines[i + 1]).map(function (c) { return /^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : ''; }); i += 2;
        var rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(self.splitRow(lines[i])); i++; }
        var th = head.map(function (c, k) { return '<th' + (al[k] ? ' style="text-align:' + al[k] + '"' : '') + '>' + self.inline(c) + '</th>'; }).join('');
        var tb = rows.map(function (r) { return '<tr>' + head.map(function (x, k) { return '<td' + (al[k] ? ' style="text-align:' + al[k] + '"' : '') + '>' + self.inline(r[k] == null ? '' : r[k]) + '</td>'; }).join('') + '</tr>'; }).join('');
        out.push('<div class="hg-br-tablewrap"><table><thead><tr>' + th + '</tr></thead><tbody>' + tb + '</tbody></table></div>');
        continue;
      }
      if (isList(line)) {
        var items = [];
        while (i < lines.length) {
          var l = lines[i], lm = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(l);
          if (lm) { items.push({ ind: lm[1].length, ord: /\d/.test(lm[2]), text: lm[3] }); i++; continue; }
          if (l.trim() && /^\s{2,}/.test(l) && items.length) { items[items.length - 1].text += '\n' + l.trim(); i++; continue; }
          if (!l.trim() && i + 1 < lines.length && isList(lines[i + 1])) { i++; continue; }
          break;
        }
        var base = Math.min.apply(null, items.map(function (x) { return x.ind; }));
        var pos = 0, html = '';
        while (pos < items.length) { var r = self.list(items, pos, base); html += r.html; pos = r.next; if (pos < items.length && items[pos].ind < base) items[pos].ind = base; }
        out.push(html.replace(/\n/g, '<br>'));
        continue;
      }
      var para = [];
      while (i < lines.length && lines[i].trim() && !(para.length && isBlockStart(lines[i]))) { para.push(lines[i].trim()); i++; if (para.length === 1 && isBlockStart(para[0]) && !/^\s*\|/.test(para[0])) break; }
      out.push('<p>' + para.map(function (p) { return self.inline(p); }).join('<br>') + '</p>');
    }
    return out.join('\n');
  };

  /* ---------------- the view ---------------- */
  function View(box, ctx) {
    this.box = box; this.ctx = ctx; this.live = !!(ctx && ctx.online);
    this.tree = null; this.byName = {}; this.byPath = {}; this.recent = null; this.mem = null; this.memLive = null;
    this.cur = null; this.note = null; this.hist = []; this.ver = null; this.timers = []; this.seq = 0; this.drafts = {}; this.editing = null; this.confirmForget = null;
    var c = lsGet(); this.open = c.open || {}; this.lastPath = c.last || null;
  }
  View.prototype.api = function (p) { return this.ctx.api.get(p); };
  View.prototype.post = function (p, b) { return this.ctx.api.post(p, b).then(function (r) { if (r && r.ok === false) { var e = new Error(r.message || 'failed'); e.r = r; throw e; } return r; }); };
  View.prototype.toast = function (m, k) { try { this.ctx.toast(nodash(m), k); } catch (e) { /* no toast */ } };
  View.prototype.q = function (s) { return this.box.querySelector(s); };
  View.prototype.visible = function () { return this.box.isConnected && !document.hidden && this.box.offsetParent !== null; };

  View.prototype.render = function () {
    var self = this, b = this.box;
    b.classList.add('hg-br');
    b.innerHTML =
      '<div class="hg-br-top">' +
        '<button type="button" class="hg-br-iconbtn hg-br-treebtn" data-act="tree" aria-expanded="false" title="Show your folders">' + I.menu + '<span>Notes</span></button>' +
        '<div class="hg-br-search" role="search">' + I.search +
          '<input type="search" class="hg-br-q" placeholder="Search your notes" aria-label="Search your notes" autocomplete="off" spellcheck="false">' +
          '<kbd class="hg-br-kbd" title="Press / to search">/</kbd>' +
          '<div class="hg-br-results" role="listbox" hidden></div>' +
        '</div>' +
        '<span class="hg-br-livechip" title="Updates by itself when a note changes"><span class="hg-br-dot"></span><span class="hg-br-livet">Live</span></span>' +
        '<i data-info="brain.what" data-text="This is your second brain, the {{AI_NAME_JS}} notes folder, right here in the app. Browse folders on the left, search everything at the top, and click any [[link]] to jump. It is read only here; edit notes in Obsidian or VS Code. It all stays on this PC."></i>' +
      '</div>' +
      '<div class="hg-br-grid">' +
        '<aside class="hg-br-tree" aria-label="Your notes"><div class="hg-br-quick"></div><div class="hg-br-folders"><div class="hg-br-skel"></div><div class="hg-br-skel"></div><div class="hg-br-skel"></div></div></aside>' +
        '<main class="hg-br-main"><div class="hg-br-bar"></div><article class="hg-br-doc"><div class="hg-br-skel wide"></div><div class="hg-br-skel"></div><div class="hg-br-skel"></div></article><section class="hg-br-back"></section></main>' +
        '<aside class="hg-br-me" aria-label="About you">' +
          '<section class="hg-br-card" data-card="profile"><h3>' + I.star + 'Profile <i data-info="brain.profile" data-text="What {{AI_NAME_JS}} knows about you, from 02 Areas/Me/Profile.md. Standing facts come first. It learns from your chats and answers; you can edit or forget anything."></i></h3><div class="hg-br-cb"></div></section>' +
          '<section class="hg-br-card" data-card="questions"><h3>' + I.ask + 'Brain Questions <i data-info="brain.questions" data-text="Five questions {{AI_NAME_JS}} asks to fill gaps in your profile. Answer any you like, skip the rest. Answers go into your Profile after a few minutes."></i></h3><div class="hg-br-cb"></div></section>' +
          '<section class="hg-br-card" data-card="learned"><h3>' + I.brain + 'Learned today <i data-info="brain.learned" data-text="Things {{AI_NAME_JS}} picked up from your chats in the last 24 hours. Keep the good ones, fix anything off, forget anything you do not want saved. New ones are kept by themselves after a day."></i></h3><div class="hg-br-cb"></div></section>' +
          '<section class="hg-br-card" data-card="chats"><h3>' + I.chat + 'Recent chats <i data-info="brain.chats" data-text="Your saved talks with {{AI_NAME_JS}}, in 00 Inbox/Chats. They feed your profile."></i></h3><div class="hg-br-cb"></div></section>' +
          '<section class="hg-br-card" data-card="changed"><h3>' + I.note + 'Recently changed</h3><div class="hg-br-cb"></div></section>' +
        '</aside>' +
      '</div>';
    this.ctx.enhance && this.ctx.enhance(b);

    if (!this.live) {
      this.q('.hg-br-doc').innerHTML = '<div class="hg-br-empty"><b>Your notes show up when the app is running.</b><p>Open PC Manager from the desktop icon and your notes show up here.</p></div>';
      this.q('.hg-br-folders').innerHTML = ''; this.q('.hg-br-livechip').setAttribute('data-off', '');
      this.box.querySelectorAll('.hg-br-me .hg-br-cb').forEach(function (x) { x.innerHTML = '<p class="hg-br-muted">Waiting for the app to start.</p>'; });
      return;
    }

    /* first paint from the cached tree, then refresh */
    var c = lsGet();
    if (c.tree && c.tree.notes) this.setTree(c.tree);
    if (c.recent) { this.recent = c.recent; this.renderChats(); this.renderChanged(); }
    if (c.note && c.note.path && (c.note.path === this.lastPath)) { this.note = c.note; this.cur = c.note.path; this.renderNote(); }

    this.bind();
    this.failN = 0;
    this.recover();
    this.loadRecent(); this.loadMe();
    /* version poll: 3 s while reachable, backs off to 5 s then 10 s while the app is unreachable */
    var tick = function () { if (!self.alive) return; self.poll().then(function () { if (!self.alive) return; self.pollT = setTimeout(tick, POLL_BACKOFF[Math.min(self.failN || 0, POLL_BACKOFF.length - 1)]); }); };
    this.alive = true; this.pollT = setTimeout(tick, POLL_MS);
    this.timers.push(setInterval(function () { if (self.visible()) self.loadMem(); }, 60000));
  };

  View.prototype.bind = function () {
    var self = this, b = this.box, inp = this.q('.hg-br-q'), res = this.q('.hg-br-results'), t = null, sel = -1;
    inp.addEventListener('input', function () {
      clearTimeout(t);
      var v = inp.value.trim();
      if (!v) { res.hidden = true; res.innerHTML = ''; return; }
      t = setTimeout(function () { self.search(v); }, 140);
    });
    inp.addEventListener('keydown', function (e) {
      var items = res.querySelectorAll('[data-res]');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!items.length) return; e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; items.forEach(function (x, k) { x.setAttribute('aria-selected', k === sel ? 'true' : 'false'); }); items[sel].scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter') { var it = items[sel >= 0 ? sel : 0]; if (it) { e.preventDefault(); self.openNote(it.getAttribute('data-res')); res.hidden = true; inp.blur(); } }
      else if (e.key === 'Escape') { if (!res.hidden) { res.hidden = true; e.stopPropagation(); } else inp.blur(); }
    });
    inp.addEventListener('focus', function () { if (res.innerHTML && inp.value.trim()) res.hidden = false; });
    this._onDoc = function (e) {
      if (!b.contains(e.target) || !e.target.closest('.hg-br-search')) res.hidden = true;
    };
    document.addEventListener('mousedown', this._onDoc);
    this._onKey = function (e) {
      if (e.key !== '/' || !self.visible()) return;
      var a = document.activeElement; if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return;
      e.preventDefault(); inp.focus(); inp.select();
    };
    document.addEventListener('keydown', this._onKey);
    this._onVis = function () { if (!document.hidden) self.poll(); };
    document.addEventListener('visibilitychange', this._onVis);
    this._onHash = function () { if (location.hash === '#brain') setTimeout(function () { self.poll(); }, 50); };
    window.addEventListener('hashchange', this._onHash);

    b.addEventListener('click', function (e) {
      var a = e.target.closest('a[data-to], [data-open], [data-res], [data-act], [data-folder], [data-fact], [data-qsave], [data-qedit]');
      if (!a || !b.contains(a)) return;
      if (a.hasAttribute('data-to')) { e.preventDefault(); var to = a.getAttribute('data-to'), h = a.getAttribute('data-h') || ''; if (to === '__self__' || to === self.cur) { self.scrollToHeading(h); return; } if (to) self.openNote(to, { heading: h }); return; }
      if (a.hasAttribute('data-open')) { e.preventDefault(); self.openNote(a.getAttribute('data-open')); self.toggleTree(false); return; }
      if (a.hasAttribute('data-res')) { e.preventDefault(); self.openNote(a.getAttribute('data-res')); res.hidden = true; return; }
      if (a.hasAttribute('data-folder')) { var f = a.getAttribute('data-folder'); self.open[f] = !self.open[f]; lsPut({ open: self.open }); var d = a.parentNode; d.classList.toggle('open', !!self.open[f]); a.setAttribute('aria-expanded', self.open[f] ? 'true' : 'false'); return; }
      if (a.hasAttribute('data-fact')) { self.factAction(a.getAttribute('data-fact'), a.getAttribute('data-id'), a); return; }
      if (a.hasAttribute('data-qsave')) { self.saveAnswer(+a.getAttribute('data-qsave'), a); return; }
      if (a.hasAttribute('data-qedit')) { var k = a.getAttribute('data-qedit'); self.drafts[k] = self.drafts[k] || { text: a.getAttribute('data-a') || '', edit: true }; self.drafts[k].edit = true; self.renderQuestions(); return; }
      var act = a.getAttribute('data-act');
      if (act === 'back') { var p = self.hist.pop(); if (p) self.openNote(p, { noHist: true }); }
      else if (act === 'obsidian' || act === 'vscode') self.openIn(act);
      else if (act === 'ask') self.askAbout();
      else if (act === 'tree') self.toggleTree();
      else if (act === 'more') { var card = a.closest('.hg-br-card'); card.classList.toggle('expanded'); a.textContent = card.classList.contains('expanded') ? 'Show less' : 'Show all'; }
      else if (act === 'qobsidian') { self.openIn('obsidian', QUESTIONS); }
      else if (act === 'retry') { a.disabled = true; self.recover().then(function () { a.disabled = false; }); self.loadRecent(); self.loadMe(); }
      else if (act === 'home') { var h0 = self.byPath[HOME] ? HOME : self.byPath[START] ? START : null; if (h0) self.openNote(h0); }
      else if (act === 'search') { var qi = self.q('.hg-br-q'); qi.focus(); qi.select(); }
    });
    b.addEventListener('input', function (e) {
      var ta = e.target.closest('textarea[data-qi]'); if (ta) { var k = ta.getAttribute('data-qk'); self.drafts[k] = self.drafts[k] || {}; self.drafts[k].text = ta.value; }
    });
    b.addEventListener('keydown', function (e) {
      var ta = e.target.closest('textarea[data-qi]');
      if (ta && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); self.saveAnswer(+ta.getAttribute('data-qi'), ta); }
      var ed = e.target.closest('input[data-edit]');
      if (ed && e.key === 'Enter') { e.preventDefault(); self.factAction('save', ed.getAttribute('data-edit'), ed); }
      if (ed && e.key === 'Escape') { self.editing = null; self.renderLearned(); }
    });
  };

  View.prototype.toggleTree = function (on) {
    var tr = this.q('.hg-br-tree'), btn = this.q('.hg-br-treebtn');
    var show = on == null ? !tr.classList.contains('show') : on;
    tr.classList.toggle('show', show); btn.setAttribute('aria-expanded', show ? 'true' : 'false');
  };

  /* ---------------- data ---------------- */
  /* (re)load the tree, then open the last note (or Home). Used at start, by Try again, and when the app comes back. */
  View.prototype.recover = function () {
    var self = this;
    return this.loadTree().then(function () {
      self.downShown = false;
      var want = self.lastPath && self.byPath[self.lastPath] ? self.lastPath : self.byPath[HOME] ? HOME : self.byPath[START] ? START : ((self.tree.notes || [])[0] || {}).p;
      if (want) return self.openNote(want, { quiet: !!(self.note && self.note.path === want && self.q('.hg-br-doc .hg-br-md')), noHist: true, keepScroll: true });
      self.q('.hg-br-doc').innerHTML = '<div class="hg-br-empty"><b>Your vault is empty.</b><p>Notes you make in Obsidian show up here by themselves.</p></div>';
    }).catch(function () { self.showDown(); });
  };
  View.prototype.showDown = function () {
    this.downShown = true; this.setLive(false);
    if (this.note && this.q('.hg-br-doc .hg-br-md')) return;   /* keep showing the cached note */
    this.q('.hg-br-bar').innerHTML = '';
    this.q('.hg-br-doc').innerHTML = '<div class="hg-br-empty"><b>' + esc(MSG_DOWN) + '</b><p>This page reconnects by itself when it is back.</p><button type="button" class="hg-br-btn" data-act="retry">Try again</button></div>';
    this.q('.hg-br-back').innerHTML = '';
  };
  View.prototype.loadTree = function () {
    var self = this;
    return this.api('/api/brain/tree').then(function (t) { self.setTree(t); lsPut({ tree: t }); return t; }).catch(function (e) {
      if (!self.tree) self.q('.hg-br-folders').innerHTML = '<div class="hg-br-empty small"><b>Couldn\'t load your notes.</b><p>' + esc(MSG_DOWN) + '</p><button type="button" class="hg-br-btn" data-act="retry">Try again</button></div>';
      throw e;
    });
  };
  View.prototype.setTree = function (t) {
    this.tree = t; this.ver = this.ver || t.version; this.byName = {}; this.byPath = {};
    var self = this;
    (t.notes || []).forEach(function (n) {
      self.byPath[n.p] = n;
      var key = (n.k === 'md' ? n.t : n.p.split('/').pop()).toLowerCase();
      (self.byName[key] = self.byName[key] || []).push(n);
    });
    this.renderTree();
  };
  /* client-side resolution (same rule as the helper: exact path, same folder, then shortest path) */
  View.prototype.resolve = function (target) {
    if (!target) return null;
    var lk = this.note && this.note.links; if (lk && Object.prototype.hasOwnProperty.call(lk, target) && lk[target]) return lk[target];
    var t = String(target).replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (this.byPath[t]) return t; if (this.byPath[t + '.md']) return t + '.md';
    var name = t.split('/').pop().replace(/\.md$/i, '').toLowerCase(), c = this.byName[name]; if (!c || !c.length) return null;
    var dir = (this.cur || '').split('/').slice(0, -1).join('/'), want = t.replace(/\.md$/i, '').toLowerCase();
    var cs = c.filter(function (n) { return t.indexOf('/') < 0 || n.p.toLowerCase().replace(/\.md$/, '').slice(-want.length) === want; });
    if (!cs.length) return null;
    cs.sort(function (a, b) { var sa = a.p.split('/').slice(0, -1).join('/') === dir ? 0 : 1, sb = b.p.split('/').slice(0, -1).join('/') === dir ? 0 : 1; return sa - sb || a.p.length - b.p.length; });
    return cs[0].p;
  };
  View.prototype.loadRecent = function () {
    var self = this;
    return this.api('/api/brain/recent').then(function (r) { self.recent = r; lsPut({ recent: r }); self.renderChats(); self.renderChanged(); }).catch(function () { if (!self.recent) self.box.querySelectorAll('[data-card="chats"] .hg-br-cb, [data-card="changed"] .hg-br-cb').forEach(function (x) { x.innerHTML = '<p class="hg-br-muted">' + esc(MSG_DOWN) + '</p>'; }); /* else keep cached */ });
  };
  View.prototype.loadMem = function () {
    var self = this;
    return this.api('/api/ai/memory/today').then(function (m) { self.mem = m; self.memLive = true; }, function () { self.mem = null; self.memLive = false; })
      .then(function () { self.renderLearned(); return self.renderQuestionsData(); });
  };
  View.prototype.loadMe = function () { this.loadProfile(); return this.loadMem(); };
  View.prototype.loadProfile = function () {
    var self = this, box = this.q('[data-card="profile"] .hg-br-cb');
    var go = function () {
      if (!self.byPath[PROFILE]) {
        var about = self.byPath['02 Areas/Me/About me.md'];
        box.innerHTML = '<p class="hg-br-muted">Your profile fills itself in as you talk to {{AI_NAME_JS}}. Nothing learned yet, and that is fine.</p>' + (about ? '<a href="#" class="hg-br-pill" data-open="' + esc(about.p) + '">' + I.note + 'About me</a>' : '');
        return;
      }
      self.api('/api/brain/note?path=' + encodeURIComponent(PROFILE)).then(function (n) {
        var body = String(n.body || '').replace(/^\s*#\s+[^\n]*\n/, '');
        var m = /(^|\n)(#{1,6})\s+[^\n]*standing facts[^\n]*\n([\s\S]*?)(?=\n#{1,6}\s|$)/i.exec(body), first = '', rest = body;
        if (m) { first = m[0]; rest = body.replace(m[0], '\n'); }
        var r = new Renderer(function (t) { return self.resolve(t); });
        var html = (first ? '<div class="hg-br-standing">' + r.block(first) + '</div>' : '') + r.block(rest);
        var plain = html.replace(/<[^>]+>/g, '').trim();
        box.innerHTML = plain ? '<div class="hg-br-md hg-br-prof">' + html + '</div>' + (plain.length > 500 ? '<button type="button" class="hg-br-link" data-act="more">Show all</button>' : '') + '<a href="#" class="hg-br-pill" data-open="' + esc(PROFILE) + '">' + I.note + 'Open Profile</a>'
          : '<p class="hg-br-muted">Your profile is empty for now. It fills in as you chat.</p>';
        self.ctx.enhance && self.ctx.enhance(box);
      }).catch(function () { box.innerHTML = '<p class="hg-br-muted">Couldn\'t read your profile right now.</p>'; });
    };
    if (this.tree) go(); else this.loadTree().then(go, function () { box.innerHTML = '<p class="hg-br-muted">' + esc(MSG_DOWN) + '</p>'; });
  };

  View.prototype.poll = function () {
    if (!this.live || !this.visible() || this._polling) return Promise.resolve();
    var self = this; this._polling = true;
    return this.api('/api/brain/version').then(function (r) {
      var was = self.failN; self.failN = 0; self.setLive(true);
      if (!self.tree || self.downShown || was) {   /* back after an outage: reload everything by itself */
        self.ver = r.version;
        return Promise.all([self.recover(), self.loadRecent(), self.loadMe()]);
      }
      if (self.ver && r.version === self.ver) return;
      var first = !self.ver; self.ver = r.version;
      if (first) return;
      return Promise.all([self.loadTree().catch(function () {}), self.loadRecent()]).then(function () {
        self.loadProfile(); self.loadMem();
        if (self.cur) {
          if (!self.byPath[self.cur]) { self.showMissing(); return; }
          if (self.byPath[self.cur].m !== (self.note && self.note.mtime)) return self.openNote(self.cur, { noHist: true, quiet: true, keepScroll: true });
          return self.refreshBacklinks();
        }
      });
    }).catch(function () { self.failN = (self.failN || 0) + 1; self.setLive(false); }).then(function () { self._polling = false; });
  };
  View.prototype.setLive = function (ok) {
    var c = this.q('.hg-br-livechip'); if (!c) return;
    if (ok) { c.removeAttribute('data-off'); c.querySelector('.hg-br-livet').textContent = 'Live'; }
    else { c.setAttribute('data-off', ''); c.querySelector('.hg-br-livet').textContent = 'Reconnecting'; }
  };
  View.prototype.refreshBacklinks = function () {
    var self = this, p = this.cur;
    return this.api('/api/brain/note?path=' + encodeURIComponent(p)).then(function (n) { if (self.cur !== p) return; self.note.backlinks = n.backlinks; self.note.links = n.links; self.renderBacklinks(); }).catch(function () {});
  };

  /* ---------------- tree ---------------- */
  View.prototype.renderTree = function () {
    var self = this, t = this.tree; if (!t) return;
    var quick = [[HOME, 'Home'], [START, 'Start here'], [INDEX, 'Wiki index'], [PROFILE, 'My profile'], ['05 Daily/' + todayKey() + '.md', 'Today']]
      .filter(function (x) { return self.byPath[x[0]]; });
    this.q('.hg-br-quick').innerHTML = quick.map(function (x) { return '<a href="#" class="hg-br-qk' + (self.cur === x[0] ? ' on' : '') + '" data-open="' + esc(x[0]) + '">' + esc(x[1]) + '</a>'; }).join('');
    /* folder tree */
    var rootNode = { name: '', path: '', dirs: {}, notes: [] };
    (t.folders || []).forEach(function (f) { var n = rootNode; f.split('/').forEach(function (seg, k, arr) { var p = arr.slice(0, k + 1).join('/'); n = n.dirs[seg] = n.dirs[seg] || { name: seg, path: p, dirs: {}, notes: [] }; }); });
    (t.notes || []).forEach(function (n) {
      var parts = n.p.split('/'), d = rootNode; parts.slice(0, -1).forEach(function (seg, k) { d = d.dirs[seg] = d.dirs[seg] || { name: seg, path: parts.slice(0, k + 1).join('/'), dirs: {}, notes: [] }; });
      d.notes.push(n);
    });
    var count = function (d) { var c = d.notes.length; for (var k in d.dirs) c += count(d.dirs[k]); d.count = c; return c; };
    count(rootNode);
    if (this.cur) { var segs = this.cur.split('/'); for (var k = 1; k < segs.length; k++) this.open[segs.slice(0, k).join('/')] = true; }
    var order = function (a, b) { var la = /^(attachments|templates)$/i.test(a.name) ? 1 : 0, lb = /^(attachments|templates)$/i.test(b.name) ? 1 : 0; return la - lb || a.name.localeCompare(b.name, undefined, { numeric: true }); };
    var draw = function (d, depth) {
      var h = '';
      Object.keys(d.dirs).map(function (k) { return d.dirs[k]; }).sort(order).forEach(function (sd) {
        if (!sd.count) return;
        var on = !!self.open[sd.path];
        h += '<div class="hg-br-dir' + (on ? ' open' : '') + '"><button type="button" class="hg-br-dirbtn" data-folder="' + esc(sd.path) + '" aria-expanded="' + on + '" style="--d:' + depth + '" title="' + esc(sd.path) + '">' + I.chev + I.folder + '<span class="hg-br-dn">' + esc(friendlySeg(sd.name, depth)) + '</span><span class="hg-br-cnt">' + sd.count + '</span></button><div class="hg-br-kids">' + draw(sd, depth + 1) + '</div></div>';
      });
      d.notes.slice().sort(function (a, b) { return a.t.localeCompare(b.t, undefined, { numeric: true }); }).forEach(function (n) {
        h += '<a href="#" class="hg-br-file' + (self.cur === n.p ? ' on' : '') + '" data-open="' + esc(n.p) + '" style="--d:' + depth + '" title="' + esc(nodash(n.s || n.e || n.t)) + '">' + kindIcon(n.k) + '<span>' + esc(n.t) + '</span></a>';
      });
      return h;
    };
    this.q('.hg-br-folders').innerHTML = draw(rootNode, 0) || '<p class="hg-br-muted">No notes yet.</p>';
  };
  View.prototype.markTree = function () {
    var self = this;
    this.box.querySelectorAll('.hg-br-file.on, .hg-br-qk.on').forEach(function (x) { x.classList.remove('on'); });
    this.box.querySelectorAll('.hg-br-file, .hg-br-qk').forEach(function (x) { if (x.getAttribute('data-open') === self.cur) x.classList.add('on'); });
    if (!this.cur) return;
    var segs = this.cur.split('/'), changed = false;
    for (var k = 1; k < segs.length; k++) { var p = segs.slice(0, k).join('/'); if (!this.open[p]) { this.open[p] = true; changed = true; } }
    if (changed) { lsPut({ open: this.open }); this.renderTree(); }
    var f = this.box.querySelector('.hg-br-file.on'); if (f && f.scrollIntoViewIfNeeded) f.scrollIntoViewIfNeeded(false);
  };

  /* ---------------- search ---------------- */
  View.prototype.search = function (v) {
    var self = this, my = ++this.seq, res = this.q('.hg-br-results');
    this.api('/api/brain/search?q=' + encodeURIComponent(v)).then(function (r) {
      if (my !== self.seq) return;
      var toks = (r.tokens || []).filter(function (x) { return x.length > 1; }).map(function (x) { return x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); });
      var hl = function (s) { var e = esc(nodash(s)); return toks.length ? e.replace(new RegExp('(' + toks.join('|') + ')', 'gi'), '<mark>$1</mark>') : e; };
      var rs = (r.results || []).filter(function (x) { return x && typeof x.p === 'string'; });
      if (!rs.length) { res.innerHTML = '<div class="hg-br-rempty">Nothing found for "' + esc(v) + '". Try fewer or shorter words.</div>'; res.hidden = false; return; }
      var where = { title: 'title', summary: 'summary', heading: 'heading', tag: 'tag', text: 'text' };
      res.innerHTML = '<div class="hg-br-rhead">' + (r.total > rs.length ? 'Top ' + rs.length + ' of ' + r.total : rs.length + (rs.length === 1 ? ' note' : ' notes')) + '</div>' +
        rs.map(function (x, k) {
          var dir = x.p.split('/').slice(0, -1).join('/');
          return '<a href="#" class="hg-br-res" role="option" aria-selected="' + (k === 0) + '" data-res="' + esc(x.p) + '"><span class="hg-br-rt">' + kindIcon(x.k) + '<b>' + hl(x.t) + '</b><span class="hg-br-rw">' + esc(where[x.where] || 'text') + '</span></span>' +
            '<span class="hg-br-rf">' + esc(friendlyFolder(dir)) + '</span>' + (x.snippet ? '<span class="hg-br-rs">' + hl(x.snippet) + '</span>' : '') + '</a>';
        }).join('');
      res.hidden = false;
    }).catch(function (e) { if (my !== self.seq) return; res.innerHTML = '<div class="hg-br-rempty">' + esc(MSG_DOWN) + '</div>'; res.hidden = false; });
  };

  /* ---------------- note ---------------- */
  View.prototype.openNote = function (path, opt) {
    opt = opt || {};
    var self = this, doc = this.q('.hg-br-doc'), my = ++this.noteSeq || (this.noteSeq = 1);
    my = this.noteSeq;
    if (!opt.noHist && this.cur && this.cur !== path) { this.hist.push(this.cur); if (this.hist.length > 50) this.hist.shift(); }
    var prevScroll = opt.keepScroll ? window.scrollY : null;
    this.cur = path; this.lastPath = path; lsPut({ last: path });
    this.markTree();
    if (!opt.quiet) { doc.classList.add('loading'); }
    return this.api('/api/brain/note?path=' + encodeURIComponent(path)).then(function (n) {
      if (my !== self.noteSeq) return;
      doc.classList.remove('loading');
      self.note = n; self.renderNote();
      if (JSON.stringify(n).length < 80000) lsPut({ note: n });
      if (opt.heading) self.scrollToHeading(opt.heading);
      else if (prevScroll != null) window.scrollTo(0, prevScroll);
      else if (!opt.quiet) { var top = self.box.getBoundingClientRect().top + window.scrollY - 70; if (window.scrollY > top) window.scrollTo(0, Math.max(0, top)); }
    }).catch(function (e) {
      if (my !== self.noteSeq) return;
      doc.classList.remove('loading');
      if (errKind(e) === 'missing') { self.showMissing(); return; }
      self.downShown = true; self.note = null; self.showDown();
    });
  };
  View.prototype.showMissing = function () {
    this.q('.hg-br-bar').innerHTML = '';
    this.q('.hg-br-doc').innerHTML = '<div class="hg-br-empty"><b>That note isn\'t in your vault any more.</b><p>It may have been moved, renamed or deleted.</p>' +
      '<div class="hg-br-ebtns"><button type="button" class="hg-br-btn primary" data-act="home">Go Home</button><button type="button" class="hg-br-btn" data-act="search">' + I.search + '<span>Search</span></button></div></div>';
    this.q('.hg-br-back').innerHTML = '';
  };
  View.prototype.barHtml = function (path) {
    var dir = path.split('/').slice(0, -1);
    var crumbs = dir.map(function (s, i) { return '<span>' + esc(friendlySeg(s, i)) + '</span>'; }).join('<span class="hg-br-sep">/</span>');
    return '<div class="hg-br-crumbs">' + (this.hist.length ? '<button type="button" class="hg-br-iconbtn" data-act="back" title="Back to the last note" aria-label="Back">' + I.back + '</button>' : '') +
      '<span class="hg-br-path" title="' + esc(path) + '">' + (crumbs || '<span>Vault</span>') + '</span></div>' +
      '<div class="hg-br-actions">' +
        '<button type="button" class="hg-br-btn" data-act="obsidian" title="Open this note in Obsidian">' + I.obsidian + '<span>Obsidian</span></button>' +
        '<button type="button" class="hg-br-btn" data-act="vscode" title="Open this note in VS Code">' + I.code + '<span>VS Code</span></button>' +
        '<button type="button" class="hg-br-btn primary" data-act="ask" title="Ask {{AI_NAME_JS}} about this note">' + I.ask + '<span>Ask {{AI_NAME_JS}}</span></button>' +
      '</div>';
  };
  View.prototype.renderNote = function () {
    var n = this.note, self = this; if (!n) return;
    this.q('.hg-br-bar').innerHTML = this.barHtml(n.path);
    var r = new Renderer(function (t) { return self.resolve(t); });
    var props = (n.props || []).filter(function (p) { return !/^(summary|description|cssclasses|aliases|position)$/i.test(p.k); });
    var summary = (n.props || []).filter(function (p) { return /^(summary|description)$/i.test(p.k) && typeof p.v === 'string' && p.v; })[0];
    var chips = props.map(function (p) {
      var vals = Array.isArray(p.v) ? p.v : [p.v], isTag = /^tags?$/i.test(p.k);
      if (!vals.length || (vals.length === 1 && (vals[0] === '' || vals[0] == null))) return '<span class="hg-br-chip empty"><b>' + esc(p.k.replace(/_/g, ' ')) + '</b></span>';
      if (vals.length === 1 && String(vals[0]).indexOf('\n') >= 0) return '<span class="hg-br-chip" title="' + esc(vals[0]) + '"><b>' + esc(p.k.replace(/_/g, ' ')) + '</b>list</span>';
      return '<span class="hg-br-chip' + (isTag ? ' tag' : '') + '"><b>' + esc(isTag ? 'tags' : p.k.replace(/_/g, ' ')) + '</b>' + vals.map(function (v) {
        var s = String(v == null ? '' : v), w = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/.exec(s);
        if (w) { var to = self.resolve(w[1]); return to ? '<a href="#" class="hg-br-wl" data-to="' + esc(to) + '">' + esc(w[2] || w[1]) + '</a>' : '<span>' + esc(w[2] || w[1]) + '</span>'; }
        return '<span>' + esc(isTag ? '#' + s.replace(/^#/, '') : s) + '</span>';
      }).join('') + '</span>';
    }).join('');
    var body = '';
    if (n.kind === 'md') {
      var md = String(n.body || '');
      var hasH1 = /^\s*#\s+\S/.test(md.replace(/^(\s*\n)*/, ''));
      body = (hasH1 ? '' : '<h1 class="hg-br-h">' + esc(n.title) + '</h1>') + r.block(md);
    } else if (n.kind === 'canvas') body = this.canvasHtml(n, r);
    else body = '<h1 class="hg-br-h">' + esc(n.title) + '</h1><div class="hg-br-callout" data-tone="info"><div class="hg-br-co-t">This is a Base</div><div class="hg-br-co-b"><p>A live table of notes that Obsidian builds from your properties. Open it in Obsidian to see the table; here is how it is set up.</p></div></div><pre class="hg-br-pre" data-lang="base"><code>' + esc(n.body) + '</code></pre>';
    var meta = '<div class="hg-br-meta">' + kindIcon(n.kind) + '<span>' + esc(n.title) + '</span><span class="hg-br-dotsep"></span><span title="' + esc(new Date(n.mtime).toLocaleString()) + '">changed ' + esc(relTime(n.mtime)) + '</span>' + (n.truncated ? '<span class="hg-br-dotsep"></span><span>very long note, showing the first 2 MB</span>' : '') + '</div>';
    this.q('.hg-br-doc').innerHTML = meta + (summary ? '<p class="hg-br-lead">' + esc(summary.v) + '</p>' : '') + (chips ? '<div class="hg-br-chips">' + chips + '</div>' : '') + '<div class="hg-br-md">' + body + '</div>';
    this.renderBacklinks();
  };
  View.prototype.canvasHtml = function (n, r) {
    var self = this, data = null; try { data = JSON.parse(n.body || '{}'); } catch (e) { data = null; }
    var h = '<h1 class="hg-br-h">' + esc(n.title) + '</h1>';
    if (!data || !Array.isArray(data.nodes)) return h + '<p class="hg-br-muted">This canvas could not be read here. Open it in Obsidian.</p>';
    var nodes = data.nodes.slice().sort(function (a, b) { return (a.y || 0) - (b.y || 0) || (a.x || 0) - (b.x || 0); });
    var groups = nodes.filter(function (x) { return x.type === 'group'; }), cards = nodes.filter(function (x) { return x.type !== 'group'; });
    h += '<p class="hg-br-muted">A canvas board with ' + cards.length + ' cards' + (groups.length ? ' in ' + groups.length + ' groups' : '') + '. Here are the cards top to bottom; open it in Obsidian to see the board.</p><div class="hg-br-canvas">';
    cards.forEach(function (c) {
      var inner = '';
      if (c.type === 'text') inner = r.block(String(c.text || '').slice(0, 1500));
      else if (c.type === 'file') { var to = self.resolve(c.file); inner = to ? '<a href="#" class="hg-br-wl" data-to="' + esc(to) + '">' + kindIcon((self.byPath[to] || {}).k) + ' ' + esc(baseName(c.file)) + '</a>' : '<span class="hg-br-miss">' + esc(c.file || 'file') + '</span>'; }
      else if (c.type === 'link') inner = /^https?:\/\//i.test(c.url || '') ? '<a class="hg-br-ext" href="' + esc(c.url) + '" target="_blank" rel="noopener noreferrer">' + esc(c.url) + '</a>' : esc(c.url || '');
      h += '<div class="hg-br-ccard">' + inner + '</div>';
    });
    return h + '</div>';
  };
  View.prototype.renderBacklinks = function () {
    var n = this.note, box = this.q('.hg-br-back'); if (!n) { box.innerHTML = ''; return; }
    var bl = n.backlinks || [];
    box.innerHTML = '<h3>' + I.link + 'Linked from ' + (bl.length ? '<span class="hg-br-cnt">' + bl.length + '</span>' : '') + ' <i data-info="brain.backlinks" data-text="Other notes that link to this one with [[double brackets]]. Following these is how ideas find each other."></i></h3>' +
      (bl.length ? '<div class="hg-br-blist">' + bl.map(function (x) {
        var dir = x.p.split('/').slice(0, -1).join('/');
        return '<a href="#" class="hg-br-bl" data-open="' + esc(x.p) + '">' + kindIcon(x.k) + '<span class="hg-br-blt"><b>' + esc(x.t) + '</b><span>' + esc(friendlyFolder(dir)) + '</span></span>' + (x.s || x.e ? '<span class="hg-br-bls">' + esc(nodash(x.s || x.e)) + '</span>' : '') + '</a>';
      }).join('') + '</div>' : '<p class="hg-br-muted">No other note links here yet. Type [[' + esc(n.title) + ']] in any note to connect it.</p>');
    this.ctx.enhance && this.ctx.enhance(box);
  };
  View.prototype.scrollToHeading = function (h) {
    if (!h) return;
    var el = this.box.querySelector('#hg-br-h-' + (window.CSS && CSS.escape ? CSS.escape(slug(h)) : slug(h)));
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); el.classList.add('flash'); setTimeout(function () { el.classList.remove('flash'); }, 1600); }
  };

  /* ---------------- buttons ---------------- */
  View.prototype.openIn = function (app, path) {
    var self = this; path = path || this.cur; if (!path) return;
    this.post('/api/brain/open', { path: path, app: app }).then(function (r) { self.toast(r.message || 'Opening...'); }, function (e) {
      /* fallback: the shell's whitelisted launchers (opens the vault, not the exact note) */
      var id = app === 'vscode' ? 'vscode' : 'my-ai';
      if (e && e.r && e.r.message && /not installed/i.test(e.r.message)) { self.toast(e.r.message, 'bad'); return; }
      self.ctx.launch(id).then(function () { self.toast(app === 'vscode' ? 'Opening VS Code...' : 'Opening {{AI_NAME_JS}} in Obsidian...'); }, function () { self.toast('Couldn\'t open it right now.', 'bad'); });
    });
  };
  View.prototype.askAbout = function () {
    var n = this.note, self = this; if (!n) return;
    var text = String(n.body || '').slice(0, 6000);
    var payload = { path: n.path, title: n.title, text: text, truncated: String(n.body || '').length > 6000 };
    try { sessionStorage.setItem('hg.ai.attachNote', JSON.stringify(payload)); } catch (e) { /* fine */ }
    var A = window.HGAIChat, handled = false;
    if (A && typeof A.attachNote === 'function') { try { handled = A.attachNote(payload) !== false; } catch (e) { handled = false; } }
    /* Talk (aichat.js) contract: HGAIChat.attach(path) or sessionStorage 'hg-chat-attach' = vault path; .md notes only */
    else if (A && typeof A.attach === 'function' && /\.md$/i.test(n.path)) { try { A.attach(n.path); handled = true; } catch (e) { handled = false; } }
    else if (/\.md$/i.test(n.path) && document.getElementById('aichat')) { try { sessionStorage.setItem('hg-chat-attach', n.path); handled = true; } catch (e) { handled = false; } }
    try { window.dispatchEvent(new CustomEvent('hg:ai-attach-note', { detail: payload })); } catch (e) { /* old browser */ }
    var talk = document.getElementById('aichat');
    if (handled && talk) { location.hash = '#aichat'; this.toast('Opened Talk with "' + n.title + '" attached.'); return; }
    var prompt = 'Here is my note "' + n.title + '" (' + n.path + ') from my {{AI_NAME_JS}} vault. Help me with it: summarize it, tell me what is missing and what to link it to.\n\n' + text;
    copyText(prompt).then(function (ok) {
      if (talk) { location.hash = '#aichat'; self.toast(ok ? 'Copied the note as a question. Paste it into Talk with Ctrl+V.' : 'Talk is open. Copying did not work, so paste the note yourself.'); }
      else self.toast(ok ? 'Copied the note as a question. Paste it into {{AI_NAME_JS}}.' : 'Couldn\'t copy the note.', ok ? '' : 'bad');
    });
  };

  /* ---------------- Me panel ---------------- */
  View.prototype.renderQuestionsData = function () {
    var self = this;
    if (this.memLive && this.mem && Array.isArray(this.mem.questions)) { this.questions = { live: true, list: this.mem.questions }; this.renderQuestions(); return Promise.resolve(); }
    if (!this.tree) { this.questions = { live: false, list: [] }; this.renderQuestions(); return Promise.resolve(); }
    if (!this.byPath[QUESTIONS]) { this.questions = { live: false, list: [], none: true }; this.renderQuestions(); return Promise.resolve(); }
    return this.api('/api/brain/note?path=' + encodeURIComponent(QUESTIONS)).then(function (n) {
      var m = /(^|\n)##\s+Open\s*\n([\s\S]*?)(?=\n##\s|$)/.exec(n.body || ''), list = [];
      if (m) { var ls = m[2].split('\n'); for (var k = 0; k < ls.length; k++) { var q = /^\s*-\s*Q::\s*(.+?)\s*$/.exec(ls[k]); if (q) { var a = ''; var am = /^\s*A::\s*(.*?)\s*$/.exec(ls[k + 1] || ''); if (am) { a = am[1]; k++; } list.push({ i: list.length, q: q[1], a: a }); } } }
      self.questions = { live: false, list: list }; self.renderQuestions();
    }).catch(function () { self.questions = { live: false, list: [] }; self.renderQuestions(); });
  };
  View.prototype.renderQuestions = function () {
    var box = this.q('[data-card="questions"] .hg-br-cb'), Q = this.questions, self = this; if (!box || !Q) return;
    var act = document.activeElement; if (act && box.contains(act) && act.tagName === 'TEXTAREA') return;   /* never redraw under his typing */
    if (!Q.list.length) { box.innerHTML = '<p class="hg-br-muted">' + (Q.none || !this.memLive || !this.byPath[QUESTIONS] ? 'No questions yet. {{AI_NAME_JS}} writes five after your first chat.' : 'All answered. New questions show up after the next learning pass.') + '</p>'; return; }
    box.innerHTML = '<ol class="hg-br-qs">' + Q.list.map(function (x) {
      var k = x.q, d = self.drafts[k] || {}, answered = !!String(x.a || '').trim();
      var h = '<li><p class="hg-br-qq">' + esc(nodash(x.q)) + '</p>';
      if (!Q.live) return h + (answered ? '<p class="hg-br-qa">' + esc(x.a) + '</p>' : '') + '</li>';
      if (answered && !d.edit) return h + '<p class="hg-br-qa">' + esc(x.a) + '</p><button type="button" class="hg-br-link" data-qedit="' + esc(k) + '" data-a="' + esc(x.a) + '">Change answer</button></li>';
      return h + '<div class="hg-br-qbox"><textarea rows="2" maxlength="400" aria-label="' + esc('Your answer: ' + nodash(x.q)) + '" data-qi="' + x.i + '" data-qk="' + esc(k) + '" placeholder="Your answer (skip any you like)">' + esc(d.text != null ? d.text : (x.a || '')) + '</textarea>' +
        '<button type="button" class="hg-br-btn small" data-qsave="' + x.i + '">Save</button></div></li>';
    }).join('') + '</ol>' +
      (Q.live ? '<p class="hg-br-hint">Ctrl+Enter saves. Answers go into your profile in a few minutes.</p>' : '<p class="hg-br-hint">Answering here needs the Talk app running. You can answer in Obsidian after <code>A::</code>.</p><button type="button" class="hg-br-btn small" data-act="qobsidian">' + I.obsidian + '<span>Answer in Obsidian</span></button>');
  };
  View.prototype.saveAnswer = function (i, el) {
    var self = this, x = (this.questions && this.questions.list || []).filter(function (q) { return q.i === i; })[0]; if (!x) return;
    var ta = this.box.querySelector('textarea[data-qi="' + i + '"]'), text = ta ? ta.value.trim() : '';
    if (!text) { this.toast('Type an answer first, or just skip this one.'); return; }
    var btn = this.box.querySelector('[data-qsave="' + i + '"]'); if (btn) btn.disabled = true;
    this.post('/api/ai/memory/answer', { i: i, q: x.q, text: text }).then(function (r) {
      delete self.drafts[x.q]; x.a = text; if (ta) ta.blur();
      self.toast((r && r.message) || 'Got it.'); self.renderQuestions();
    }).then(null, function (e) {
      if (btn) btn.disabled = false;
      try { self.renderQuestions(); } catch (z) { /* optional */ }
      self.toast((e && e.r && e.r.message) || 'Couldn\'t save that right now. Try again in a moment.', 'bad');
      if (e && e.r && /changed/i.test(e.r.message || '')) self.loadMem();
    });
  };
  View.prototype.renderLearned = function () {
    var box = this.q('[data-card="learned"] .hg-br-cb'), self = this; if (!box) return;
    var act = document.activeElement; if (act && box.contains(act) && act.tagName === 'INPUT') return;
    if (!this.memLive) { box.innerHTML = '<p class="hg-br-muted">Learning is not running yet. Once Talk is set up, what {{AI_NAME_JS}} learns from your chats shows up here.</p>'; return; }
    var m = this.mem || {};
    if (m.enabled === false) { box.innerHTML = '<p class="hg-br-muted">Learning is off in Settings. Turn it on under Life and AI if you want {{AI_NAME_JS}} to remember things.</p>'; return; }
    var facts = m.facts || [];
    if (!facts.length) { box.innerHTML = '<p class="hg-br-muted">Nothing new in the last day. Chat a bit and it picks things up.</p>' + (m.total ? '<p class="hg-br-hint">' + m.total + ' things remembered in total.</p>' : ''); return; }
    box.innerHTML = '<ul class="hg-br-facts">' + facts.map(function (f) {
      var src = f.sourcePath ? '<a href="#" class="hg-br-src" data-open="' + esc(f.sourcePath) + '">' + esc(String(f.source || 'chat').replace(/^\[\[|\]\]$/g, '')) + '</a>' : '';
      if (self.editing === f.id) return '<li class="editing"><input type="text" maxlength="220" data-edit="' + esc(f.id) + '" value="' + esc(f.text) + '" aria-label="Edit this fact"><div class="hg-br-fbtns"><button type="button" class="hg-br-btn small primary" data-fact="save" data-id="' + esc(f.id) + '">Save</button><button type="button" class="hg-br-btn small" data-fact="cancel" data-id="' + esc(f.id) + '">Cancel</button></div></li>';
      var sure = self.confirmForget === f.id;
      return '<li data-status="' + esc(f.status) + '"><p>' + esc(nodash(f.text)) + '</p><div class="hg-br-fmeta"><span class="hg-br-fcat">' + esc(f.categoryName || f.category || 'fact') + '</span>' + src + (f.status === 'kept' ? '<span class="hg-br-kept">kept</span>' : '') + '</div>' +
        '<div class="hg-br-fbtns">' + (f.status !== 'kept' ? '<button type="button" class="hg-br-btn small" data-fact="keep" data-id="' + esc(f.id) + '">Keep</button>' : '') +
        '<button type="button" class="hg-br-btn small" data-fact="edit" data-id="' + esc(f.id) + '">Edit</button>' +
        '<button type="button" class="hg-br-btn small' + (sure ? ' danger' : '') + '" data-fact="forget" data-id="' + esc(f.id) + '">' + (sure ? 'Sure? Forget it' : 'Forget') + '</button></div></li>';
    }).join('') + '</ul>';
    if (this.editing) { var inp = box.querySelector('input[data-edit]'); if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } }
  };
  View.prototype.factAction = function (what, id, el) {
    var self = this;
    if (what === 'edit') { this.editing = id; this.confirmForget = null; this.renderLearned(); return; }
    if (what === 'cancel') { this.editing = null; this.renderLearned(); return; }
    if (what === 'forget' && this.confirmForget !== id) { this.confirmForget = id; this.renderLearned(); var me = this; setTimeout(function () { if (me.confirmForget === id) { me.confirmForget = null; me.renderLearned(); } }, 5000); return; }
    var body = { id: id }, route = what;
    if (what === 'save') { var inp = this.box.querySelector('input[data-edit="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]'); body.text = inp ? inp.value.trim() : ''; route = 'edit'; if (!body.text) { this.toast('Keep it to one short line.'); return; } }
    var btns = this.box.querySelectorAll('[data-id="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]'); btns.forEach(function (b) { b.disabled = true; });
    this.post('/api/ai/memory/' + route, body).then(function (r) {
      self.editing = null; self.confirmForget = null; self.toast(r.message || 'Done.');
      return self.loadMem().then(function () { self.loadProfile(); });
    }, function (e) {
      btns.forEach(function (b) { b.disabled = false; });
      self.toast((e && e.r && e.r.message) || 'Couldn\'t do that right now.', 'bad');
    });
  };
  View.prototype.renderChats = function () {
    var box = this.q('[data-card="chats"] .hg-br-cb'); if (!box) return;
    var cs = (this.recent && this.recent.chats) || [];
    box.innerHTML = cs.length ? '<ul class="hg-br-mini">' + cs.filter(function (c) { return c && typeof c.p === 'string' && typeof c.t === 'string'; }).slice(0, 8).map(function (c) {
      return '<li><a href="#" data-open="' + esc(c.p) + '"><b>' + esc(c.t.replace(/^\d{4}-\d\d-\d\d-?/, '').replace(/-/g, ' ') || c.t) + '</b><span>' + esc(relTime(c.m)) + '</span></a></li>';
    }).join('') + '</ul>' : '<p class="hg-br-muted">No saved chats yet. Talks from the Talk tab land here.</p>';
  };
  View.prototype.renderChanged = function () {
    var box = this.q('[data-card="changed"] .hg-br-cb'); if (!box) return;
    var ns = (this.recent && this.recent.notes) || [];
    box.innerHTML = ns.length ? '<ul class="hg-br-mini">' + ns.filter(function (c) { return c && typeof c.p === 'string'; }).slice(0, 6).map(function (c) {
      return '<li><a href="#" data-open="' + esc(c.p) + '">' + kindIcon(c.k) + '<b>' + esc(c.t || '') + '</b><span>' + esc(relTime(c.m)) + '</span></a></li>';
    }).join('') + '</ul>' : '<p class="hg-br-muted">Nothing changed lately.</p>';
  };

  View.prototype.destroy = function () {
    this.alive = false; clearTimeout(this.pollT);
    this.timers.forEach(function (t) { clearInterval(t); }); this.timers = [];
    if (this._onDoc) document.removeEventListener('mousedown', this._onDoc);
    if (this._onKey) document.removeEventListener('keydown', this._onKey);
    if (this._onVis) document.removeEventListener('visibilitychange', this._onVis);
    if (this._onHash) window.removeEventListener('hashchange', this._onHash);
  };

  var inst = null;
  window.HGViews.brain = {
    title: 'Brain',
    icon: I.brain,
    render: function (container, ctx) { if (inst) inst.destroy(); inst = new View(container, ctx); inst.render(); },
    destroy: function () { if (inst) inst.destroy(); inst = null; }
  };
  /* small hook for other views (Talk answers link the note they used) */
  window.HGBrain = { open: function (path) { if (inst) { location.hash = '#brain'; inst.openNote(path); } else { lsPut({ last: path }); location.hash = '#brain'; } }, Renderer: Renderer };
})();
