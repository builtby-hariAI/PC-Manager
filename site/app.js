/* Built by Hari - MIT License */
(function () {
  'use strict';
  var API = 'https://api.github.com/repos/builtby-hariAI/PC-Manager/releases?per_page=30';
  var RELEASES = 'https://github.com/builtby-hariAI/PC-Manager/releases';
  var $ = function (id) { return document.getElementById(id); };

  // OS detection. The Mac build is universal; arch only changes wording.
  function detect() {
    var ua = navigator.userAgent || '';
    var plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    var mobile = /iPhone|iPad|iPod|Android/i.test(ua) || (/Mac/.test(plat) && navigator.maxTouchPoints > 1);
    var os = 'other';
    if (!mobile) { if (/Win/i.test(plat + ua)) os = 'win'; else if (/Mac/i.test(plat + ua)) os = 'mac'; }
    return { os: os, mobile: mobile, arm: false };
  }
  var env = detect();
  function label() {
    if (env.os === 'win') return 'Windows';
    if (env.os === 'mac') return env.arm ? 'Mac (Apple Silicon)' : 'Mac';
    return null;
  }
  function refine() {
    if (env.os !== 'mac' || !navigator.userAgentData || !navigator.userAgentData.getHighEntropyValues) return Promise.resolve();
    return navigator.userAgentData.getHighEntropyValues(['architecture']).then(function (v) {
      env.arm = v.architecture === 'arm';
    }).catch(function () {});
  }

  var state = { releases: null, failed: false, beta: false };
  try { state.beta = localStorage.getItem('pcm-beta') === '1'; } catch (e) {}
  $('beta').checked = state.beta;

  function pick(list, beta) {
    var rel = list.filter(function (r) { return !r.draft; });
    if (!beta) return rel.filter(function (r) { return !r.prerelease; })[0] || null;
    return rel[0] || null; // newest overall (API lists newest first)
  }
  function find(assets, k) {
    var f = function (fn) { return assets.filter(function (a) { return fn(a.name.toLowerCase()); })[0]; };
    if (k === 'win-setup') return f(function (s) { return /\.exe$/.test(s) && /setup|install/.test(s); }) || f(function (s) { return /\.exe$/.test(s) && !/portable/.test(s); });
    if (k === 'win-zip') return f(function (s) { return /\.zip$/.test(s) && !/mac|darwin|universal/.test(s); });
    if (k === 'mac-dmg') return f(function (s) { return /\.dmg$/.test(s); });
    if (k === 'mac-zip') return f(function (s) { return /\.zip$/.test(s) && /mac|darwin|universal/.test(s); });
    return null;
  }
  function mb(a) { return a && a.size ? ' (' + (a.size / 1048576).toFixed(0) + ' MB)' : ''; }

  function render() {
    var btn = $('main-btn'), meta = $('meta'), note = $('note'), name = label();
    var rel = state.releases ? pick(state.releases, state.beta) : null;
    $('detected').textContent = name ? 'Looks like you are on ' + name + '.' :
      (env.mobile ? 'PC Manager is for Windows and Mac computers.' : 'Pick your download below.');
    $('rel-link').href = (rel && rel.html_url) || RELEASES;
    $('help-win').classList.toggle('hl', env.os === 'win');
    $('help-mac').classList.toggle('hl', env.os === 'mac');
    note.hidden = true;
    btn.removeAttribute('aria-disabled');

    var found = {};
    var items = document.querySelectorAll('#files li');
    for (var i = 0; i < items.length; i++) {
      var li = items[i], k = li.getAttribute('data-k'), a = li.querySelector('a');
      var asset = rel ? find(rel.assets || [], k) : null;
      found[k] = asset;
      if (asset) { a.className = ''; a.href = asset.browser_download_url; a.textContent = 'Download' + mb(asset); }
      else { a.className = 'off'; a.removeAttribute('href'); a.textContent = 'Not available'; }
    }

    if (!state.releases && !state.failed) {
      btn.textContent = 'Download'; btn.href = RELEASES; meta.textContent = 'Checking the latest version…'; return;
    }
    if (state.failed) {
      btn.textContent = 'See all downloads'; btn.href = RELEASES;
      meta.textContent = 'Could not check the latest version right now.';
      note.hidden = false; note.textContent = 'Open the Releases page on GitHub to pick a file.'; return;
    }
    if (!rel) {
      btn.textContent = 'Coming soon'; btn.href = RELEASES; btn.setAttribute('aria-disabled', 'true');
      meta.textContent = state.beta ? 'No releases yet.' : 'No stable release yet.';
      note.hidden = false;
      note.textContent = state.beta ? 'The first version is on its way. Check back soon, or watch the project on GitHub.'
        : 'The first version is on its way. Switch on Beta below to see test builds once they exist.';
      return;
    }
    var v = (rel.tag_name || '').replace(/^v/, '') + (rel.prerelease ? ' (beta)' : '');
    var key = env.os === 'win' ? 'win-setup' : env.os === 'mac' ? 'mac-dmg' : null;
    if (key && found[key]) {
      btn.href = found[key].browser_download_url;
      btn.textContent = 'Download for ' + (env.os === 'win' ? 'Windows' : 'Mac');
      meta.textContent = 'Version ' + v + (env.os === 'mac' ? ' · universal build, runs on Apple Silicon and Intel' : ' · Windows 10 or 11, 64-bit');
    } else {
      btn.href = rel.html_url || RELEASES; btn.textContent = 'Get PC Manager';
      meta.textContent = 'Version ' + v + (key ? ' · the ' + label() + ' file is not uploaded yet' : '');
      if (!key) { note.hidden = false; note.textContent = 'Choose Windows or Mac from Other downloads.'; $('others').open = true; }
    }
  }

  $('beta').addEventListener('change', function () {
    state.beta = this.checked;
    try { localStorage.setItem('pcm-beta', state.beta ? '1' : '0'); } catch (e) {}
    render();
  });

  render();
  refine().then(render);

  var ctl = window.AbortController ? new AbortController() : null;
  var t = setTimeout(function () { if (ctl) ctl.abort(); }, 8000);
  fetch(API, { headers: { Accept: 'application/vnd.github+json' }, signal: ctl ? ctl.signal : undefined })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (j) { state.releases = Array.isArray(j) ? j : []; })
    .catch(function () { state.failed = true; })
    .then(function () { clearTimeout(t); render(); });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }
})();
