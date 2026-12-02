// Built by Hari - MIT License
'use strict';
// One clean transition between the window's views (full dashboard <-> compact view, welcome/tour <-> dashboard). Before, the window was resized first
// (the OLD page visibly re-laid out at the new size, then the window jumped to the centre) and only then loaded the new page (a blank flash).
// Now, all while the window is invisible:
//   fade out (opacity 1 -> 0, ~120 ms; instant when Windows' "Show animations" is off) -> window colour = the page colour -> load the new view
//   -> wait until it has painted (the preload sends 'pcm:painted' after its first animation frames; 1.5 s safety timeout)
//   -> leave maximised, set the new minimum size + size, centre -> let it lay out -> fade in -> keyboard focus into the page.
// While a switch runs, further requests are ignored (the toggle buttons cannot double-trigger). No Electron import: the window is passed in (tests use a fake).
const FADE_STEPS = [0.75, 0.5, 0.25, 0];

function create(deps) {
  const {
    getWin,                    // () => BrowserWindow | null
    reducedMotion = () => false,
    syncBackground = () => {},  // fill the window with the page colour (theme) before anything shows
    timeoutMs = 1500, stepMs = 30, settleMs = 50,
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  } = deps;
  let busy = false;
  let painted = null;   // resolver of the current wait

  // the preload calls this (through ipcMain 'pcm:painted') after the new page's first frames
  function onPainted(sender) {
    const w = getWin();
    if (painted && w && !w.isDestroyed() && (!sender || sender === w.webContents)) { const r = painted; painted = null; r('painted'); }
  }
  function waitPainted() {
    return new Promise((resolve) => {
      painted = resolve;
      wait(timeoutMs).then(() => { if (painted === resolve) { painted = null; resolve('timeout'); } });
    });
  }
  async function fade(w, to) {
    const steps = reducedMotion() ? [to] : (to === 0 ? FADE_STEPS : FADE_STEPS.slice().reverse().slice(1).concat(1));
    for (const o of steps) { if (w.isDestroyed()) return; w.setOpacity(o); if (o !== to) await wait(stepMs); }
  }

  /** Switch to url at size {width,height,minWidth,minHeight}. Resolves { ok, ignored?, painted? }. */
  async function switchTo(url, size) {
    const w = getWin();
    if (!w || w.isDestroyed()) return { ok: false };
    if (busy) return { ok: true, ignored: true };
    busy = true;
    try {
      await fade(w, 0);
      if (w.isDestroyed()) return { ok: false };
      try { syncBackground(w); } catch { /* keep going */ }
      const p = waitPainted();
      try { await w.loadURL(url); } catch { /* an aborted load still paints what it has; the timeout covers the rest */ }
      const how = await p;
      if (w.isDestroyed()) return { ok: false };
      if (w.isMaximized()) w.unmaximize();
      w.setMinimumSize(size.minWidth, size.minHeight);
      w.setSize(size.width, size.height);
      w.center();
      await wait(settleMs);   // the page re-lays out at its new size while still invisible
      if (w.isDestroyed()) return { ok: false };
      await fade(w, 1);
      try { w.focus(); w.webContents.focus(); } catch { /* focus is a convenience */ }
      return { ok: true, painted: how };
    } finally {
      painted = null;
      busy = false;
      try { const x = getWin(); if (x && !x.isDestroyed()) x.setOpacity(1); } catch { /* never leave the window invisible */ }
    }
  }

  return { switchTo, onPainted, busy: () => busy };
}

module.exports = { create, FADE_STEPS };
