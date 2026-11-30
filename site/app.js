/* Built by Hari - MIT License */
(function () {
  'use strict';
  var root = document.documentElement;
  var $ = function (id) { return document.getElementById(id); };

  // Theme: follows the system; the toggle overrides and is remembered if storage works.
  try { var t = localStorage.getItem('bbh-theme'); if (t) root.dataset.theme = t; } catch (e) {}
  var tb = $('theme');
  if (tb) tb.addEventListener('click', function () {
    var dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme:dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem('bbh-theme', root.dataset.theme); } catch (e) {}
  });

  var repo = root.getAttribute('data-repo');
  if (!repo || !$('main-btn')) return; // home page: nothing more to do
  var isAI = repo === 'HariAI', appName = isAI ? 'HariAI' : 'PC Manager';
  var API = 'https://api.github.com/repos/builtby-hariAI/' + repo + '/releases?per_page=30';
  var RELEASES = 'https://github.com/builtby-hariAI/' + repo + '/releases';

  function detect() {
    var ua = navigator.userAgent || '';
    var plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    var ios = /iPhone|iPad|iPod/i.test(ua) || (/Mac/.test(plat) && navigator.maxTouchPoints > 1);
    var os = 'other';
    if (ios) os = 'ios'; else if (/Android/i.test(ua)) os = 'android';
    else if (/Win/i.test(plat + ua)) os = 'win'; else if (/Mac/i.test(plat + ua)) os = 'mac';
    return { os: os };
  }
  var env = detect();
  var NAMES = { win: 'Windows', mac: 'Mac', ios: 'iPhone or iPad' };

  var state = { releases: null, failed: false, beta: false };
  try { state.beta = localStorage.getItem('bbh-beta') === '1'; } catch (e) {}
  function setChips() {
    $('ch-stable').setAttribute('aria-pressed', String(!state.beta));
    $('ch-beta').setAttribute('aria-pressed', String(state.beta));
  }

  function pick(list, beta) {
    var rel = list.filter(function (r) { return !r.draft; });
    if (!beta) return rel.filter(function (r) { return !r.prerelease; })[0] || null;
    return rel[0] || null;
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
    setChips();
    var btn = $('main-btn'), meta = $('meta'), note = $('note');
    var rel = state.releases ? pick(state.releases, state.beta) : null;
    $('detected').textContent = NAMES[env.os] ? 'Looks like you are on ' + NAMES[env.os] + '.' : 'Pick your download below.';
    $('rel-link').href = (rel && rel.html_url) || RELEASES;
    if ($('help-win')) { $('help-win').classList.toggle('hl', env.os === 'win'); $('help-mac').classList.toggle('hl', env.os === 'mac'); }
    if ($('phone')) $('phone').classList.toggle('hl', env.os === 'ios');
    note.hidden = true;
    btn.removeAttribute('aria-disabled');

    var found = {}, items = document.querySelectorAll('#files li');
    for (var i = 0; i < items.length; i++) {
      var li = items[i], k = li.getAttribute('data-k'), a = li.querySelector('a');
      var asset = rel ? find(rel.assets || [], k) : null;
      found[k] = asset;
      if (asset) { a.className = ''; a.href = asset.browser_download_url; a.textContent = 'Download' + mb(asset); }
      else { a.className = 'off'; a.removeAttribute('href'); a.textContent = 'Not available'; }
    }

    if (env.os === 'ios' || env.os === 'android') {
      var phoneAI = isAI && env.os === 'ios';
      btn.textContent = phoneAI ? 'How to get it on your phone' : 'See all downloads';
      btn.href = phoneAI ? '#phone' : RELEASES;
      meta.textContent = phoneAI ? 'HariAI runs on your own computer and shows up on your phone as a web page.'
        : appName + ' is for Windows and Mac computers.';
      return;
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
        : 'The first version is on its way. Choose Beta to see test builds once they exist.';
      return;
    }
    var v = (rel.tag_name || '').replace(/^v/, '') + (rel.prerelease ? ' (beta)' : '');
    var key = env.os === 'win' ? 'win-setup' : env.os === 'mac' ? 'mac-dmg' : null;
    if (key && found[key]) {
      btn.href = found[key].browser_download_url;
      btn.textContent = 'Download for ' + NAMES[env.os];
      meta.textContent = 'Version ' + v + (env.os === 'win' ? ' · Windows 10 or 11, 64-bit' : '');
    } else {
      btn.href = rel.html_url || RELEASES; btn.textContent = 'Get ' + appName;
      meta.textContent = 'Version ' + v + (key ? ' · the ' + NAMES[env.os] + ' file is not uploaded yet' : '');
      if (!key) { note.hidden = false; note.textContent = 'Choose Windows or Mac from Other downloads.'; $('others').open = true; }
    }
  }

  function choose(beta) { state.beta = beta; try { localStorage.setItem('bbh-beta', beta ? '1' : '0'); } catch (e) {} render(); }
  $('ch-stable').addEventListener('click', function () { choose(false); });
  $('ch-beta').addEventListener('click', function () { choose(true); });

  render();

  var ctl = window.AbortController ? new AbortController() : null;
  var to = setTimeout(function () { if (ctl) ctl.abort(); }, 8000);
  fetch(API, { headers: { Accept: 'application/vnd.github+json' }, signal: ctl ? ctl.signal : undefined })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (j) { state.releases = Array.isArray(j) ? j : []; })
    .catch(function () { state.failed = true; })
    .then(function () { clearTimeout(to); render(); });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }
})();
