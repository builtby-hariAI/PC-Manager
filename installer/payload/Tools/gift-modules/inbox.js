/* PC Manager - INBOX view. Drop or pick any files; they are saved to the Inbox folder inside the Developer folder.
   Contract (all routes need X-HG-Token, see inbox-server-snippet.ps1):
     GET  /api/inbox/list                  -> { ok, folder, freeBytes, maxBytes, chunkBytes, noOpen[], items:[{name,size,ext,modified}] }
     POST /api/inbox/begin {name,total}    -> { ok, u, name, chunkBytes }
     POST /api/inbox/upload?u=&off=        raw bytes of one piece (sent with XHR so each file shows progress)
     POST /api/inbox/cancel {u}            POST /api/inbox/open|reveal|remove {name}     POST /api/inbox/folder
   Files go one at a time, in pieces, so a huge file never ties up the app. Nothing uploaded is ever run from here. */
(function () {
  'use strict';
  window.HGViews = window.HGViews || {};

  var SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">';
  var P = {
    inbox: '<path d="M4 13h4l1.5 3h5L16 13h4"/><path d="M5.5 5h13L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5z"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>',
    open: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    bin: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="M21 16l-5-5-9 9"/>',
    video: '<rect x="3" y="5" width="13" height="14" rx="2"/><path d="M16 10l5-3v10l-5-3"/>',
    audio: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
    doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
    code: '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13 6l-2 12"/>',
    app: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 8h18M7 13l2 2-2 2M11 17h5"/>',
    file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>'
  };
  var KIND = {
    image: 'jpg jpeg png gif bmp webp heic heif tif tiff svg ico raw cr2 nef arw psd avif',
    video: 'mp4 mkv mov avi webm m4v wmv flv mts m2ts ts',
    audio: 'mp3 wav flac m4a aac ogg wma opus',
    archive: 'zip rar 7z tar gz tgz bz2 xz iso img cab',
    doc: 'pdf doc docx xls xlsx ppt pptx txt md rtf csv odt ods odp epub',
    code: 'js ts tsx jsx py cs cpp c h hpp java go rs html htm css json xml yml yaml toml sh sql ipynb lua rb php kt swift',
    app: 'exe msi bat cmd com scr lnk vbs ps1 appx msix jar reg dll sys'
  };
  var NO_OPEN = ['exe', 'com', 'bat', 'cmd', 'ps1', 'psm1', 'psd1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'msi', 'msp', 'scr', 'pif', 'lnk', 'url', 'hta', 'cpl', 'reg', 'jar', 'appx', 'msix', 'inf', 'chm', 'msc', 'dll', 'sys', 'py', 'pyw'];
  var S = null;

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls.split(' ').map(function (c) { return 'hg-inbox-' + c; }).join(' '); if (text != null) e.textContent = text; return e; }
  function ico(name) { var s = document.createElement('span'); s.className = 'hg-inbox-ico'; s.setAttribute('aria-hidden', 'true'); s.innerHTML = SVG + (P[name] || P.file) + '</svg>'; return s; }
  function btn(label, icon, cls) { var b = el('button', 'btn' + (cls ? ' ' + cls : '')); b.type = 'button'; if (icon) b.appendChild(ico(icon)); b.appendChild(el('span', null, label)); return b; }
  function kindOf(ext) { ext = String(ext || '').toLowerCase(); for (var k in KIND) { if ((' ' + KIND[k] + ' ').indexOf(' ' + ext + ' ') >= 0) return k; } return 'file'; }
  function size(b) { b = +b || 0; if (b < 1024) return b + ' B'; var u = ['KB', 'MB', 'GB', 'TB'], i = -1; do { b /= 1024; i++; } while (b >= 1024 && i < 3); return (b >= 100 ? b.toFixed(0) : b.toFixed(1)) + ' ' + u[i]; }
  function when(s) { var d = new Date(s); if (isNaN(d)) return ''; return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) + ', ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }
  function token() { var m = document.querySelector('meta[name="hg-token"]'); return m ? m.getAttribute('content') || '' : ''; }
  function toast(m, k) { if (S && S.ctx.toast) S.ctx.toast(m, k); }
  function post(path, body) { return S.ctx.api.post(path, body || {}); }
  function extOf(n) { var i = String(n).lastIndexOf('.'); return i > 0 ? n.slice(i + 1).toLowerCase() : ''; }
  function isVisible() { return S && S.el.root && S.el.root.offsetParent !== null; }

  /* ---------- the list ---------- */
  function load() {
    if (!S || !S.ctx.online) return;
    S.ctx.api.get('/api/inbox/list').then(function (r) {
      if (!S) return;
      if (!r || r.ok === false) { S.el.note.textContent = (r && r.message) || "Couldn't read the Inbox."; return; }
      S.data = r; if (Array.isArray(r.noOpen) && r.noOpen.length) NO_OPEN = r.noOpen;
      S.el.where.textContent = r.folder || '';
      S.el.free.textContent = (r.freeBytes != null ? size(r.freeBytes) + ' free. ' : '') + 'Up to 20 GB per file.';
      paintList();
    }, function () { if (S) S.el.note.textContent = "The app's background part did not answer. Try Refresh in a moment."; });
  }
  function paintList() {
    var box = S.el.list; box.innerHTML = '';
    var items = (S.data && S.data.items) || [];
    S.el.count.textContent = items.length ? items.length + (items.length === 1 ? ' file' : ' files') : '';
    if (!items.length) { box.appendChild(el('p', 'empty', 'Your Inbox is empty. Drop something in.')); return; }
    items.forEach(function (it) {
      var row = el('div', 'row'), k = kindOf(it.ext);
      var badge = el('span', 'type t-' + k); badge.appendChild(ico(k)); row.appendChild(badge);
      var txt = el('div', 'txt'); var nm = el('div', 'name', it.name); nm.title = it.name; txt.appendChild(nm);
      txt.appendChild(el('div', 'meta', size(it.size) + '  ·  ' + when(it.modified))); row.appendChild(txt);
      var acts = el('div', 'acts');
      var bOpen = btn('Open', 'open');
      if (NO_OPEN.indexOf(String(it.ext || '').toLowerCase()) >= 0 || !it.ext) { bOpen.disabled = true; bOpen.title = 'Programs and scripts are never started from here. Use Show in folder.'; }
      bOpen.addEventListener('click', function () { act('/api/inbox/open', it.name, bOpen); });
      var bShow = btn('Show in folder', 'folder'); bShow.addEventListener('click', function () { act('/api/inbox/reveal', it.name, bShow); });
      var bDel = btn('Remove', 'bin', 'ghost'); bDel.addEventListener('click', function () { askRemove(acts, it.name); });
      acts.appendChild(bOpen); acts.appendChild(bShow); acts.appendChild(bDel); row.appendChild(acts);
      box.appendChild(row);
    });
  }
  function act(path, name, b) {
    if (b) b.disabled = true;
    post(path, { name: name }).then(function (r) { toast(r.message || (r.ok ? 'Done.' : 'That did not work.'), r.ok ? 'ok' : 'bad'); if (r.ok && /remove/.test(path)) load(); },
      function () { toast("The app's background part did not answer.", 'bad'); }).then(function () { if (b) b.disabled = false; });
  }
  /* in-page confirm (no popup window) */
  function askRemove(acts, name) {
    var keep = Array.prototype.slice.call(acts.childNodes);
    acts.innerHTML = '';
    var q = el('span', 'ask', 'Send to the Recycle Bin?');
    var yes = btn('Yes, remove', 'bin', 'danger'), no = btn('Keep it', null, 'ghost');
    function back() { acts.innerHTML = ''; keep.forEach(function (n) { acts.appendChild(n); }); }
    yes.addEventListener('click', function () { yes.disabled = true; no.disabled = true; act('/api/inbox/remove', name, null); setTimeout(back, 400); });
    no.addEventListener('click', back);
    acts.appendChild(q); acts.appendChild(yes); acts.appendChild(no); no.focus();
  }

  /* ---------- uploads ---------- */
  function addFiles(list) {
    if (!S) return;
    if (!S.ctx.online) { toast("Open via the PC Manager desktop icon to use the Inbox.", 'bad'); return; }
    var max = (S.data && S.data.maxBytes) || 21474836480;
    Array.prototype.forEach.call(list, function (f) {
      var job = { file: f, name: f.name, size: f.size, sent: 0, state: 'wait', msg: 'Waiting' };
      if (f.size > max) { job.state = 'bad'; job.msg = 'Too big. The Inbox takes files up to 20 GB each.'; }
      S.jobs.push(job); paintJob(job);
    });
    pump();
  }
  function paintJob(job) {
    if (!job.row) {
      job.row = el('div', 'job'); var k = kindOf(extOf(job.name));
      var badge = el('span', 'type t-' + k); badge.appendChild(ico(k)); job.row.appendChild(badge);
      var mid = el('div', 'txt'); var nm = el('div', 'name', job.name); nm.title = job.name; mid.appendChild(nm);
      job.bar = el('div', 'bar'); job.fill = el('div', 'fill'); job.bar.appendChild(job.fill); mid.appendChild(job.bar);
      job.stat = el('div', 'meta'); mid.appendChild(job.stat); job.row.appendChild(mid);
      job.stop = btn('Stop', null, 'ghost'); job.stop.addEventListener('click', function () { stopJob(job); }); job.row.appendChild(job.stop);
      S.el.jobs.appendChild(job.row); S.el.jobsWrap.hidden = false;
    }
    var pct = job.size ? Math.min(100, Math.floor(job.sent * 100 / job.size)) : (job.state === 'done' ? 100 : 0);
    job.fill.style.width = (job.state === 'done' ? 100 : pct) + '%';
    job.row.className = 'hg-inbox-job hg-inbox-' + job.state;
    job.stat.textContent = job.state === 'up' ? 'Uploading ' + pct + '%  ·  ' + size(job.sent) + ' of ' + size(job.size) : job.msg;
    job.stop.hidden = !(job.state === 'up' || job.state === 'wait');
  }
  function stopJob(job) {
    job.stopped = true;
    if (job.xhr) try { job.xhr.abort(); } catch (_) { }
    if (job.u) post('/api/inbox/cancel', { u: job.u }).catch(function () { });
    job.state = 'bad'; job.msg = 'Stopped.'; paintJob(job);
  }
  function pump() {
    if (!S || S.busy) return;
    var job = S.jobs.filter(function (j) { return j.state === 'wait'; })[0];
    if (!job) { return; }
    S.busy = true; job.state = 'up'; paintJob(job);
    post('/api/inbox/begin', { name: job.name, total: job.size }).then(function (r) {
      if (!r || !r.ok || !r.u) throw new Error((r && r.message) || "Couldn't start the upload.");
      if (job.stopped) { post('/api/inbox/cancel', { u: r.u }).catch(function () { }); throw new Error('Stopped.'); }
      job.u = r.u; job.chunk = r.chunkBytes || 33554432;
      return sendFrom(job, 0, 0);
    }).then(function (r) {
      job.state = 'done'; job.sent = job.size;
      job.msg = 'Saved' + (r && r.name && r.name !== job.name ? ' as ' + r.name : '') + '  ·  ' + size(job.size);
    }, function (e) {
      if (job.stopped) { job.msg = 'Stopped.'; } else { job.msg = (e && e.message) || 'The upload stopped.'; if (job.u) post('/api/inbox/cancel', { u: job.u }).catch(function () { }); }
      job.state = 'bad';
    }).then(function () {
      if (!S) return; paintJob(job); S.busy = false; load(); pump();
    });
  }
  function sendFrom(job, off, tries) {
    return piece(job, off).then(function (r) {
      if (r.done) return r;
      return sendFrom(job, r.received, 0);
    }, function (e) {
      if (job.stopped) throw e;
      if (e && e.received != null && tries < 3) return sendFrom(job, e.received, tries + 1);
      if (e && e.retry && tries < 3) return new Promise(function (res) { setTimeout(res, 1500); }).then(function () { return sendFrom(job, off, tries + 1); });
      throw e;
    });
  }
  function piece(job, off) {
    return new Promise(function (res, rej) {
      var end = Math.min(off + job.chunk, job.size), x = new XMLHttpRequest(); job.xhr = x;
      x.open('POST', '/api/inbox/upload?u=' + encodeURIComponent(job.u) + '&off=' + off);
      x.setRequestHeader('X-HG-Token', token());
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      x.upload.onprogress = function (e) { job.sent = off + e.loaded; paintJob(job); };
      x.onload = function () {
        var j = {}; try { j = JSON.parse(x.responseText); } catch (_) { }
        if (x.status >= 200 && x.status < 300 && j.ok !== false) { job.sent = j.received || end; return res(j); }
        var err = new Error(j.message || 'The upload stopped.');
        if (x.status === 409 && typeof j.received === 'number') err.received = j.received;
        rej(err);
      };
      x.onerror = function () { var err = new Error("The app's background part did not answer. Try the file again."); err.retry = true; rej(err); };
      x.onabort = function () { rej(new Error('Stopped.')); };
      x.send(job.file.slice(off, end));
    });
  }

  /* ---------- drag and drop ---------- */
  function hasFiles(e) { var t = e.dataTransfer && e.dataTransfer.types; return !!t && Array.prototype.indexOf.call(t, 'Files') >= 0; }
  function dropped(e) {
    var dt = e.dataTransfer, files = [], folders = 0;
    if (dt.items && dt.items.length) {
      Array.prototype.forEach.call(dt.items, function (it) {
        if (it.kind !== 'file') return;
        var en = it.webkitGetAsEntry && it.webkitGetAsEntry();
        if (en && en.isDirectory) { folders++; return; }
        var f = it.getAsFile(); if (f) files.push(f);
      });
    } else { files = Array.prototype.slice.call(dt.files || []); }
    if (folders) toast('Folders are skipped. Open the folder and drop the files inside it.', 'bad');
    if (files.length) addFiles(files);
  }
  function onDocOver(e) { if (!isVisible() || !hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; S.el.zone.classList.add('hg-inbox-over'); }
  function onDocLeave(e) { if (S && (!e.relatedTarget || e.relatedTarget === document.documentElement)) S.el.zone.classList.remove('hg-inbox-over'); }
  function onDocDrop(e) { if (!isVisible() || !hasFiles(e)) return; e.preventDefault(); S.el.zone.classList.remove('hg-inbox-over'); dropped(e); }

  function render(container, ctx) {
    if (S) destroy();
    S = { ctx: ctx || {}, jobs: [], busy: false, data: null, el: {} };
    if (!S.ctx.api) S.ctx.api = { get: function () { return Promise.reject(new Error('offline')); }, post: function () { return Promise.reject(new Error('offline')); } };
    container.innerHTML = '';
    var root = el('div', 'root');

    var head = el('div', 'head'), ht = el('div', 'head-text');
    ht.appendChild(el('h2', 'h1', 'Inbox'));
    var sub = el('p', 'sub', 'Drop any files here and they land in your Inbox folder: '); var where = el('span', 'path', ''); sub.appendChild(where); ht.appendChild(sub);
    head.appendChild(ht);
    var tools = el('div', 'tools');
    var refresh = btn('Refresh', 'refresh', 'ghost'); refresh.addEventListener('click', load);
    var openF = btn('Open Inbox folder', 'folder', 'primary');
    openF.addEventListener('click', function () { post('/api/inbox/folder').then(function (r) { toast(r.message || 'Opening...', r.ok ? 'ok' : 'bad'); }, function () { toast("The app's background part did not answer.", 'bad'); }); });
    tools.appendChild(refresh); tools.appendChild(openF); head.appendChild(tools);
    root.appendChild(head);

    var zone = el('div', 'zone'); zone.setAttribute('role', 'button'); zone.tabIndex = 0; zone.setAttribute('aria-label', 'Drop files here or choose files');
    var big = ico('upload'); big.className = 'hg-inbox-ico hg-inbox-big'; zone.appendChild(big);
    zone.appendChild(el('div', 'zone-t', 'Drop files here'));
    zone.appendChild(el('div', 'zone-s', 'Any type, as many as you like'));
    var input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.hidden = true;
    input.addEventListener('change', function () { if (input.files && input.files.length) addFiles(Array.prototype.slice.call(input.files)); input.value = ''; });
    var pick = btn('Choose files', 'upload', 'primary'); pick.addEventListener('click', function (e) { e.stopPropagation(); input.click(); });
    zone.appendChild(pick); zone.appendChild(input);
    var free = el('div', 'zone-s', 'Up to 20 GB per file.'); zone.appendChild(free);
    zone.addEventListener('click', function () { input.click(); });
    zone.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    root.appendChild(zone);

    var jobsWrap = el('div', 'card'); jobsWrap.hidden = true;
    var jh = el('div', 'card-h'); jh.appendChild(el('h3', 'h3', 'Uploads'));
    var clear = btn('Clear finished', null, 'ghost');
    clear.addEventListener('click', function () { S.jobs = S.jobs.filter(function (j) { if (j.state === 'done' || j.state === 'bad') { j.row.parentNode && j.row.parentNode.removeChild(j.row); return false; } return true; }); if (!S.jobs.length) jobsWrap.hidden = true; });
    jh.appendChild(clear); jobsWrap.appendChild(jh);
    var jobs = el('div', 'jobs'); jobsWrap.appendChild(jobs); root.appendChild(jobsWrap);

    var listWrap = el('div', 'card');
    var lh = el('div', 'card-h'); lh.appendChild(el('h3', 'h3', 'In your Inbox')); var count = el('span', 'count', ''); lh.appendChild(count); listWrap.appendChild(lh);
    var note = el('p', 'note', ''); listWrap.appendChild(note);
    var list = el('div', 'list'); listWrap.appendChild(list); root.appendChild(listWrap);

    container.appendChild(root);
    S.el = { root: root, zone: zone, where: where, free: free, jobs: jobs, jobsWrap: jobsWrap, list: list, count: count, note: note };
    if (!S.ctx.online) { list.appendChild(el('p', 'empty', "Open via the PC Manager desktop icon to use the Inbox.")); }
    document.addEventListener('dragover', onDocOver);
    document.addEventListener('dragleave', onDocLeave);
    document.addEventListener('drop', onDocDrop);
    load();
    S.timer = setInterval(function () { if (!document.hidden && isVisible() && !S.busy) load(); }, 60000);
  }

  function destroy() {
    if (!S) return;
    if (S.timer) clearInterval(S.timer);
    document.removeEventListener('dragover', onDocOver); document.removeEventListener('dragleave', onDocLeave); document.removeEventListener('drop', onDocDrop);
    S.jobs.forEach(function (j) { if (j.state === 'up' || j.state === 'wait') stopJob(j); });
    try { if (S.el.root && S.el.root.parentNode) S.el.root.parentNode.removeChild(S.el.root); } catch (_) { }
    S = null;
  }

  window.HGViews.inbox = { title: 'Inbox', icon: SVG + P.inbox + '</svg>', render: render, destroy: destroy };
})();
