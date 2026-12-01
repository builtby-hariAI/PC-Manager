// Built by Hari - MIT License
'use strict';
// Loads the existing dashboard page and applies the few serve-time changes the Electron shell needs.
// installer/payload/StartHere/index.html stays untouched; the same transforms the old PowerShell server and installer did
// (token, placeholders) happen here, plus: live mode over the pcm: scheme, and the Built by Hari footer/About/setting.
const fs = require('fs');
const path = require('path');

const CSP = "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; manifest-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

// generic values for the installer's @@KEY@@ placeholders (no per-PC or personal data)
const PLACEHOLDERS = {
  APP_NAME: 'PC Manager', AI_NAME: 'HariAI', OWNER_NAME: 'you', OWNER_POSS: 'your', THEME: 'dark', NOTE: '', PROFILE: '',
  GAMES_DRIVE: 'D:', GAMES_L: 'D', FAST_DRIVE: 'C:', FAST_L: 'C',
};
const jsEsc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/</g, '\\x3c');
const htmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Hari Signature theme: one override stylesheet (electron/theme/pcm-theme.css) plus a tiny script that follows the system
// light/dark setting until the user picks one with the page's theme button (which stores hg-theme-v2).
const THEME_HEAD = '<link rel="stylesheet" href="/theme/pcm-theme.css"><script>(function(){try{var r=document.documentElement,s=null;try{s=localStorage.getItem("hg-theme-v2")}catch(e){}'
  + 'var m=window.matchMedia("(prefers-color-scheme: dark)");function f(){var t=null;try{t=localStorage.getItem("hg-theme-v2")}catch(e){}if(t!=="light"&&t!=="dark")r.setAttribute("data-theme",m.matches?"dark":"light")}'
  + 'f();if(m.addEventListener)m.addEventListener("change",f)}catch(e){}})();</script>';

const FOOTER = '<footer id="pcm-footer">PC Manager v__VERSION__ &middot; <span data-pcm-bbh>Built by Hari &middot; </span><a href="#" id="pcm-about">About</a></footer>';

// Runs in the page (main world). Footer visibility + splash follow ui["ui.showBuiltByHari"]; About is always available.
const INJECT = `<script>(function(){
  var KEY="ui.showBuiltByHari", on=true, tray=false, share=false, shareApps=true;
  function apply(){ var s=document.querySelectorAll("[data-pcm-bbh]"); for(var i=0;i<s.length;i++) s[i].style.display=on?"":"none"; }
  function load(){ var t=document.querySelector('meta[name="hg-token"]'); if(!t) return;
    fetch("/api/settings",{headers:{"X-HG-Token":t.content},cache:"no-store"}).then(function(r){return r.json();}).then(function(j){ var u=(j.settings||j).ui||{}; on=u[KEY]!==false; tray=u["ui.trayMode"]===true; share=u["ui.shareStats"]===true; shareApps=u["ui.shareStatsApps"]!==false; apply(); }).catch(function(){}); }
  function save(v){ on=v; apply(); var t=document.querySelector('meta[name="hg-token"]'); var b={ui:{}}; b.ui[KEY]=v;
    fetch("/api/settings",{method:"POST",headers:{"X-HG-Token":t.content,"Content-Type":"application/json"},body:JSON.stringify(b)}).catch(function(){}); }
  document.addEventListener("click",function(e){ var a=e.target.closest&&e.target.closest("#pcm-about"); if(a){ e.preventDefault(); if(window.pcm) window.pcm.about(); } });
  function card(){ var s=document.getElementById("settings"); if(!s||document.getElementById("pcm-bbh-card")) return;
    var d=document.createElement("div"); d.id="pcm-bbh-card"; d.className="card"; d.style.margin="12px 0";
    d.innerHTML='<h3>Appearance</h3><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="pcm-bbh-toggle"> Show Built by Hari (footer and start-up splash)</label><label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" id="pcm-tray-toggle"> Keep PC Manager in the tray when I close the window (otherwise closing quits; nothing ever starts at sign-in)</label><label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" id="pcm-share-toggle"> Share live stats with my devices (Tailscale only; off by default; only while PC Manager is open). What is shared: CPU, GPU, memory, disk, fan, network and power numbers, the names of the 3 busiest programs, and the name of the game you are playing.</label><label style="display:flex;gap:8px;align-items:center;margin:6px 0 0 26px"><input type="checkbox" id="pcm-share-apps"> Include program names and the game name (turn this off to leave them out)</label><button type="button" id="pcm-tour-btn" style="margin-top:10px">Show the tour again</button>';
    s.appendChild(d); var c=d.querySelector("#pcm-bbh-toggle"); c.checked=on; c.addEventListener("change",function(){ save(c.checked); });
    d.querySelector("#pcm-tour-btn").addEventListener("click",function(){ if(window.pcm&&window.pcm.showTour) window.pcm.showTour(); });
    var sh=d.querySelector("#pcm-share-toggle"); sh.checked=share; sh.addEventListener("change",function(){ share=sh.checked; var b={ui:{}}; b.ui["ui.shareStats"]=share; var m=document.querySelector('meta[name="hg-token"]');
      fetch("/api/settings",{method:"POST",headers:{"X-HG-Token":m.content,"Content-Type":"application/json"},body:JSON.stringify(b)}).catch(function(){}); });
    var sa=d.querySelector("#pcm-share-apps"); function syncApps(){ sa.checked=shareApps; sa.disabled=!share; } syncApps(); sh.addEventListener("change",syncApps); sa.addEventListener("change",function(){ shareApps=sa.checked; var b={ui:{}}; b.ui["ui.shareStatsApps"]=shareApps; var m=document.querySelector('meta[name="hg-token"]'); fetch("/api/settings",{method:"POST",headers:{"X-HG-Token":m.content,"Content-Type":"application/json"},body:JSON.stringify(b)}).catch(function(){}); });
    var tt=d.querySelector("#pcm-tray-toggle"); tt.checked=tray; tt.addEventListener("change",function(){ tray=tt.checked; var b={ui:{}}; b.ui["ui.trayMode"]=tray; var m=document.querySelector('meta[name="hg-token"]');
      fetch("/api/settings",{method:"POST",headers:{"X-HG-Token":m.content,"Content-Type":"application/json"},body:JSON.stringify(b)}).catch(function(){}); }); }
  window.addEventListener("hashchange",function(){ if(location.hash==="#settings"){ setTimeout(card,300); setTimeout(card,1200); } });
  if(location.hash==="#settings") setTimeout(card,800);
  (function(){ if(!window.pcm||!window.pcm.openCompact) return; var b=document.createElement("button"); b.type="button"; b.id="pcm-compact-btn"; b.textContent="Compact view";
    b.style.cssText="position:fixed;right:14px;bottom:14px;z-index:9000;padding:7px 12px;border-radius:8px;border:1px solid var(--bd,#363d70);background:var(--sf,#20254b);color:var(--tx,#eceefb);font:600 12px system-ui,sans-serif;cursor:pointer;opacity:.9";
    b.addEventListener("click",function(){ window.pcm.openCompact(); }); document.body.appendChild(b); })();
  load();
  if(window.pcm&&window.pcm.splash){ var sp=document.createElement("div"); sp.id="pcm-splash";
    sp.style.cssText="position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:#0b0f14;color:#e8eef5;font:600 20px system-ui,sans-serif;transition:opacity .5s";
    sp.textContent="PC Manager \\u00b7 Built by Hari"; document.body.appendChild(sp);
    setTimeout(function(){ sp.style.opacity="0"; setTimeout(function(){ sp.remove(); },600); },900); }
})();</script>`;

function build({ file, token, version, showSplash }) {
  let html = fs.readFileSync(file, 'utf8');
  html = html.replace(/@@([A-Z_]+?)(_JS)?@@/g, (m, k, js) => (k in PLACEHOLDERS ? (js ? jsEsc(PLACEHOLDERS[k]) : htmlEsc(PLACEHOLDERS[k])) : m));
  html = html.replace('__HG_TOKEN__', token).replace(/__HG_DEVURL__|__HG_DEVDIR__/g, '');
  // the page treats http(s) as "live"; ours is the pcm: scheme
  html = html.replace('/^https?:$/.test(location.protocol)', '/^(https?|pcm):$/.test(location.protocol)');
  html = html.replace(/<footer>[\s\S]*?<\/footer>/, FOOTER.replace('__VERSION__', htmlEsc(version)));
  const inj = showSplash ? INJECT : INJECT.replace('if(window.pcm&&window.pcm.splash)', 'if(false)');
  html = html.replace('</head>', THEME_HEAD + '</head>');
  return html.replace('</body>', inj + '</body>');
}

module.exports = { build, CSP, THEME_HEAD };
