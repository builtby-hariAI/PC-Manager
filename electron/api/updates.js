// Built by Hari - MIT License
'use strict';
// GET /api/updates: read-only and offline. Nothing is checked online, downloaded or installed; the page shows links.
// Windows version from the registry (reg.exe), file versions from a short PowerShell read, Windows Update history from its local COM log.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const platform = require('../platform');
const { cached, psJson } = require('./common');

const regQuery = (key, value) => new Promise((resolve) => execFile(path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'reg.exe'), ['query', key, '/v', value], { timeout: 5000, windowsHide: true }, (e, out) => {
  const m = !e && new RegExp(value + '\\s+REG_\\w+\\s+(.+)').exec(String(out));
  resolve(m ? m[1].trim() : '');
}));

function appList(env = process.env, dev = platform.devDir()) {
  const pf = env.ProgramFiles || 'C:\\Program Files', pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', la = env.LOCALAPPDATA || '';
  let discord = [];
  try { const v = fs.readdirSync(path.join(la, 'Discord')).filter((n) => n.startsWith('app-')).sort().reverse()[0]; if (v) discord = [path.join(la, 'Discord', v, 'Discord.exe')]; } catch { /* not installed */ }
  return [
    ['VS Code', [path.join(pf, 'Microsoft VS Code', 'Code.exe'), path.join(la, 'Programs', 'Microsoft VS Code', 'Code.exe')], 'https://code.visualstudio.com/Download'],
    ['Ollama', [path.join(dev, 'AI', 'Ollama', 'Program', 'ollama app.exe'), path.join(dev, 'AI', 'Ollama', 'Program', 'ollama.exe'), path.join(la, 'Programs', 'Ollama', 'ollama app.exe')], 'https://ollama.com/download'],
    ['NVIDIA app', [path.join(pf, 'NVIDIA Corporation', 'NVIDIA app', 'CEF', 'NVIDIA app.exe')], 'https://www.nvidia.com/en-us/software/nvidia-app/'],
    ['Steam', [path.join(pf86, 'Steam', 'steam.exe')], 'https://store.steampowered.com/about/'],
    ['Epic Games', [path.join(pf, 'Epic Games', 'Launcher', 'Portal', 'Binaries', 'Win64', 'EpicGamesLauncher.exe'), path.join(pf86, 'Epic Games', 'Launcher', 'Portal', 'Binaries', 'Win64', 'EpicGamesLauncher.exe')], 'https://store.epicgames.com/download'],
    ['Battle.net', [path.join(pf86, 'Battle.net', 'Battle.net.exe'), path.join(pf86, 'Battle.net', 'Battle.net Launcher.exe')], 'https://download.battle.net/'],
    ['Riot Client', ['C:\\Riot Games\\Riot Client\\RiotClientServices.exe'], 'https://www.riotgames.com/'],
    ['Ubisoft Connect', [path.join(pf86, 'Ubisoft', 'Ubisoft Game Launcher', 'UbisoftConnect.exe')], 'https://ubisoftconnect.com/'],
    ['Rockstar Launcher', [path.join(pf, 'Rockstar Games', 'Launcher', 'Launcher.exe'), path.join(pf, 'Rockstar Games', 'Launcher', 'LauncherPatcher.exe')], 'https://socialclub.rockstargames.com/rockstar-games-launcher'],
    ['EA app', [path.join(pf, 'Electronic Arts', 'EA Desktop', 'EA Desktop', 'EADesktop.exe')], 'https://www.ea.com/ea-app'],
    ['Discord', discord, 'https://discord.com/download'],
    ['Spotify', [path.join(env.APPDATA || '', 'Spotify', 'Spotify.exe')], 'https://www.spotify.com/download/'],
    ['OBS Studio', [path.join(pf, 'obs-studio', 'bin', '64bit', 'obs64.exe')], 'https://obsproject.com/download'],
  ];
}

const fileVersions = (paths) => paths.length ? psJson('$o=@{};foreach($p in @(' + paths.map((p) => "'" + p.replace(/'/g, "''") + "'").join(',') + ')){try{$v=(Get-Item -LiteralPath $p).VersionInfo;$o[$p]=if($v.ProductVersion){$v.ProductVersion.Trim()}else{$v.FileVersion}}catch{}};ConvertTo-Json -Compress $o', 20000) : Promise.resolve({});

async function base(opts = {}) {
  const list = opts.apps || appList();
  const found = list.map(([name, cands, url]) => ({ name, url, p: cands.find((c) => c && fs.existsSync(c)) || null }));
  const vers = opts.versions || (await fileVersions(found.filter((f) => f.p).map((f) => f.p))) || {};
  const gpu = opts.gpu !== undefined ? opts.gpu : (await platform.systemStatus()).gpu;
  const K = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion';
  const [ver, build, ubr, ed] = opts.win ? opts.win : await Promise.all([regQuery(K, 'DisplayVersion'), regQuery(K, 'CurrentBuild'), regQuery(K, 'UBR'), regQuery(K, 'EditionID')]);
  const ubrN = /^0x/i.test(ubr) ? parseInt(ubr, 16) : ubr;
  return {
    windows: { version: ver, build: `${build}.${ubrN}`, edition: ed, url: 'ms-settings:windowsupdate' },
    nvidia: { gpu: gpu ? gpu.name : null, driver: gpu && gpu.driver ? gpu.driver : null, url: 'https://www.nvidia.com/en-us/drivers/', app: 'NVIDIA app > Drivers' },
    apps: found.map((f) => ({ name: f.name, installed: !!f.p, version: (f.p && vers[f.p]) || null, url: f.url })),
    aiLaunchers: [],
  };
}

const wuHistory = () => psJson('$h=@();try{$s=New-Object -ComObject Microsoft.Update.Session;$q=$s.CreateUpdateSearcher();$n=$q.GetTotalHistoryCount();if($n -gt 0){foreach($x in $q.QueryHistory(0,[Math]::Min(15,$n))){if($x.Title){$h+=@{date=$x.Date.ToLocalTime().ToString("s");title=$x.Title;result=switch($x.ResultCode){2{"installed"}3{"installed with errors"}4{"failed"}5{"cancelled"}default{"in progress"}}}}}}}catch{};'
  + '$rb=(Test-Path "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired") -or (Test-Path "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending");ConvertTo-Json -Compress -Depth 4 @{restartPending=$rb;recent=@($h)}', 45000);

async function updates() {
  const b = await cached('updates-base', 6 * 3600000, () => base());
  const w = await cached('updates-wu', 6 * 3600000, wuHistory);
  return { ok: true, note: 'Read-only and offline: nothing is checked online, downloaded or installed. Use the links to check yourself.', ...b,
    windowsUpdate: { source: 'local history (no online check)', restartPending: !!(w && w.restartPending), recent: (w && w.recent) || [], url: 'ms-settings:windowsupdate' } };
}

module.exports = { updates, base, appList };
