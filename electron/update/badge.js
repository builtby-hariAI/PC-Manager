// Built by Hari - MIT License
'use strict';
// Renderer side of the updater: a small "Update ready" badge and, on the Settings page, an Updates card (status + Beta opt-in).
// Injected into the page by main.js after load (the page file itself is not edited). Uses the Hari Signature tokens (--sf, --tx, --a).
const { ipcMain } = require('electron');

const SCRIPT = `(function(){
  if(window.__pcmUpd||!window.pcm||!window.pcm.updates) return; window.__pcmUpd=1;
  var st={}, U=window.pcm.updates;
  var b=document.createElement("div"); b.id="pcm-update-badge"; b.hidden=true; b.setAttribute("role","status");
  b.style.cssText="position:fixed;left:14px;bottom:14px;z-index:9000;padding:8px 12px;border-radius:999px;background:var(--sf,#20254b);color:var(--tx,#eceefb);border:1px solid var(--a,#86b4e8);font:500 12px var(--font,system-ui);box-shadow:0 0 var(--glow,10px) color-mix(in srgb,var(--a,#86b4e8) 40%,transparent)";
  document.body.appendChild(b);
  function paint(){
    b.hidden=!st.ready; if(st.ready){ b.textContent="Update ready \u00b7 v"+st.ready+" \u00b7 "; var ib=document.createElement("button"); ib.textContent=st.paused?"Install after Game Mode":"Install now"; ib.disabled=!!st.paused; ib.style.cssText="margin-left:4px;min-height:32px;padding:4px 12px;border-radius:999px;border:0;background:var(--a,#86b4e8);color:var(--on,#06182a);font:600 12px var(--font,system-ui);cursor:pointer"; ib.onclick=function(){ U.installNow(); }; b.appendChild(ib); }
    var c=document.getElementById("pcm-upd-card"); if(!c) return;
    c.querySelector("[data-s]").textContent=st.ready?("Update "+st.ready+" is ready. Use Install now when you are ready."):st.paused?"Paused while Game Mode is on.":st.checking?"Checking...":st.error?"Could not check just now. It will try again later.":"You are up to date. PC Manager checks daily.";
    c.querySelector("input").checked=!!st.beta;
  }
  function card(){ var s=document.getElementById("settings"); if(!s||document.getElementById("pcm-upd-card")) return;
    var d=document.createElement("div"); d.id="pcm-upd-card"; d.className="card"; d.style.margin="12px 0";
    d.innerHTML='<h3>Updates</h3><p data-s style="margin:4px 0"></p><label style="display:flex;gap:8px;align-items:center"><input type="checkbox"> Get Beta versions early (may have rough edges)</label>';
    s.appendChild(d); d.querySelector("input").addEventListener("change",function(e){ U.setBeta(e.target.checked); }); paint(); }
  U.onState(function(s){ st=s; paint(); }); U.get().then(function(s){ st=s; paint(); });
  window.addEventListener("hashchange",function(){ if(location.hash==="#settings"){ setTimeout(card,300); setTimeout(card,1200); } });
  if(location.hash==="#settings") setTimeout(card,800);
})();`;

/** Main-process side. api = controller from start(); settings = electron/settings.js; getWin = () => BrowserWindow|null. */
function register({ api, settings, getWin, origin, betaKey }) {
  const ok = (e) => e && e.senderFrame && String(e.senderFrame.url || '').startsWith(origin + '/');
  ipcMain.handle('pcm:update-get', (e) => (ok(e) ? api.state() : null));
  ipcMain.handle('pcm:update-beta', (e, v) => { if (ok(e)) settings.patch({ ui: { [betaKey]: v === true } }); return api.state(); });
  ipcMain.handle('pcm:update-install', (e) => (ok(e) ? api.installNow() : false));
  return {
    push: (state) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send('pcm:update-state', state); },
    inject: (win) => { win.webContents.executeJavaScript(SCRIPT).catch(() => {}); },
  };
}

module.exports = { register, SCRIPT };
