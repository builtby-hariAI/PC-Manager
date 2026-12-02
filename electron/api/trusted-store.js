// Built by Hari - MIT License
'use strict';
// The trust anchor for everything PC Manager runs as administrator (security review 5, M1).
// The app is a per-user install, so its own folder is writable by any process of the same user: hash pins kept there protect nothing. Instead, ONE explicit
// admin step (electron/admin/trust-setup.ps1) copies the admin scripts, the fix scripts + catalog and their SHA-256 pins into
//   %ProgramData%\PCManager\trusted      (owner Administrators, protected ACL: Administrators/SYSTEM full, Users read only)
// and the app only ever elevates a script FROM THERE (gm-run.ps1, fix-run.ps1). Those re-verify the folder (owner, no links, nobody else can write) on every
// run and refuse otherwise, so same-user malware can neither swap the scripts nor the pins. The JS here only builds fixed command lines; it is not trusted.
// Limits, stated plainly:
//  - trust-setup.ps1 runs once from the per-user folder, so it trusts the app files as they are at that moment (same trust as installing the app). It is started
//    only by an explicit user action (POST admin/setup), and refuses when a copy differs from the hash the app shipped. After an app update the pins are stale
//    and the app asks for the setup again instead of silently re-trusting.
//  - The UAC prompt says "Windows PowerShell": Windows offers no way to set a description for a third-party elevated process without an Authenticode-signed
//    executable. The prompt only appears after the user clicked something in PC Manager.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawnSync } = require('child_process');

// canonical hash: ONLY CR+LF pairs become LF (same rule as scripts/fix-hashes.js and the PowerShell Get-CanonHash)
const canon = (buf) => crypto.createHash('sha256').update(Buffer.from(Buffer.from(buf).toString('latin1').replace(/\r\n/g, '\n'), 'latin1')).digest('hex').toUpperCase();
const hashFile = (f) => canon(fs.readFileSync(f));
const unpacked = (p) => p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);   // PowerShell needs real files

// System folders for what runs ELEVATED: never from the environment (the app, and so its env, belongs to the user). They come from the machine registry
// (HKLM, admin-only): SystemRoot from Windows NT\CurrentVersion, ProgramData from Windows NT\CurrentVersion\ProfileList. reg.exe is used ONLY from
// C:\Windows\System32 (fixed and admin-only; never PATH, never a guessed drive). Anything unreadable falls back to C:\Windows and C:\ProgramData,
// never to an environment value.
const REG_EXE = 'C:\\Windows\\System32\\reg.exe';
const NT_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion';
function parseRegValue(out, name) {
  const m = new RegExp('^\\s*' + name + '\\s+REG_(?:EXPAND_)?SZ\\s+(.+?)\\s*$', 'mi').exec(String(out || ''));
  return m ? m[1] : null;
}
function realReg(key, name, regExe) {
  try { const r = spawnSync(regExe, ['query', key, '/v', name], { encoding: 'utf8', timeout: 5000, windowsHide: true }); return r.status === 0 ? parseRegValue(r.stdout, name) : null; } catch { return null; }
}
let knownCache = null;
// o.reg(key, name) and o.exists(path) are injectable for tests. Returns { systemRoot, programData, system32 }.
function knownFolders(o = {}) {
  if (!o.reg && knownCache) return knownCache;
  const exists = o.exists || fs.existsSync;
  let reg = o.reg;
  if (!reg) {
    const exe = [REG_EXE].find((p) => exists(p));
    reg = exe ? (k, n) => realReg(k, n, exe) : () => null;
  }
  let systemRoot = reg(NT_KEY, 'SystemRoot');
  if (!systemRoot || !/^[A-Za-z]:\\[^%]+$/.test(systemRoot)) systemRoot = 'C:\\Windows';
  systemRoot = path.win32.normalize(systemRoot).replace(/\\+$/, '');
  const drive = systemRoot.slice(0, 2);
  let pd = reg(NT_KEY + '\\ProfileList', 'ProgramData');
  if (pd) pd = pd.replace(/%SystemDrive%/gi, drive);
  if (!pd || !/^[A-Za-z]:\\[^%]+$/.test(pd)) pd = drive + '\\ProgramData';
  const out = { systemRoot, programData: path.win32.normalize(pd).replace(/\\+$/, ''), system32: path.win32.join(systemRoot, 'System32') };
  if (!o.reg) knownCache = out;
  return out;
}

function trustedRoot(env) { return path.join((env && env.ProgramData) || knownFolders().programData, 'PCManager', 'trusted'); }

// the files that make up the anchor: [{ rel, src, sha }]. gm + fix scripts use the hashes baked into the app; the catalog and the two runners are hashed here.
function expectedFiles({ adminDir, fixesDir, catalogFile, gmFile, gmHashes, fixHashes, telemetryDir, read = hashFile, list = (d) => fs.readdirSync(d), exists = fs.existsSync }) {
  const out = [];
  for (const n of ['gm-run.ps1', 'fix-run.ps1']) out.push({ rel: n, src: path.join(adminDir, n), sha: read(path.join(adminDir, n)) });
  const gmName = path.basename(gmFile);
  out.push({ rel: 'gm/' + gmName, src: gmFile, sha: (gmHashes || {})[gmName] });
  out.push({ rel: 'fixes/catalog.json', src: catalogFile, sha: read(catalogFile) });
  for (const n of list(fixesDir).filter((x) => /\.ps1$/i.test(x)).sort()) out.push({ rel: 'fixes/' + n, src: path.join(fixesDir, n), sha: (fixHashes || {})[n] });
  // the sensors runner and the collector (the PCManager-Sensors install, sensors-run.ps1). Optional: only when this build ships them.
  const sr = path.join(adminDir, 'sensors-run.ps1');
  if (exists(sr)) {
    out.push({ rel: 'sensors-run.ps1', src: sr, sha: read(sr) });
    if (telemetryDir && exists(path.join(telemetryDir, 'collector.ps1'))) {
      for (const n of SENSOR_FILES) { const p = path.join(telemetryDir, ...n.split('/')); if (exists(p)) out.push({ rel: 'telemetry/' + n, src: p, sha: read(p) }); }
    }
  }
  return out;
}
const SID_RE = /^S-1-5-21-[0-9]+-[0-9]+-[0-9]+-[0-9]+$/;   // a local or domain account
const SENSOR_FILES = ['collector.ps1', 'alerts.ps1', 'blackbox.ps1', 'lib/BlackSharp.Core.dll', 'lib/DiskInfoToolkit.dll', 'lib/HidSharp.dll', 'lib/LibreHardwareMonitorLib.dll', 'lib/RAMSPDToolkit-NDD.dll'];

function create(o = {}) {
  const psPath = o.psPath || path.join(knownFolders().system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const root = o.root || trustedRoot(o.env);
  const exec = o.exec || ((file, args, ms) => new Promise((resolve) => execFile(file, args, { timeout: ms || 180000, windowsHide: true }, (err) => resolve({ exit: err ? (typeof err.code === 'number' ? err.code : 1) : 0 }))));
  const rd = o.fs || fs;
  const wanted = () => (o.expectedList ? o.expectedList() : expectedFiles(o.sources));

  // 'ok' | 'missing' | 'stale' | 'broken'. Advisory only (a normal user can read the pins): the elevated scripts re-verify everything themselves.
  function status() {
    let pins;
    try { pins = JSON.parse(String(rd.readFileSync(path.join(root, 'pins.json'), 'utf8')).replace(/^\uFEFF/, '')); } catch { return { state: 'missing' }; }
    let want;
    try { want = wanted(); } catch { return { state: 'broken' }; }
    for (const f of want) if (!f.sha || pins[f.rel] !== f.sha) return { state: 'stale', file: f.rel };
    return { state: 'ok' };
  }

  // PowerShell command line that starts ONE elevated process (verb runas) running -File <script> <args>, waits for it and exits with ITS exit code.
  // Args are caller-validated tokens or base64. Exit codes of this launcher itself: 1 = the person said No to the Windows prompt (ERROR_CANCELLED 1223),
  // 5 = Windows could not start the elevated process. Start-Process is NOT used: when it fails it only writes an error, $p stays empty and
  // "exit $p.ExitCode" exits 0, so a declined prompt looked like success. o.verb is for tests only ('open' never raises a prompt).
  const verb = o.verb || 'runas';
  function runAsCommand(file, args) {
    const parts = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `"${file}"`, ...args];
    for (const a of [...parts, psPath, verb]) if (/['\r\n\0]/.test(a)) throw new Error('unsafe admin argument');
    return '$i = New-Object System.Diagnostics.ProcessStartInfo; '
      + `$i.FileName = '${psPath}'; $i.Arguments = '${parts.join(' ')}'; $i.Verb = '${verb}'; $i.UseShellExecute = $true; $i.WindowStyle = 'Hidden'; `
      + '$p = $null; try { $p = [System.Diagnostics.Process]::Start($i) } catch { $e = $_.Exception; while ($e -and -not ($e -is [System.ComponentModel.Win32Exception])) { $e = $e.InnerException }; if ($e -and $e.NativeErrorCode -eq 1223) { exit 1 }; exit 5 }; '
      + 'if (-not $p) { exit 5 }; $p.WaitForExit(); exit $p.ExitCode';
  }
  const launch = (file, args, ms) => exec(psPath, ['-NoProfile', '-Command', runAsCommand(file, args)], ms);

  // ONE UAC prompt: install / refresh the anchor. Explicit user action only.
  // after: '' | 'SensorsInstall' | 'SensorsRemove' = also run sensors-run.ps1 from the fresh trusted copy in the SAME elevated process (still one prompt).
  async function setup(after = '', userSid = '') {
    if (userSid && !SID_RE.test(userSid)) throw new Error('bad user id');
    if (!['', 'SensorsInstall', 'SensorsRemove'].includes(after)) throw new Error('bad after');
    const want = wanted();
    if (want.some((f) => !f.sha)) return { ok: false, error: 'No baked hash for a script: run node scripts/fix-hashes.js' };
    const spec = Buffer.from(JSON.stringify({ files: want.map((f) => ({ rel: f.rel, src: f.src, sha: f.sha })) }), 'utf8').toString('base64');
    if (spec.length > 24000) return { ok: false, error: 'The admin setup is too large.' };
    const r = await launch(o.setupScript || path.join(o.sources.adminDir, 'trust-setup.ps1'), ['-Spec', spec, ...(after ? ['-After', after] : []), ...(after && userSid ? ['-UserSid', userSid] : [])], 300000);
    // exit 0 while the anchor does not verify is a failure (exit 4), never "ok"
    const ok = r.exit === 0 && status().state === 'ok';
    const exit = ok || r.exit !== 0 ? r.exit : 4;
    if (after) return { ok, exit, declined: r.exit === 1, needsPwsh: r.exit === 7 };   // 1 = prompt declined, 5 = could not start, 7 = no PowerShell 7, 8 = not an administrator
    return ok ? { ok: true } : { ok: false, declined: r.exit === 1, exit };
  }

  // run a script that lives in the trusted folder. Refuses up front (no prompt) when the anchor is missing or out of date.
  async function elevate(rel, args, ms) {
    const s = status();
    if (s.state !== 'ok') return { ok: false, needsSetup: true, state: s.state };
    const r = await launch(path.join(root, rel), args, ms);
    return { ok: r.exit === 0, exit: r.exit, declined: r.exit !== 0 };
  }

  return { root, status, setup, elevate, runAsCommand, wanted };
}

const stores = new Map();
// the real store for the running app (asar-unpacked scripts; Game Mode's script from payload\GameMode, passed in because extraResources is outside the asar)
let gmDirSet = null;
// the payload folder: a packaged app has it in <resources>\payload (extraResources, outside the asar); from source it is installer\payload.
// resources is injectable (tests); the app passes process.resourcesPath. Only a folder that really has GameMode in it counts.
function payloadDir(base, resources, exists = fs.existsSync) {
  const c = [resources ? path.join(resources, 'payload') : null, path.join(base, 'installer', 'payload')].filter(Boolean);
  return c.find((p) => exists(path.join(p, 'GameMode'))) || c[c.length - 1];
}
function defaultStore(gmDir, resources) {
  if (gmDir) gmDirSet = gmDir;   // set once by Game Mode's init; the fix runner and the setup endpoint then share the same store
  const base = path.join(__dirname, '..', '..');
  const dir = gmDirSet || path.join(payloadDir(base, resources === undefined ? process.resourcesPath : resources), 'GameMode');
  if (stores.has(dir)) return stores.get(dir);
  const s = create({ sources: {
    adminDir: unpacked(path.join(base, 'electron', 'admin')), fixesDir: unpacked(path.join(base, 'fixes', 'ps')),
    catalogFile: unpacked(path.join(base, 'fixes', 'catalog.json')), gmFile: path.join(dir, 'GameModeUpdates.ps1'),
    gmHashes: require('./gm-hashes.json'), fixHashes: require('../../fixes/hashes.json'),
    telemetryDir: path.join(path.dirname(dir), 'StartHere', 'app', 'telemetry'),
  } });
  stores.set(dir, s);
  return s;
}

module.exports = { SID_RE, create, defaultStore, payloadDir, knownFolders, parseRegValue, expectedFiles, trustedRoot, canon, hashFile, unpacked };
