# Built by Hari - MIT License
# Fake-release update test. LOCAL ONLY: a copy of the OLD unpacked build is started against a web server on 127.0.0.1 that serves the NEW
# release files (latest.yml, beta.yml, Setup exe). Nothing leaves this PC, the real installer is never run, no registry or Program Files change.
#   scripts/update-fake-test.ps1 -OldUnpacked <0.2.0 win-unpacked> -NewDir <folder with win-unpacked, latest.yml, beta.yml, Setup exe> [-Port 48790] [-Keep]
# Proves, in order:
#   S1  Game Mode on at launch  -> no update request at all (paused)
#   S2  update downloads quietly, then Game Mode turns on while running, app quits -> NOT installed
#   S3  next launch, Game Mode off -> update-ready again from the cache, app quits -> installer step reached (recorded, not run)
#   S4  the "installer" result (new files copied over the copy) -> next launch is 0.2.1 and sees nothing newer
# Dev-only switches used (all refused unless PCM_DEV=1 and the feed is http://127.0.0.1): PCM_DEV_UPDATE_URL, PCM_DEV_FAKE_INSTALL.
param([Parameter(Mandatory)][string]$OldUnpacked, [Parameter(Mandatory)][string]$NewDir, [int]$Port = 48790, [switch]$Keep)
$ErrorActionPreference = 'Stop'
trap { Write-Host ("ERR line " + $_.InvocationInfo.ScriptLineNumber + ": " + $_.InvocationInfo.Line.Trim()); break }
$root = Split-Path $PSScriptRoot -Parent
$work = Join-Path ([IO.Path]::GetTempPath()) ('pcm-fake-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$install = Join-Path $work 'install'; $ud = Join-Path $work 'ud'; $lad = Join-Path $work 'lad'; $srvLog = Join-Path $work 'server.log'
New-Item -ItemType Directory $work, $ud, $lad | Out-Null
Copy-Item $OldUnpacked $install -Recurse
$exe = Join-Path $install 'PC Manager.exe'
$flag = Join-Path $install 'resources\payload\GameMode\ai-hold.flag'
$updLog = Join-Path $ud 'logs\updater.log'
$fake = Join-Path $ud 'fake-install.json'
$results = New-Object System.Collections.Generic.List[string]; $failed = $false
function Check([string]$name, [bool]$ok, [string]$detail = '') { if ($ok) { $results.Add("PASS  $name") } else { $results.Add("FAIL  $name $detail"); $script:failed = $true }; $results[-1] }
function LogText { if (Test-Path $updLog) { Get-Content $updLog -Raw } else { '' } }
function SrvText { if (Test-Path $srvLog) { Get-Content $srvLog -Raw } else { '' } }
function Wait-Until([scriptblock]$cond, [int]$sec) { $end = (Get-Date).AddSeconds($sec); while ((Get-Date) -lt $end) { if (& $cond) { return $true }; Start-Sleep -Milliseconds 500 }; $false }

function Start-App {
  $env:PCM_DEV_AUTO_INSTALL = '1'; $env:PCM_DEV = '1'; $env:PCM_DEV_UPDATE_URL = "http://127.0.0.1:$Port/"; $env:PCM_DEV_FAKE_INSTALL = '1'
  $env:PCM_USER_DATA = $ud; $env:PCM_SKIP_FIRSTRUN = '1'; $env:LOCALAPPDATA = $lad   # own updater cache, own data: the real PC is untouched
  try { Start-Process $exe -PassThru } finally { Remove-Item Env:PCM_DEV_AUTO_INSTALL, Env:PCM_DEV, Env:PCM_DEV_UPDATE_URL, Env:PCM_DEV_FAKE_INSTALL, Env:PCM_USER_DATA, Env:PCM_SKIP_FIRSTRUN -ErrorAction SilentlyContinue; $env:LOCALAPPDATA = $script:realLad }
}
$script:realLad = $env:LOCALAPPDATA
function Quit-App($p) {   # a normal user close: closing the window quits the app, which is when electron-updater would install
  [void]$p.CloseMainWindow()
  if (-not $p.WaitForExit(30000)) { & taskkill /PID $p.Id /T /F | Out-Null; $null = Check 'app quit gracefully' $false } else { Start-Sleep -Seconds 2 }
}

$srv = Start-Process node -ArgumentList @("`"$(Join-Path $PSScriptRoot 'fake-release-server.js')`"", "`"$NewDir`"", $Port, "`"$srvLog`"") -PassThru -WindowStyle Hidden
try {
  if (-not (Wait-Until { (SrvText) -match 'listening' } 10)) { throw 'fake server did not start' }
  $newVer = (Select-String -Path (Join-Path $NewDir 'latest.yml') -Pattern '^version:\s*(.+)$').Matches[0].Groups[1].Value.Trim()

  '== S1: Game Mode ON at launch'
  New-Item -ItemType Directory (Split-Path $flag) -Force | Out-Null; Set-Content $flag (Get-Date -Format s)
  $p = Start-App
  $null = Wait-Until { (LogText) -match 'check skipped: paused' } 40
  Start-Sleep -Seconds 5
  $null = Check 'S1 app started as the OLD version' ((LogText) -match 'PC Manager 0\.2\.0 started')
  $null = Check 'S1 updater paused, check skipped' ((LogText) -match 'check skipped: paused')
  $null = Check 'S1 no update request reached the server' (-not ((SrvText) -match 'GET /(latest|beta)\.yml'))
  Quit-App $p
  $null = Check 'S1 nothing installed on quit' (-not (Test-Path $fake))

  '== S2: update downloads quietly, Game Mode turns on, quit -> not installed'
  Remove-Item $flag -Force
  $p = Start-App
  $got = Wait-Until { (LogText) -match 'update downloaded 0\.2\.1' } 90
  $null = Check "S2 update $newVer downloaded in the background" $got
  $null = Check 'S2 server saw the manifest and the Setup exe' (((SrvText) -match 'GET /latest\.yml 200') -and ((SrvText) -match 'GET /PC-Manager-Setup-[\d.]+\.exe 200'))
  Set-Content $flag (Get-Date -Format s)                      # Game Mode starts while PC Manager is running
  $null = Wait-Until { ([regex]::Matches((LogText), 'paused true')).Count -ge 2 } 40    # S1 logged one; the watcher polls every 15 s
  $null = Check 'S2 updater paused when Game Mode started' (([regex]::Matches((LogText), 'paused true')).Count -ge 2)
  Quit-App $p
  $null = Check 'S2 NOT installed while Game Mode is on' (-not (Test-Path $fake))

  '== S3: next launch, Game Mode off -> installed on quit'
  Remove-Item $flag -Force
  $p = Start-App
  $got = Wait-Until { ([regex]::Matches((LogText), 'update downloaded 0\.2\.1')).Count -ge 2 } 90
  $null = Check 'S3 update-ready again (from the cache)' $got
  Quit-App $p
  $null = Check 'S3 installer step reached on quit (recorded, not run)' (Test-Path $fake)
  if (Test-Path $fake) {
    $rec = Get-Content $fake -Raw | ConvertFrom-Json
    $null = Check 'S3 it is the verified 0.2.1 Setup, silent' (($rec.version -eq $newVer) -and $rec.silent -and ((Split-Path $rec.installerPath -Leaf) -match "Setup-$newVer"))
    # stand-in for the NSIS installer: new files over the old ones
    Copy-Item (Join-Path $NewDir 'win-unpacked\*') $install -Recurse -Force
  }

  '== S4: launch after the update'
  $before = ([regex]::Matches((SrvText), 'GET /PC-Manager-Setup')).Count
  $p = Start-App
  $null = Wait-Until { (LogText) -match "PC Manager $([regex]::Escape($newVer)) started" } 40
  $null = Check "S4 app now reports $newVer" ((LogText) -match "PC Manager $([regex]::Escape($newVer)) started")
  Start-Sleep -Seconds 8
  Quit-App $p
  $null = Check 'S4 no further download' (([regex]::Matches((SrvText), 'GET /PC-Manager-Setup')).Count -eq $before)
} finally {
  if ($srv -and -not $srv.HasExited) { & taskkill /PID $srv.Id /T /F | Out-Null }
  Get-Process -Name 'PC Manager' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$work*" } | Stop-Process -Force
}
''; '== RESULT'; $results
'-- updater.log (tail)'; Get-Content $updLog -Tail 14 -ErrorAction SilentlyContinue
'-- server.log'; Get-Content $srvLog -ErrorAction SilentlyContinue
if (-not $Keep) { Start-Sleep -Seconds 1; Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue } else { "kept: $work" }
if ($failed) { 'UPDATE TEST FAILED'; exit 1 } else { 'UPDATE TEST PASSED'; exit 0 }
