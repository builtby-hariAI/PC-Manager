/* PC Manager - "Your PC" hero module. Offline: photos come from window.HG_PC_IMAGES
   (inlined by make-pc-images-js.py, load mypc-images.js first). Never fetches the internet. */
(function () {
  window.HGViews = window.HGViews || {};

  var ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2.5" width="12" height="19" rx="2"/><circle cx="12" cy="8" r="2.2"/><circle cx="12" cy="14.5" r="2.2"/><path d="M9.5 19h5"/></svg>';

  var MODEL = '{{PC_MODEL_JS}}';
  var SPECS = [
    ['CPU', '{{CPU_NAME_JS}}'],
    ['GPU', '{{GPU_NAME_JS}} {{GPU_VRAM_JS}}'],
    ['RAM', '{{RAM_DESC_JS}}'],
    ['Board', '{{BOARD_NAME_JS}}'],
    ['Storage', '{{STORAGE_SIZES_JS}}'],
    ['OS', '{{OS_NAME_JS}}']
  ];

  var instances = []; // one per container: hero and dashboard widget can coexist

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function fmtTemp(ctx, c) {
    if (typeof c !== 'number' || !isFinite(c) || c <= 0) return 'n/a';
    try { if (ctx && typeof ctx.temp === 'function') return ctx.temp(c); } catch (e) {}
    return Math.round(c) + ' °C / ' + Math.round(c * 9 / 5 + 32) + ' °F';
  }

  function images() {
    var a = window.HG_PC_IMAGES;
    if (!a || !a.length) return [];
    return a.filter(function (x) { return x && typeof x.src === 'string' && x.src.indexOf('data:image/') === 0; });
  }

  function go(st, i) {
    if (!st || st.dead || !st.n) return;
    st.i = (i + st.n) % st.n;
    st.track.style.transform = 'translateX(' + (-100 * st.i) + '%)';
    var dots = st.root.querySelectorAll('.hg-pc-dot');
    for (var k = 0; k < dots.length; k++) {
      dots[k].classList.toggle('hg-pc-on', k === st.i);
      dots[k].setAttribute('aria-current', k === st.i ? 'true' : 'false');
    }
    var cap = st.root.querySelector('.hg-pc-cap');
    if (cap) cap.textContent = st.imgs[st.i].caption || '';
    var slides = st.track.children;
    for (var j = 0; j < slides.length; j++) slides[j].setAttribute('aria-hidden', j === st.i ? 'false' : 'true');
  }

  function renderTemps(st) {
    if (!st || st.dead) return;
    var ctx = st.ctx, el = st.root.querySelector('.hg-pc-temps');
    if (!el) return;
    function paint(d) {
      if (st.dead) return;
      var cpu = d && d.cpu ? d.cpu.packageTemp : null, gpu = d && d.gpu ? d.gpu.temp : null;
      el.innerHTML =
        '<div class="hg-pc-temp"><span>CPU temp</span><b>' + esc(fmtTemp(ctx, cpu)) + '</b></div>' +
        '<div class="hg-pc-temp"><span>GPU temp</span><b>' + esc(fmtTemp(ctx, gpu)) + '</b></div>';
    }
    if (!ctx || !ctx.api || !ctx.api.get) return paint(null);
    Promise.resolve(ctx.api.get('/api/sensors')).then(paint, function () { paint(null); });
  }

  function isWidget(container) {
    try { return !!(container.classList.contains('mw') || (container.closest && container.closest('.widget'))); } catch (e) { return false; }
  }

  function build(container, ctx) {
    var imgs = images();
    /* Compact variant for a Home dashboard widget: photo + two temps, no chips, no own heading
       (the widget header already says "Your PC"), arrows sit under the photo instead of on it. */
    var compact = isWidget(container);
    var many = imgs.length > 1;
    var prevHtml = many ? '<button type="button" class="hg-pc-nav hg-pc-prev" aria-label="Previous photo"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg></button>' : '';
    var nextHtml = many ? '<button type="button" class="hg-pc-nav hg-pc-next" aria-label="Next photo"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg></button>' : '';
    var html = '<div class="hg-pc' + (compact ? ' hg-pc-compact' : '') + '" tabindex="-1">';
    if (compact) html += '<div class="hg-pc-temps" aria-live="polite"></div>';
    else html += '<div class="hg-pc-head"><div><div class="hg-pc-kicker">Your PC</div><h2 class="hg-pc-model">' + esc(MODEL) + '</h2></div>' +
      '<div class="hg-pc-temps" aria-live="polite"></div></div>';
    if (imgs.length) {
      html += '<div class="hg-pc-stage" role="region" aria-roledescription="carousel" aria-label="Photos of your ' + esc(MODEL) + '" tabindex="0">' +
        '<div class="hg-pc-track">';
      imgs.forEach(function (im, i) {
        html += '<figure class="hg-pc-slide" role="group" aria-roledescription="slide" aria-label="' + (i + 1) + ' of ' + imgs.length + '">' +
          '<img src="' + im.src + '" alt="' + esc(MODEL + ': ' + (im.caption || 'photo')) + '" draggable="false" decoding="async"></figure>';
      });
      html += '</div>';
      if (!compact) html += prevHtml + nextHtml;
      html += '</div><div class="hg-pc-under"><span class="hg-pc-cap"></span><div class="hg-pc-dots">';
      if (compact) html += prevHtml;

      if (imgs.length > 1) imgs.forEach(function (_, i) { html += '<button type="button" class="hg-pc-dot" data-i="' + i + '" aria-label="Show photo ' + (i + 1) + '"></button>'; });
      if (compact) html += nextHtml;

      html += '</div></div>';
    } else {
      html += '<div class="hg-pc-empty">Photos are not loaded yet.</div>';
    }
    if (!compact) {
      html += '<div class="hg-pc-chips">';
      SPECS.forEach(function (s) { html += '<span class="hg-pc-chip"><i>' + esc(s[0]) + '</i>' + esc(s[1]) + '</span>'; });
      html += '</div>';
    }
    html += '<div class="hg-pc-credit">' + (compact ? esc(MODEL) + '. ' : '') + 'Photos: product listing</div>';
    if (!compact) html += '<div class="hg-pc-extra"></div>'; // warranty + exact specs (mypc-specs.js)
    html += '</div>';
    container.innerHTML = html;

    var root = container.querySelector('.hg-pc');
    var st = { container: container, ctx: ctx, root: root, imgs: imgs, n: imgs.length, i: 0, track: root.querySelector('.hg-pc-track'), timer: null, dead: false };
    if (st.n) {
      var stage = root.querySelector('.hg-pc-stage');
      var prev = root.querySelector('.hg-pc-prev'), next = root.querySelector('.hg-pc-next');
      if (prev) prev.addEventListener('click', function () { go(st, st.i - 1); });
      if (next) next.addEventListener('click', function () { go(st, st.i + 1); });
      var dw = root.querySelector('.hg-pc-dots');
      dw.addEventListener('click', function (e) { var b = e.target.closest('.hg-pc-dot'); if (b) go(st, +b.getAttribute('data-i')); });
      if (compact) dw.setAttribute('aria-label', 'Photos');
      stage.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowLeft') { go(st, st.i - 1); e.preventDefault(); }
        else if (e.key === 'ArrowRight') { go(st, st.i + 1); e.preventDefault(); }
        else if (e.key === 'Home') { go(st, 0); e.preventDefault(); }
        else if (e.key === 'End') { go(st, st.n - 1); e.preventDefault(); }
      });
      // Swipe (pointer events cover touch, pen and mouse drag)
      var sx = null, sy = 0, dx = 0, pid = null;
      stage.addEventListener('pointerdown', function (e) {
        if (e.target.closest('button')) return;
        sx = e.clientX; sy = e.clientY; dx = 0; pid = e.pointerId;
        st.track.classList.add('hg-pc-drag');
      });
      stage.addEventListener('pointermove', function (e) {
        if (sx == null || e.pointerId !== pid) return;
        dx = e.clientX - sx;
        if (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(e.clientY - sy)) {
          try { stage.setPointerCapture(pid); } catch (er) {}
          st.track.style.transform = 'translateX(calc(' + (-100 * st.i) + '% + ' + dx + 'px))';
        }
      });
      function end() {
        if (sx == null) return;
        st.track.classList.remove('hg-pc-drag');
        var w = stage.clientWidth || 1;
        if (dx < -w * 0.15) go(st, st.i + 1); else if (dx > w * 0.15) go(st, st.i - 1); else go(st, st.i);
        sx = null; pid = null;
      }
      stage.addEventListener('pointerup', end);
      stage.addEventListener('pointercancel', end);
      stage.addEventListener('lostpointercapture', end);
      go(st, 0);
    }
    var extra = root.querySelector('.hg-pc-extra');
    if (extra && window.HGPCSpecs && typeof window.HGPCSpecs.mount === 'function') {
      try { st.specs = window.HGPCSpecs.mount(extra, ctx); } catch (e) { extra.remove(); if (window.console) console.error('[mypc specs]', e); }
    } else if (extra) extra.remove();
    renderTemps(st);
    st.timer = setInterval(function () { renderTemps(st); }, 5000);
    if (ctx && typeof ctx.enhance === 'function') { try { ctx.enhance(root); } catch (e) {} }
    return st;
  }

  function kill(st) {
    st.dead = true;
    if (st.timer) clearInterval(st.timer);
    st.timer = null;
    if (st.specs && st.specs.destroy) { try { st.specs.destroy(); } catch (e) {} st.specs = null; }
    // Listeners live on nodes inside the container; clearing it releases them.
    if (st.container && st.root && st.root.parentNode === st.container) st.container.innerHTML = '';
  }

  window.HGViews.mypc = {
    title: 'Your PC',
    widget: true,
    icon: ICON,
    // Returns the instance; each container gets its own state, timer and listeners.
    render: function (container, ctx) {
      if (!container) return null;
      window.HGViews.mypc.destroy(container);
      var st = build(container, ctx || {});
      instances.push(st);
      return st;
    },
    // destroy(container) cleans up that instance only; destroy() cleans up all.
    destroy: function (container) {
      var keep = [];
      instances.forEach(function (st) {
        if (!container || st.container === container) kill(st); else keep.push(st);
      });
      instances = keep;
    },
    instances: function () { return instances.slice(); }
  };
})();
