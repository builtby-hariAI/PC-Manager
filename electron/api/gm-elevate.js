// Built by Hari - MIT License
'use strict';
// Game Mode's ONE elevated step (pause / resume Windows Update, HKLM). The elevated process runs an IN-MEMORY bootstrap (-EncodedCommand) that
//  1. creates a fresh admin-only stage folder under Program Files\PCManager\.stage,
//  2. COPIES GameModeUpdates.ps1 from the payload into it and hashes the COPY against the SHA-256 baked into the app (gm-hashes.json, node scripts/fix-hashes.js),
//  3. runs only that staged copy with a fixed -Action. No path, value or state from the user's profile is passed or read.
// The "previous values" for the resume live in an admin-owned file written by that script, never in the user-writable gamemode-state.json.
const path = require('path');
const { execFile } = require('child_process');

const HASHES = require('./gm-hashes.json');
const SCRIPT = 'GameModeUpdates.ps1';
const ACTIONS = new Set(['Pause', 'Resume']);
const q = (v) => `'${String(v).replace(/'/g, "''")}'`;

function bootstrap({ action, scriptDir, hashes = HASHES }) {
  if (!ACTIONS.has(action)) throw new Error('bad action');
  const want = hashes[SCRIPT];
  if (!want || !/^[0-9A-F]{64}$/.test(want)) throw new Error('No baked hash for ' + SCRIPT + ': run node scripts/fix-hashes.js');
  return [
    '# Built by Hari - MIT License',
    "$ErrorActionPreference = 'Stop'",
    "$pcm = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'PCManager'",
    "$stage = Join-Path $pcm ('.stage\\' + [guid]::NewGuid().ToString('N'))",
    "$ps = Join-Path ([Environment]::GetFolderPath('Windows')) 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'",
    `$src = Join-Path ${q(scriptDir)} ${q(SCRIPT)}`,
    '$rc = 4',
    'try {',
    '  New-Item -ItemType Directory -Force -Path $stage | Out-Null',
    "  icacls.exe $stage /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' /C /Q | Out-Null",
    `  $d = Join-Path $stage ${q(SCRIPT)}; Copy-Item -LiteralPath $src -Destination $d -Force`,
    '  $b = [IO.File]::ReadAllBytes($d); $lat = [Text.Encoding]::GetEncoding(28591); $b = $lat.GetBytes($lat.GetString($b).Replace([string][char]13 + [string][char]10, [string][char]10))',
    "  $h = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-', '')",
    `  if ($h -ne ${q(want)}) { throw 'hash mismatch: the Game Mode script was changed; nothing was run' }`,
    `  & $ps -NoProfile -ExecutionPolicy Bypass -File $d -Action ${action}`,
    '  $rc = $LASTEXITCODE',
    '} catch { $rc = 4 } finally { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }',
    'exit $rc',
  ].join('\n') + '\n';
}

// the command line for ONE UAC prompt; returns { cmd } (kept separate so tests can read it without running anything)
function elevateCommand(script, psPath) {
  const enc = Buffer.from(script, 'utf16le').toString('base64');
  if (enc.length > 30000) throw new Error('The admin step is too large to pass safely.');
  return `$p = Start-Process -FilePath '${psPath}' -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${enc}'; exit $p.ExitCode`;
}

function createElevator(scriptDir, deps = {}) {
  const psPath = deps.psPath || path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const run = deps.exec || ((file, args) => new Promise((resolve) => execFile(file, args, { timeout: 180000, windowsHide: true }, (err) => resolve({ exit: err ? (typeof err.code === 'number' ? err.code : 1) : 0 }))));
  // action: 'Pause' | 'Resume'  ->  { ok, declined }
  return async function elevateUpdates(action) {
    const script = bootstrap({ action, scriptDir, hashes: deps.hashes });
    const r = await run(psPath, ['-NoProfile', '-Command', elevateCommand(script, psPath)]);
    return { ok: r.exit === 0, declined: r.exit !== 0 };
  };
}

module.exports = { bootstrap, elevateCommand, createElevator, SCRIPT };
