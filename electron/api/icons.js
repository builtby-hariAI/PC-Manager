// Built by Hari - MIT License
'use strict';
// GET /api/icons: the app-icon choices for Settings. Shape the page reads: [{ id, label, current, png: 'data:image/png;base64,...' | null }].
// Only the bundled icon files are listed (installer/payload/StartHere/app/icons); the current one is settings.iconId.
const fs = require('fs');
const path = require('path');
const platform = require('../platform');
const settings = require('../settings');

const CHOICES = [
  { id: 'gift', label: 'Gift', png: 'PCManager-gift-256.png', ico: 'PCManager-gift.ico' },
  { id: 'gift-ai', label: 'Gift with AI spark', png: 'PCManager-gift-ai-256.png', ico: 'PCManager-gift-ai.ico' },
  { id: 'taskmgr', label: 'Gauge', png: 'PCManager-taskmgr-256.png', ico: 'PCManager-taskmgr.ico' },
  { id: 'gear', label: 'Gear', png: null, ico: 'PCManager-gear.ico' },
  { id: 'home', label: 'Home', png: null, ico: 'PCManager-home.ico' },
  { id: 'star', label: 'Star', png: null, ico: 'PCManager-star.ico' },
];
const memo = new Map();
function dataUrl(file) {
  if (memo.has(file)) return memo.get(file);
  let v = null;
  try { const b = fs.readFileSync(file); if (b.length < 400000) v = 'data:image/png;base64,' + b.toString('base64'); } catch { /* missing */ }
  memo.set(file, v);
  return v;
}

function icons(dir = path.join(platform.appDir(), 'icons'), current = settings.load().iconId) {
  return CHOICES.filter((c) => fs.existsSync(path.join(dir, c.ico)) || (c.png && fs.existsSync(path.join(dir, c.png))))
    .map((c) => ({ id: c.id, label: c.label, current: c.id === current, png: c.png ? dataUrl(path.join(dir, c.png)) : null }));
}

module.exports = { icons, CHOICES };
