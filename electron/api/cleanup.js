// Built by Hari - MIT License
'use strict';
// GET /api/cleanup: sizes only, nothing is deleted. The one action, POST /api/cleanup/empty-recycle, empties the
// Recycle Bin (recoverable by nothing afterwards) and therefore ALWAYS asks first: the shell registers a native
// confirmation dialog (setConfirm) that page code cannot click. Without one registered the call is refused.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const platform = require('../platform');
const { cached, isoLocal, psJson } = require('./common');

async function dirSize(root, deadline) {
  let bytes = 0, files = 0;
  if (!fs.existsSync(root)) return { bytes: -1, files: 0 };
  const stack = [root];
  while (stack.length && Date.now() < deadline) {
    const d = stack.pop();
    let ents; try { ents = await fs.promises.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { try { bytes += (await fs.promises.lstat(p)).size; files++; } catch { /* gone */ } }
    }
  }
  return { bytes, files };
}

const recycleInfo = () => psJson('$n=0;$b=0.0;try{$s=New-Object -ComObject Shell.Application;foreach($i in @($s.NameSpace(10).Items())){$n++;try{$b+=[double]$i.ExtendedProperty("Size")}catch{}}}catch{};ConvertTo-Json -Compress @{n=$n;b=$b}', 30000);

function defs(dev = platform.devDir()) {
  const la = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const act = (id) => ({ type: 'action', id });
  return [
    ['temp', 'Temporary files', os.tmpdir(), 'Safe to clear with Disk Cleanup / Storage Sense.', act('open-storage')],
    ['downloads', 'Downloads', path.join(os.homedir(), 'Downloads'), 'Old installers and files you downloaded. Check before deleting.', { type: 'launch', id: 'folder-downloads' }],
    ['nv-dxcache', 'NVIDIA shader cache (DirectX)', path.join(la, 'NVIDIA', 'DXCache'), 'Rebuilt automatically by games. Clearing it can fix stutter after driver updates but the first launch is slower.', act('open-diskcleanup')],
    ['nv-glcache', 'NVIDIA shader cache (OpenGL)', path.join(la, 'NVIDIA', 'GLCache'), 'Rebuilt automatically.', act('open-diskcleanup')],
    ['ai-comfy', 'AI Studio outputs', path.join(dev, 'AI', 'ComfyUI', 'ComfyUI', 'output'), 'Images and videos you made with AI Studio.', null],
    ['ai-outputs', 'AI outputs (voice/music)', path.join(dev, 'AI', 'Outputs'), 'Songs and voice clips you made.', null],
  ];
}

async function build(opts = {}) {
  const deadline = Date.now() + 20000, items = []; let total = 0;
  for (const [id, name, dir, meaning, fixAction] of opts.defs || defs()) {
    const r = await dirSize(dir, deadline), ok = r.bytes >= 0;
    if (ok) total += r.bytes;
    items.push({ id, name, exists: ok, sizeMB: ok ? Math.round(r.bytes / 1048576 * 10) / 10 : 0, files: r.files, meaning, fixAction });
  }
  const rb = opts.recycle !== undefined ? opts.recycle : await recycleInfo();
  const rbMB = rb ? Math.round(rb.b / 1048576 * 10) / 10 : 0;
  items.push({ id: 'recycle', name: 'Recycle Bin', exists: true, sizeMB: rbMB, files: rb ? rb.n : 0, meaning: 'Files you deleted. PC Manager can empty it for you, but only after you confirm.', fixAction: { type: 'action', id: 'empty-recycle' } });
  total += rb ? rb.b : 0;
  return { ok: true, generated: isoLocal(new Date()), note: 'Sizes only. Nothing is deleted unless you confirm it.', totalMB: Math.round(total / 1048576 * 10) / 10, items };
}
const cleanup = () => cached('cleanup', 300000, () => build());

let confirmFn = null;
const setConfirm = (fn) => { confirmFn = fn; };
function clearRecycle() {
  return new Promise((resolve) => execFile(platform.ps5 || path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', 'Clear-RecycleBin -Force -ErrorAction Stop'], { timeout: 120000, windowsHide: true }, (err) => resolve(!err)));
}
async function emptyRecycle(run = clearRecycle) {
  if (typeof confirmFn !== 'function') return { ok: false, needsConfirm: true, message: 'Emptying the Recycle Bin needs your confirmation in the app window.' };
  const info = await recycleInfo();
  const what = info && info.n ? `${info.n} item(s), about ${Math.round(info.b / 1048576)} MB` : 'everything in it';
  const yes = await confirmFn({ title: 'Empty the Recycle Bin?', detail: `This permanently deletes ${what}. It cannot be undone.`, ok: 'Empty Recycle Bin' });
  if (yes !== true) return { ok: false, cancelled: true, message: 'Cancelled. Nothing was deleted.' };
  const done = await run();
  return done ? { ok: true, message: 'Recycle Bin emptied.' } : { ok: false, message: 'Windows could not empty the Recycle Bin.' };
}

module.exports = { cleanup, build, emptyRecycle, setConfirm, dirSize, defs };
