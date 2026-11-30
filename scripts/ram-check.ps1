# Built by Hari - MIT License
# RAM gate: start the packaged app, wait, sum memory over the whole process tree, fail above a limit.
#   scripts/ram-check.ps1 [-AppDir .] [-Exe path] [-Seconds 60] [-MaxMB 200]
# The app is started with PCM_USER_DATA (a throw-away data folder), PCM_SKIP_FIRSTRUN=1 and PCM_NO_UPDATE_CHECK=1, so the measurement never touches
# this PC's real settings, never offers the old-app migration, and makes no network call. Everything else is a normal launch with the window open.
# Two numbers are reported:
#   Private working set = RAM only this app uses (not shared with other processes). This is what
#     Task Manager's "Memory" column shows and what the gate compares to -MaxMB.
#   Working set = all RAM pages mapped, including shared DLL/Electron pages that every Electron
#     process counts again. Summed over many processes it overstates real use, so it is informational.
param([string]$AppDir = '.', [string]$Exe = '', [int]$Seconds = 60, [int]$MaxMB = 200)
$ErrorActionPreference = 'Stop'
if (-not $Exe) {
  $u = Join-Path $AppDir 'dist/win-unpacked'
  $Exe = (Get-ChildItem $u -Filter *.exe | Where-Object { $_.Name -notmatch 'uninstall|elevate|crashpad' } | Select-Object -First 1).FullName
}
if (-not $Exe -or -not (Test-Path $Exe)) { throw "packaged exe not found (build first): $Exe" }
$code = 1
$ud = Join-Path ([IO.Path]::GetTempPath()) ('pcm-ram-' + [guid]::NewGuid().ToString('N'))
$env:PCM_USER_DATA = $ud; $env:PCM_SKIP_FIRSTRUN = '1'; $env:PCM_NO_UPDATE_CHECK = '1'
$p = Start-Process $Exe -PassThru
try {
  "Started $(Split-Path $Exe -Leaf) pid $($p.Id), waiting $Seconds s..."
  Start-Sleep -Seconds $Seconds
  if ($p.HasExited) { throw "app exited early with code $($p.ExitCode)" }
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
  $ids = New-Object System.Collections.Generic.HashSet[int]
  [void]$ids.Add($p.Id)
  do {
    $n = $ids.Count
    foreach ($x in $all) { if ($ids.Contains([int]$x.ParentProcessId)) { [void]$ids.Add([int]$x.ProcessId) } }
  } while ($ids.Count -ne $n)
  $perf = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $ids.Contains([int]$_.IDProcess) })
  $priv = [math]::Round(($perf | Measure-Object WorkingSetPrivate -Sum).Sum / 1MB, 1)
  $ws = [math]::Round(($perf | Measure-Object WorkingSet -Sum).Sum / 1MB, 1)
  "Processes in tree:   $($perf.Count)"
  "Private working set: $priv MB  (unshared RAM; gated, limit $MaxMB MB)"
  "Working set:         $ws MB  (includes shared pages; informational)"
  if ($priv -gt $MaxMB) { "RAM gate FAILED ($priv > $MaxMB MB)"; $code = 1 } else { 'RAM gate OK'; $code = 0 }
} finally {
  if (-not $p.HasExited) { & taskkill /PID $p.Id /T /F | Out-Null }
  Start-Sleep -Seconds 1
  Remove-Item $ud -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item Env:PCM_USER_DATA, Env:PCM_SKIP_FIRSTRUN, Env:PCM_NO_UPDATE_CHECK -ErrorAction SilentlyContinue
}
exit $code
