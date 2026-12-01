// Built by Hari - MIT License
'use strict';
// Loads the existing dashboard page and applies the few serve-time changes the Electron shell needs.
// installer/payload/StartHere/index.html stays untouched; the same transforms the old PowerShell server and installer did
// (token, placeholders) happen here, plus: live mode over the pcm: scheme, and the Built by Hari footer/About/setting.
const fs = require('fs');
const path = require('path');
const chrome = require('./chrome');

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
// The window has no Windows title bar (electron/chrome.js): the page gets the shared top bar (/chrome/chrome.css + windowbar.js), and
// only the content area (#main) scrolls, so the page's own "scroll the window" calls are pointed at #main.
const THEME_HEAD = '<link rel="stylesheet" href="/theme/tokens.css"><link rel="stylesheet" href="/theme/components.css"><link rel="stylesheet" href="/chrome/chrome.css"><link rel="stylesheet" href="/theme/pcm-theme.css"><script>(function(){try{var r=document.documentElement,s=null;var P=null;try{if(localStorage.getItem("hg-theme-fix")!=="1"){if(localStorage.getItem("hg-theme-picked")!=="1")localStorage.removeItem("hg-theme-v2");localStorage.setItem("hg-theme-fix","1")}}catch(e){}try{s=localStorage.getItem("hg-theme-v2")}catch(e){}'
  + 'var m=window.matchMedia("(prefers-color-scheme: dark)");function f(){var t=null;try{t=localStorage.getItem("hg-theme-v2")}catch(e){}if(t!=="light"&&t!=="dark")r.setAttribute("data-theme",m.matches?"dark":"light")}'
  + 'f();if(m.addEventListener)m.addEventListener("change",f)}catch(e){}'
  + 'try{r.classList.add("pcm-shell");var M=function(){return document.getElementById("main")};'
  + 'window.scrollTo=function(x,y){var o=M();if(!o)return;if(x&&typeof x==="object"){o.scrollTo(x);return}o.scrollTop=y||0};'
  + 'Object.defineProperty(window,"scrollY",{configurable:true,get:function(){var o=M();return o?o.scrollTop:0}});'
  + 'Object.defineProperty(window,"pageYOffset",{configurable:true,get:function(){var o=M();return o?o.scrollTop:0}})}catch(e){}})();</script>';

const FOOTER = '<footer id="pcm-footer">PC Manager v__VERSION__ &middot; <span data-pcm-bbh>Built by Hari &middot; </span><a href="#" id="pcm-about">About</a></footer>';

// Runs in the page (main world). Footer visibility + splash follow ui["ui.showBuiltByHari"]; About is always available.
const INJECT = `<script>(function(){
  var KEY="ui.showBuiltByHari", on=true, tray=false, share=false, shareApps=true;
  function apply(){ var s=document.querySelectorAll("[data-pcm-bbh]"); for(var i=0;i<s.length;i++) s[i].style.display=on?"":"none"; if(typeof sync==="function") sync(); }
  function load(){ var t=document.querySelector('meta[name="hg-token"]'); if(!t) return;
    fetch("/api/settings",{headers:{"X-HG-Token":t.content},cache:"no-store"}).then(function(r){return r.json();}).then(function(j){ var u=(j.settings||j).ui||{}; on=u[KEY]!==false; tray=u["ui.trayMode"]===true; share=u["ui.shareStats"]===true; shareApps=u["ui.shareStatsApps"]!==false; apply(); }).catch(function(){}); }
  function save(v){ on=v; apply(); var t=document.querySelector('meta[name="hg-token"]'); var b={ui:{}}; b.ui[KEY]=v;
    fetch("/api/settings",{method:"POST",headers:{"X-HG-Token":t.content,"Content-Type":"application/json"},body:JSON.stringify(b)}).catch(function(){}); }
  document.addEventListener("click",function(e){ var a=e.target.closest&&e.target.closest("#pcm-about"); if(a){ e.preventDefault(); if(window.pcmAbout) window.pcmAbout.open(); else if(window.pcm) window.pcm.about(); } });
  function post(k,v){ var m=document.querySelector('meta[name="hg-token"]'); var b={ui:{}}; b.ui[k]=v;
    fetch("/api/settings",{method:"POST",headers:{"X-HG-Token":m.content,"Content-Type":"application/json"},body:JSON.stringify(b)}).catch(function(){}); }
  function row(id,name,desc){ return '<div class="hg-settings-row"><div class="hg-settings-label"><label class="hg-settings-name" for="'+id+'">'+name+'</label>'+(desc?'<div class="hg-settings-desc">'+desc+'</div>':'')+'</div><div class="hg-settings-control"><input type="checkbox" id="'+id+'"></div></div>'; }
  function mk(id,title,html){ var d=document.createElement("section"); d.id=id; d.className="hg-settings-card"; d.innerHTML='<h2 class="hg-settings-h2">'+title+'</h2>'+html; return d; }
  var cards=null;
  function sync(){ if(!cards) return; var q=function(i){ return document.getElementById(i); };
    var c=q("pcm-bbh-toggle"); if(c) c.checked=on; var t=q("pcm-tray-toggle"); if(t) t.checked=tray;
    var sh=q("pcm-share-toggle"); if(sh) sh.checked=share; var sa=q("pcm-share-apps"); if(sa){ sa.checked=shareApps; sa.disabled=!share; } }
  // The two cards are handed to the paged Settings view (topics "App and startup" and "Stats and data"); nothing is appended below it.
  function card(){ var v=window.HGViews&&window.HGViews.settings; if(!v||!v.adoptCard) return;
    if(!cards){
      var d=mk("pcm-bbh-card","Appearance and tray",
        row("pcm-bbh-toggle","Show Built by Hari","Shows it in the footer and on the start-up splash.")
        +row("pcm-tray-toggle","Keep PC Manager in the tray when I close the window","Otherwise closing quits. Nothing ever starts at sign-in.")
        +'<div class="hg-settings-row"><div class="hg-settings-label"><div class="hg-settings-name">Tour</div></div><div class="hg-settings-control"><button type="button" class="hg-settings-btn" id="pcm-tour-btn">Show the tour again</button></div></div>');
      var e=mk("pcm-share-card","Share live stats",
        row("pcm-share-toggle","Share live stats with my devices","Tailscale only; off by default; only while PC Manager is open. What is shared: CPU, GPU, memory, disk, fan, network and power numbers, the names of the 3 busiest programs, and the name of the game you are playing.")
        +row("pcm-share-apps","Include program names and the game name","Turn this off to leave them out."));
      cards=[d,e];
      d.querySelector("#pcm-bbh-toggle").addEventListener("change",function(){ on=this.checked; apply(); post(KEY,on); });
      d.querySelector("#pcm-tray-toggle").addEventListener("change",function(){ tray=this.checked; post("ui.trayMode",tray); });
      d.querySelector("#pcm-tour-btn").addEventListener("click",function(){ if(window.pcm&&window.pcm.showTour) window.pcm.showTour(); });
      var sh=e.querySelector("#pcm-share-toggle"), sa=e.querySelector("#pcm-share-apps");
      sh.addEventListener("change",function(){ share=sh.checked; sa.disabled=!share; post("ui.shareStats",share); });
      sa.addEventListener("change",function(){ shareApps=sa.checked; post("ui.shareStatsApps",shareApps); });
      sh.checked=share; sa.checked=shareApps; sa.disabled=!share; d.querySelector("#pcm-bbh-toggle").checked=on; d.querySelector("#pcm-tray-toggle").checked=tray;
    }
    v.adoptCard(cards[0],"appearance"); v.adoptCard(cards[1],"share"); }
  card();
  // "Compact view" lives in the sidebar footer (next to the theme button), not floating over the page.
  (function(){ if(!window.pcm||!window.pcm.openCompact) return; var f=document.querySelector(".side-foot"); if(!f||document.getElementById("pcm-compact-btn")) return;
    var b=document.createElement("button"); b.type="button"; b.id="pcm-compact-btn"; b.className="pcm-side-btn"; b.innerHTML='<svg class="i" aria-hidden="true"><use href="#i-grid"/></svg>Compact view';
    b.addEventListener("click",function(){ window.pcm.openCompact(); }); var t=f.querySelector(".theme-btn"); if(t&&t.nextSibling) f.insertBefore(b,t.nextSibling); else f.insertBefore(b,f.firstChild); })();
  // Diagnostics: the check-up runs by itself when that page is opened (it only reads). There is no "Run health check" button to press.
  (function(){ var b=document.getElementById("hc-run"), list=document.getElementById("hc-list"); if(!b||!list) return; b.hidden=true; var last=0;
    if(!("IntersectionObserver" in window)) return;
    new IntersectionObserver(function(es){ for(var i=0;i<es.length;i++){ if(es[i].isIntersecting && Date.now()-last>120000){ last=Date.now(); b.click(); } } },{threshold:0.01}).observe(list.parentNode); })();
  load();
  if(window.pcm&&window.pcm.splash){ var sp=document.createElement("div"); sp.id="pcm-splash";
    sp.style.cssText="position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--tx);font:var(--fw-s) var(--fs-xl) var(--font);transition:opacity var(--dur-3)";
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
  // Diagnostics runs its check-up by itself (see INJECT): the page's words follow
  html = html.replace(/Care &gt; Diagnostics &gt; Run health check/g, 'Care &gt; Diagnostics').replace('Run a health check, read what each result means', 'The check-up below runs by itself. Read what each result means');
  const inj = showSplash ? INJECT : INJECT.replace('if(window.pcm&&window.pcm.splash)', 'if(false)');
  html = html.replace('</head>', THEME_HEAD + '</head>');
  html = html.replace('<body>', '<body>' + chrome.BAR_HTML);   // the top bar = title bar (brand; windowbar.js adds the window buttons)
  return html.replace('</body>', inj + '<script src="/chrome/windowbar.js"></script><script src="/chrome/about.js"></script></body>');
}

module.exports = { build, CSP, THEME_HEAD };
