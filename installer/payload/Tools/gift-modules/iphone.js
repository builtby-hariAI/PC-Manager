/* PC Manager: {{AI_NAME_JS}} > iPhone. Lets the local AI look at the phone screen over a cable.
   Cable path: iPhone (USB-C) -> USB-C to HDMI adapter or cable -> capture card (internal PCIe card or a USB one) -> Windows sees a video input.
   The page reads that input with getUserMedia. Fallback: pick or drop a screenshot.
   Rules: the camera starts ONLY on "Show my phone" and is released on Stop or when you leave the page. One frame is grabbed ONLY when you press
   "Ask about my screen" (no timers, no auto capture). The frame is sent to /api/vision/ask (vision-server-snippet.ps1); answers stream back via the chat poll route.
   Class prefix: hg-ip- */
(function () {
  'use strict';
  var V = window.HGViews = window.HGViews || {};
  var MAXSIDE = 1280, QUALITY = 0.8, MAXFILE = 25 * 1024 * 1024;
  var UNREACH = "The app isn't answering. It may be restarting, try again in a few seconds.";
  var instances = [];

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function clean(s) { return String(s == null ? '' : s).replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/[\u2013\u2014]/g, ', ').replace(/ ,/g, ','); }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { } }

  var TIP = 'Windows can not mirror an iPhone over a USB cable by itself. This trick makes the phone look like a camera: a USB-C to HDMI adapter (or cable) goes from the phone into a capture card. The card can be an internal one in a PCIe slot, or a small USB one. Any card that shows up in Windows as a video input works. Nothing leaves this PC.';

  function render(el, ctx) {
    el.classList.add('hg-ip');
    var st = { el: el, ctx: ctx, stream: null, devices: [], shot: null, job: null, busy: false, dead: false, thumbUrl: null };
    el.innerHTML =
      '<div class="hg-ip-head"><div><h2 class="hg-ip-title">Show my iPhone to your AI</h2>' +
      '<p class="hg-ip-lede">Plug the phone in, press Show my phone, then ask about whatever is on its screen. It only looks when you press a button.</p></div></div>' +
      '<section class="hg-ip-card hg-ip-status" aria-live="polite"><span class="hg-ip-dot"></span><div class="hg-ip-stbody"><b class="hg-ip-sttext">Checking...</b><span class="hg-ip-stsub"></span></div>' +
      '<button type="button" class="act hg-ip-recheck">Look again</button></section>' +
      '<section class="hg-ip-card hg-ip-buy"><h3>What you need <i data-info="iphone.buy" data-text="' + esc(TIP) + '"></i></h3>' +
      '<ol class="hg-ip-steps"><li><b>A USB-C to HDMI adapter or cable.</b> Your iPhone is USB-C, so it plugs straight in and sends its screen out as HDMI.</li>' +
      '<li><b>A capture card.</b> An internal card in a PCIe slot on the motherboard, or a small USB one. Any card that shows up in Windows as a video input works.</li>' +
      '<li><b>An HDMI cable</b> from the adapter into the capture card. Then press Show my phone here.</li></ol></section>' +
      '<section class="hg-ip-card hg-ip-live"><h3>Live phone screen</h3>' +
      '<div class="hg-ip-row"><label class="hg-ip-lab" for="hg-ip-dev">Video input</label><select id="hg-ip-dev" class="hg-ip-dev" aria-label="Video input"></select>' +
      '<button type="button" class="act primary hg-ip-start">Show my phone</button><button type="button" class="act hg-ip-stop" disabled>Stop</button></div>' +
      '<div class="hg-ip-stage"><video class="hg-ip-video" muted playsinline hidden></video><div class="hg-ip-empty">Nothing is showing yet. The camera stays off until you press Show my phone.</div></div>' +
      '<p class="hg-ip-msg" role="status"></p></section>' +
      '<section class="hg-ip-card hg-ip-shot"><h3>No cable? Use a screenshot <i data-info="iphone.shot" data-text="Take a screenshot on your phone, get it onto this PC, then drop it here or pick it. It is only read when you press Ask about my screen, and it is never saved."></i></h3>' +
      '<div class="hg-ip-drop" tabindex="0" role="button" aria-label="Choose a screenshot or drop one here"><span class="hg-ip-droptext">Drop a screenshot here, or click to choose one</span>' +
      '<img class="hg-ip-shotimg" alt="Your screenshot" hidden></div><input type="file" class="hg-ip-file" accept="image/*" hidden>' +
      '<div class="hg-ip-shotbar" hidden><span class="hg-ip-shotname"></span><button type="button" class="act hg-ip-shotclear">Remove</button></div></section>' +
      '<section class="hg-ip-card hg-ip-ask"><h3>Ask about my screen</h3>' +
      '<label class="hg-ip-lab" for="hg-ip-q">Question (optional)</label>' +
      '<textarea id="hg-ip-q" class="hg-ip-q" rows="2" maxlength="400" placeholder="Like: what is this message asking me?"></textarea>' +
      '<div class="hg-ip-row"><button type="button" class="act primary hg-ip-ask-btn" disabled>Ask about my screen</button><button type="button" class="act hg-ip-ask-stop" hidden>Stop</button>' +
      '<span class="hg-ip-askhint">Starts your AI if it is asleep. The first answer can take a minute.</span></div>' +
      '<div class="hg-ip-answer" aria-live="polite" hidden><img class="hg-ip-thumb" alt="The picture I looked at" hidden><div class="hg-ip-anstext"></div></div></section>';
    var q = function (s) { return el.querySelector(s); };
    st.q = q; ctx.enhance && ctx.enhance(el);
    var sel = q('.hg-ip-dev');

    function setMsg(t, bad) { var m = q('.hg-ip-msg'); m.textContent = t || ''; m.classList.toggle('hg-ip-bad', !!bad); }
    function liveFrame() { var v = q('.hg-ip-video'); return !!(st.stream && v && v.readyState >= 2 && v.videoWidth > 0); }
    function updateAsk() { q('.hg-ip-ask-btn').disabled = st.busy || !(liveFrame() || st.shot); }

    function paintStatus() {
      var s = q('.hg-ip-status'), n = st.devices.length, t = q('.hg-ip-sttext'), sub = q('.hg-ip-stsub');
      var md = navigator.mediaDevices;
      if (!md || !md.getUserMedia) { s.className = 'hg-ip-card hg-ip-status hg-ip-s-bad'; t.textContent = 'This page can not use a video input here'; sub.textContent = 'Open the app from its desktop icon. You can still use a screenshot below.'; return; }
      var cap = st.devices.filter(function (d) { return /capture|hdmi|usb video|ms2109|ms2130|elgato|avermedia|magewell|cam link|video/i.test(d.label || ''); });
      if (!n) { s.className = 'hg-ip-card hg-ip-status hg-ip-s-warn'; t.textContent = 'No capture card or camera found yet'; sub.textContent = 'Plug the card in, then press Look again. You can use a screenshot meanwhile.'; }
      else if (cap.length) { s.className = 'hg-ip-card hg-ip-status hg-ip-s-ok'; t.textContent = 'Capture device found: ' + cap[0].label; sub.textContent = n > 1 ? n + ' video inputs in total. Pick the right one below.' : 'Ready when you are.'; }
      else { s.className = 'hg-ip-card hg-ip-status hg-ip-s-ok'; t.textContent = n === 1 ? '1 video input found' : n + ' video inputs found'; sub.textContent = 'Names show up after you press Show my phone once. Pick the capture card in the list below.'; }
    }
    function paintDevices() {
      var want = sel.value || lsGet('hg-iphone-dev') || '';
      sel.innerHTML = '';
      if (!st.devices.length) { var o0 = document.createElement('option'); o0.value = ''; o0.textContent = 'No video input found'; sel.appendChild(o0); sel.disabled = true; }
      else {
        sel.disabled = !!st.stream;
        st.devices.forEach(function (d, i) { var o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || ('Video input ' + (i + 1)); sel.appendChild(o); });
        var has = st.devices.some(function (d) { return d.deviceId === want; });
        if (has) sel.value = want;
        else { var c = st.devices.filter(function (d) { return /capture|hdmi|usb video|ms2109|ms2130|elgato|avermedia|magewell|cam link/i.test(d.label || ''); })[0]; if (c) sel.value = c.deviceId; }
      }
      q('.hg-ip-start').disabled = !st.devices.length || !!st.stream;
    }
    function scan() {
      var md = navigator.mediaDevices;
      if (!md || !md.enumerateDevices) { st.devices = []; paintStatus(); paintDevices(); return Promise.resolve(); }
      return md.enumerateDevices().then(function (l) { st.devices = l.filter(function (d) { return d.kind === 'videoinput'; }); }, function () { st.devices = []; })
        .then(function () { if (st.dead) return; paintStatus(); paintDevices(); });
    }

    function stopStream() {
      if (st.stream) { st.stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { } }); st.stream = null; }
      var v = q('.hg-ip-video'); if (v) { try { v.pause(); } catch (e) { } v.srcObject = null; v.hidden = true; }
      var e = q('.hg-ip-empty'); if (e) e.hidden = false;
      var b = q('.hg-ip-start'); if (b) { b.disabled = !st.devices.length; }
      var s = q('.hg-ip-stop'); if (s) s.disabled = true;
      if (sel) sel.disabled = !st.devices.length;
      updateAsk();
    }
    function startStream() {
      var md = navigator.mediaDevices;
      if (!md || !md.getUserMedia) { setMsg('This page can not use a video input here.', true); return; }
      if (st.stream) return;
      var id = sel.value, vc = { width: { ideal: 1920 }, height: { ideal: 1080 } };
      if (id) vc.deviceId = { exact: id };
      q('.hg-ip-start').disabled = true; setMsg('Opening the video input...');
      md.getUserMedia({ video: vc, audio: false }).then(function (s) {
        if (st.dead || !st.el.isConnected || !isActive(st)) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
        st.stream = s; lsSet('hg-iphone-dev', sel.value);
        var v = q('.hg-ip-video'); v.srcObject = s; v.hidden = false; q('.hg-ip-empty').hidden = true;
        var p = v.play(); if (p && p.catch) p.catch(function () { });
        v.onloadeddata = updateAsk; v.onplaying = updateAsk;
        q('.hg-ip-stop').disabled = false; sel.disabled = true; setMsg('Showing live. Press Stop when you are done, it also stops when you leave this page.');
        s.getVideoTracks().forEach(function (t) { t.onended = function () { if (st.stream === s) { stopStream(); setMsg('The video input went away. Check the cable and press Show my phone again.', true); scan(); } }; });
        scan();
        updateAsk();
      }, function (e) {
        var n = e && e.name;
        q('.hg-ip-start').disabled = !st.devices.length;
        if (n === 'NotAllowedError' || n === 'SecurityError') setMsg('The browser blocked the video input. Allow it in the address bar, then try again.', true);
        else if (n === 'NotFoundError' || n === 'OverconstrainedError') { setMsg('That video input is not there any more. Press Look again and pick one.', true); scan(); }
        else if (n === 'NotReadableError' || n === 'AbortError') setMsg('Another app is using that video input. Close it and try again.', true);
        else setMsg('Could not open the video input. Try again.', true);
      });
    }

    /* frame grabbing: only called from the Ask button */
    function toJpeg(src, w, h) {
      var sc = Math.min(1, MAXSIDE / Math.max(w, h)), cw = Math.max(1, Math.round(w * sc)), ch = Math.max(1, Math.round(h * sc));
      var c = document.createElement('canvas'); c.width = cw; c.height = ch;
      var g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, cw, ch); g.drawImage(src, 0, 0, cw, ch);
      return new Promise(function (res) { c.toBlob(function (b) { res(b); }, 'image/jpeg', QUALITY); });
    }
    function blobToB64(b) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { var s = String(r.result || ''); res(s.slice(s.indexOf(',') + 1)); }; r.onerror = rej; r.readAsDataURL(b); }); }
    function grab() {
      if (liveFrame()) { var v = q('.hg-ip-video'); return toJpeg(v, v.videoWidth, v.videoHeight); }
      if (st.shot) return Promise.resolve(st.shot.blob);
      return Promise.resolve(null);
    }

    /* screenshot picker */
    function loadShot(file) {
      if (!file) return;
      if (!/^image\//.test(file.type)) { setMsg('That is not a picture.', true); return; }
      if (file.size > MAXFILE) { setMsg('That picture is too big. Pick one under 25 MB.', true); return; }
      var url = URL.createObjectURL(file), im = new Image();
      im.onload = function () {
        toJpeg(im, im.naturalWidth, im.naturalHeight).then(function (b) {
          URL.revokeObjectURL(url);
          if (!b) { setMsg('Could not read that picture.', true); return; }
          clearShot(true); st.shot = { blob: b, name: file.name || 'screenshot' };
          var img = q('.hg-ip-shotimg'); st.shotUrl = URL.createObjectURL(b); img.src = st.shotUrl; img.hidden = false; q('.hg-ip-droptext').hidden = true;
          q('.hg-ip-shotbar').hidden = false; q('.hg-ip-shotname').textContent = 'Screenshot ready';
          setMsg(''); updateAsk();
        });
      };
      im.onerror = function () { URL.revokeObjectURL(url); setMsg('Could not read that picture. Try a PNG or JPEG.', true); };
      im.src = url;
    }
    function clearShot(keepUi) {
      if (st.shotUrl) { URL.revokeObjectURL(st.shotUrl); st.shotUrl = null; }
      st.shot = null;
      var img = q('.hg-ip-shotimg'); if (img) { img.hidden = true; img.removeAttribute('src'); }
      if (!keepUi) { q('.hg-ip-droptext').hidden = false; q('.hg-ip-shotbar').hidden = true; updateAsk(); }
    }

    /* asking */
    function showAnswer(text, tone) {
      var a = q('.hg-ip-answer'); a.hidden = false; a.classList.toggle('hg-ip-bad', tone === 'bad');
      q('.hg-ip-anstext').textContent = text;
    }
    function setBusy(b) { st.busy = b; q('.hg-ip-ask-stop').hidden = !b; updateAsk(); q('.hg-ip-ask-btn').textContent = b ? 'Looking...' : 'Ask about my screen'; }
    function ask() {
      if (st.busy) return;
      if (st.ctx.online === false) { showAnswer("Open the app from its desktop icon to ask your AI.", 'bad'); return; }
      setBusy(true); showAnswer('Grabbing one picture...');
      grab().then(function (blob) {
        if (!blob) { setBusy(false); showAnswer('Nothing to look at yet. Press Show my phone or pick a screenshot.', 'bad'); return null; }
        if (st.thumbUrl) URL.revokeObjectURL(st.thumbUrl);
        st.thumbUrl = URL.createObjectURL(blob); var th = q('.hg-ip-thumb'); th.src = st.thumbUrl; th.hidden = false;
        return blobToB64(blob).then(function (b64) {
          showAnswer('Sending it to your AI. If it was asleep it is waking up, that can take a minute.');
          return Promise.resolve(ctx.api.post('/api/vision/ask', { image: b64, question: q('.hg-ip-q').value.trim() }));
        });
      }).then(function (r) {
        if (r === null || r === undefined && !st.busy) return;
        if (!r || r.ok === false) { setBusy(false); showAnswer(friendly(r), 'bad'); return; }
        st.job = { id: r.id, from: 0, text: '', fails: 0, t: 0, t0: Date.now() };
        poll(st.job);
      }, function (e) { setBusy(false); showAnswer(friendly(null, e), 'bad'); });
    }
    function friendly(r, e) {
      var m = String((r && r.message) || (e && e.message) || '');
      if (!m || /abort|failed to fetch|network|timeout|timed out|forbidden|bad request|said \d{3}|something went wrong|not found|too large|offline/i.test(m)) {
        if (/too large/i.test(m)) return 'That picture is too big. Try a smaller one.';
        return UNREACH;
      }
      return clean(m).replace(/\bhelper\b/gi, "app's background part");
    }
    function poll(job) {
      if (st.dead || st.job !== job) return;
      Promise.resolve(ctx.api.get('/api/ai/chat/poll?id=' + encodeURIComponent(job.id) + '&from=' + job.from)).then(function (r) {
        if (st.dead || st.job !== job) return;
        if (!r || r.ok === false) {
          if (r && r.state === 'gone') { st.job = null; setBusy(false); showAnswer('That answer is gone. Ask again.', 'bad'); return; }
          throw new Error('x');
        }
        job.fails = 0;
        if (r.text) { job.text += r.text; job.from = r.len; showAnswer(clean(job.text)); }
        else if (r.state === 'starting') showAnswer('Waking your AI... the first answer can take a minute.');
        else if (r.state === 'running' && !job.text) showAnswer('Looking at your screen...');
        if (r.state === 'done') { st.job = null; setBusy(false); if (!clean(job.text).trim()) showAnswer('I looked but had nothing to say. Try asking something about it.'); return; }
        if (r.state === 'stopped') { st.job = null; setBusy(false); showAnswer(job.text ? clean(job.text) + '\n\n(stopped)' : 'Stopped.'); return; }
        if (r.state === 'error') { st.job = null; setBusy(false); showAnswer(friendly(r), 'bad'); return; }
        var quiet = Date.now() - (job.t0 || Date.now());
        job.t = setTimeout(function () { poll(job); }, job.text ? 200 : quiet < 15000 ? 500 : 1000);
      }, function () {
        job.fails++;
        if (job.fails > 8) { st.job = null; setBusy(false); showAnswer(UNREACH, 'bad'); return; }
        job.t = setTimeout(function () { poll(job); }, Math.min(1500, 300 * job.fails));
      });
    }
    function stopAsk() {
      var j = st.job; if (!j) return;
      Promise.resolve(ctx.api.post('/api/ai/chat', { op: 'stop', id: j.id })).catch(function () { });
    }

    /* wiring */
    q('.hg-ip-start').addEventListener('click', startStream);
    q('.hg-ip-stop').addEventListener('click', function () { stopStream(); setMsg('Stopped. The camera is released.'); });
    q('.hg-ip-recheck').addEventListener('click', function () { scan(); });
    q('.hg-ip-ask-btn').addEventListener('click', ask);
    q('.hg-ip-ask-stop').addEventListener('click', stopAsk);
    var drop = q('.hg-ip-drop'), file = q('.hg-ip-file');
    drop.addEventListener('click', function () { file.click(); });
    drop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
    file.addEventListener('change', function () { loadShot(file.files && file.files[0]); file.value = ''; });
    ['dragenter', 'dragover'].forEach(function (n) { drop.addEventListener(n, function (e) { e.preventDefault(); drop.classList.add('hg-ip-over'); }); });
    ['dragleave', 'drop'].forEach(function (n) { drop.addEventListener(n, function (e) { e.preventDefault(); drop.classList.remove('hg-ip-over'); }); });
    drop.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; loadShot(f); });
    q('.hg-ip-shotclear').addEventListener('click', function () { clearShot(false); });

    /* leaving the page releases the camera */
    function onHash() { setTimeout(function () { if (!isActive(st)) { stopStream(); } }, 60); }
    function onHide() { stopStream(); }
    function onDev() { scan(); }
    window.addEventListener('hashchange', onHash);
    window.addEventListener('pagehide', onHide);
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', onDev);
    st.off = function () {
      st.dead = true; stopStream(); if (st.job) { clearTimeout(st.job.t); st.job = null; }
      window.removeEventListener('hashchange', onHash); window.removeEventListener('pagehide', onHide);
      if (navigator.mediaDevices && navigator.mediaDevices.removeEventListener) navigator.mediaDevices.removeEventListener('devicechange', onDev);
      if (st.thumbUrl) URL.revokeObjectURL(st.thumbUrl); clearShot(true);
    };
    st.stopStream = stopStream;
    instances.push(st);
    scan();
  }
  function isActive(st) {
    if (!st.el.isConnected) return false;
    var v = st.el.closest('.view'); return !v || v.classList.contains('active');
  }

  V.iphone = {
    title: 'iPhone',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>',
    render: render,
    destroy: function () { instances.forEach(function (s) { if (s.off) s.off(); }); instances = []; }
  };
})();
