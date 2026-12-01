// Built by Hari - MIT License
'use strict';
// Launch pad on Windows: a FIXED allow-list of apps (ids -> candidates), same ids as the old server.ps1 Resolve-HGApps,
// minus the entries that pointed at personal folders or the AI add-on (those return with HariAI / Settings > Add-ons).
// The page only ever sends an id; nothing from a request is executed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const paths = require('./paths');

const env = (k) => process.env[k] || '';
const PF = env('ProgramFiles') || 'C:\\Program Files';
const PF86 = env('ProgramFiles(x86)') || 'C:\\Program Files (x86)';
const LA = env('LOCALAPPDATA');
const AD = env('APPDATA');
const WIN = env('WINDIR') || 'C:\\Windows';
const HOME = os.homedir();

// [id, name, group, [candidates]] candidate = 'lnk:Name' | 'exe:path' | 'dir:path' | 'uri:scheme' | 'glob:dir|regex'
const DEFS = [
  ['steam', 'Steam', 'games', ['lnk:Steam', `exe:${PF86}\\Steam\\steam.exe`]],
  ['epic', 'Epic Games', 'games', ['lnk:Epic Games Launcher', `exe:${PF}\\Epic Games\\Launcher\\Portal\\Binaries\\Win64\\EpicGamesLauncher.exe`, `exe:${PF86}\\Epic Games\\Launcher\\Portal\\Binaries\\Win64\\EpicGamesLauncher.exe`, `exe:${PF86}\\Epic Games\\Launcher\\Portal\\Binaries\\Win32\\EpicGamesLauncher.exe`]],
  ['battlenet', 'Battle.net', 'games', ['lnk:Battle.net', `exe:${PF86}\\Battle.net\\Battle.net Launcher.exe`]],
  ['riot', 'Riot Client', 'games', ['lnk:Riot Client', 'exe:C:\\Riot Games\\Riot Client\\RiotClientServices.exe']],
  ['rockstar', 'Rockstar', 'games', ['lnk:Rockstar Games Launcher', `exe:${PF}\\Rockstar Games\\Launcher\\LauncherPatcher.exe`]],
  ['ubisoft', 'Ubisoft Connect', 'games', ['lnk:Ubisoft Connect', `exe:${PF86}\\Ubisoft\\Ubisoft Game Launcher\\UbisoftConnect.exe`]],
  ['ea', 'EA app', 'games', ['lnk:EA', 'lnk:EA app', `exe:${PF}\\Electronic Arts\\EA Desktop\\EA Desktop\\EALauncher.exe`, `exe:${PF}\\Electronic Arts\\EA Desktop\\EA Desktop\\EADesktop.exe`]],
  ['minecraft', 'Minecraft Launcher', 'games', ['lnk:Minecraft Launcher', `exe:${PF86}\\Minecraft Launcher\\MinecraftLauncher.exe`]],
  ['discord', 'Discord', 'media', ['lnk:Discord', `exe:${LA}\\Discord\\Update.exe`]],
  ['spotify', 'Spotify', 'media', ['lnk:Spotify', `exe:${AD}\\Spotify\\Spotify.exe`]],
  ['obs', 'OBS', 'media', ['lnk:OBS Studio', `exe:${PF}\\obs-studio\\bin\\64bit\\obs64.exe`]],
  ['nvidia-app', 'NVIDIA app', 'media', ['lnk:NVIDIA App', `exe:${PF}\\NVIDIA Corporation\\NVIDIA app\\CEF\\NVIDIA app.exe`]],
  ['vlc', 'VLC', 'media', ['lnk:VLC media player', `exe:${PF}\\VideoLAN\\VLC\\vlc.exe`]],
  ['fancontrol', 'FanControl', 'tools', ['lnk:FanControl']],
  ['vscode', 'VS Code', 'tools', ['lnk:Visual Studio Code', `exe:${PF}\\Microsoft VS Code\\Code.exe`, `exe:${LA}\\Programs\\Microsoft VS Code\\Code.exe`]],
  ['everything', 'Everything', 'tools', ['lnk:Everything', `exe:${PF}\\Everything\\Everything.exe`]],
  ['wiztree', 'WizTree', 'tools', ['lnk:WizTree', `exe:${PF}\\WizTree\\WizTree64.exe`]],
  ['taskmgr', 'Task Manager', 'tools', [`exe:${WIN}\\System32\\Taskmgr.exe`]],
  ['malwarebytes', 'Malwarebytes', 'tools', ['lnk:Malwarebytes', `exe:${PF}\\Malwarebytes\\Anti-Malware\\mbam.exe`]],
  ['hwmonitor', 'HWMonitor', 'tools', ['lnk:HWMonitor']],
  ['cpuz', 'CPU-Z', 'tools', ['lnk:CPU-Z MSI', 'lnk:CPU-Z']],
  ['windows-security', 'Windows Security', 'tools', ['uri:windowsdefender:']],
  ['terminal', 'Terminal', 'tools', [`exe:${LA}\\Microsoft\\WindowsApps\\wt.exe`]],
  ['wireshark', 'Wireshark', 'tools', ['lnk:Wireshark']],
  ['qbittorrent', 'qBittorrent', 'tools', ['lnk:qBittorrent']],
  ['ghub', 'Logitech G HUB', 'tools', ['lnk:Logitech G HUB', 'lnk:LGHUB']],
  ['brave', 'Brave', 'tools', ['lnk:Brave']],
  ['folder-downloads', 'Downloads', 'folders', [`dir:${HOME}\\Downloads`]],
  ['folder-wallpapers', 'Wallpapers', 'folders', [`dir:${HOME}\\Pictures\\Wallpapers`]],
  ['folder-videos', 'Videos', 'folders', [`dir:${HOME}\\Videos`]],
  ['settings-display', 'Display', 'settings', ['uri:ms-settings:display']],
  ['settings-sound', 'Sound', 'settings', ['uri:ms-settings:sound']],
  ['settings-update', 'Windows Update', 'settings', ['uri:ms-settings:windowsupdate']],
  ['settings-storage', 'Storage', 'settings', ['uri:ms-settings:storagesense']],
  ['settings-background', 'Background', 'settings', ['uri:ms-settings:personalization-background']],
  ['settings-bluetooth', 'Bluetooth', 'settings', ['uri:ms-settings:bluetooth']],
  ['settings-gaming', 'Gaming', 'settings', ['uri:ms-settings:gaming-gamemode']],
  ['settings-network', 'Network (Private/Public)', 'settings', ['uri:ms-settings:network-status']],
  ['settings-hdr', 'HDR', 'settings', ['uri:ms-settings:display-hdr']],
  ['active-hours', 'Active hours', 'settings', ['uri:ms-settings:windowsupdate-options']],
  ['startup-apps', 'Startup apps', 'settings', ['uri:ms-settings:startupapps']],
];
// shown only when installed (same as the old $optional list)
const OPTIONAL = new Set(['razer', 'hwmonitor', 'cpuz', 'wireshark', 'vlc', 'qbittorrent', 'ghub', 'brave']);

// Start Menu / Desktop shortcuts, by lower-case base name. Walked once, 30 s cache, depth-limited.
let lnkCache = { t: 0, map: null };
function walk(dir, depth, out) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0) walk(p, depth - 1, out); }
    else if (e.name.toLowerCase().endsWith('.lnk')) { const k = e.name.slice(0, -4).toLowerCase(); if (!out.has(k)) out.set(k, p); }
  }
}
function lnks() {
  if (lnkCache.map && Date.now() - lnkCache.t < 30000) return lnkCache.map;
  const m = new Map();
  walk(path.join(HOME, 'Desktop'), 0, m);
  walk(path.join(AD, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), 3, m);
  walk(path.join(env('ProgramData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'), 3, m);
  lnkCache = { t: Date.now(), map: m };
  return m;
}

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

function resolveOne(def) {
  const [id, name, group, cands] = def;
  const a = { id, name, group, available: false, target: null, kind: null };
  for (const c of cands) {
    const i = c.indexOf(':'), kind = c.slice(0, i), val = c.slice(i + 1);
    if (kind === 'lnk') { const t = lnks().get(val.toLowerCase()); if (t) { a.target = t; a.kind = 'exe'; } }
    else if (kind === 'exe') { if (isFile(val)) { a.target = val; a.kind = 'exe'; } }
    else if (kind === 'dir') { if (isDir(val)) { a.target = val; a.kind = 'dir'; } }
    else if (kind === 'uri') { a.target = val; a.kind = 'uri'; }
    if (a.target) { a.available = true; break; }
  }
  return a;
}

let appsCache = { t: 0, list: [] };
function resolveApps() {
  if (Date.now() - appsCache.t > 30000) {
    appsCache = { t: Date.now(), list: DEFS.map(resolveOne).filter((a) => a.available || !OPTIONAL.has(a.id)) };
  }
  return appsCache.list;
}

const detached = (file, args) => { const c = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: false }); c.on('error', () => {}); c.unref(); };
const explorer = path.join(WIN, 'explorer.exe');

function launch(id) {
  const app = resolveApps().find((a) => a.id === id);
  if (!app) return { ok: false, message: 'Unknown app.', code: 400 };
  if (!app.available) return { ok: false, message: `${app.name} isn't installed on this PC.` };
  try {
    if (app.kind === 'dir') detached(explorer, [app.target]);
    else if (app.kind === 'uri') detached(explorer, [app.target]);   // ms-settings:..., windowsdefender:
    else detached('explorer.exe', [app.target]);                    // .lnk and .exe both start fine through Explorer (no shell injection, no args)
    return { ok: true, message: `Opening ${app.name}...` };
  } catch { return { ok: false, message: `Couldn't open ${app.name}.` }; }
}

// public list for /api/apps
function publicList() { return resolveApps().map((a) => ({ id: a.id, name: a.name, group: a.group, available: a.available })); }

module.exports = { resolveApps, publicList, launch, explorer };
