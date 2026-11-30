<#
Update-Snapshot.ps1 - saves a known-good copy of all PC Manager CODE and writes manifest.json (SHA-256 per file).

  Code: index.html, code under app\ (ps1, vbs, cmd, bat, cs, dll, html, js, css, py; widget, bench, gift-modules (fans),
        selftest, phone, telemetry, integrity), Game Mode\GameMode.ps1 and Game Mode.vbs, and
        C:\Program Files\PCManager\telemetry\ (read only).
  Never copied: user data and logs (token.dat, keys.json, settings.json, live.json, config.json, records,
        sessions, state, history\, crashes\, logs, *.log, *.csv).

  Keeps the newest 3 snapshots in app\integrity\snapshot\<yyyyMMdd-HHmmss>\ and points app\integrity\manifest.json
  at the newest. Refuses to save a file that looks damaged (zero bytes, cut-off page, new syntax errors)
  unless -Force is given, so a broken file never becomes the "good" copy.

  Run this after every deliberate change to the app's code (for example after rebuilding the gift page).

  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<this file>" [-Force] [-Json]
  Exit codes: 0 saved, 1 refused (damaged files), 3 another integrity run is busy.
#>
[CmdletBinding()]
param(
    [switch]$Force,
    [switch]$Json,
    [int]$Keep = 3,
    [string]$AppRoot, [string]$GameModeDir, [string]$ProgramFilesDir, [string]$IntegrityDir
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'IntegrityCommon.ps1')
$P = Get-HGIntegrityPaths -AppRoot $AppRoot -GameModeDir $GameModeDir -ProgramFilesDir $ProgramFilesDir -IntegrityDir $IntegrityDir

$lock = Enter-HGIntegrityLock 60000
if (-not $lock) {
    $r = [ordered]@{ ok = $false; tool = 'Update-Snapshot'; error = 'Another integrity check is running. Try again in a minute.' }
    if (-not $Json) { Write-Host $r.error }
    ConvertTo-HGJson $r; exit 3
}
try {
    if (-not (Test-Path -LiteralPath $P.SnapshotDir)) { New-Item -ItemType Directory -Path $P.SnapshotDir -Force | Out-Null }

    # previous snapshot (used as the reference for "is this syntax error new?")
    $prev = $null; $prevDir = $null
    if (Test-Path -LiteralPath $P.ManifestPath) {
        try { $prev = [IO.File]::ReadAllText($P.ManifestPath) | ConvertFrom-Json; $prevDir = Join-Path $P.SnapshotDir $prev.snapshot } catch { $prev = $null }
    }
    $prevMap = @{}
    if ($prev) { foreach ($e in @($prev.files)) { $prevMap[$e.group + '|' + $e.rel] = $e } }

    $files = Get-HGCodeFiles $P
    $bad = @(); $warn = @()
    foreach ($f in $files) {
        $ref = $null
        if ($prevDir -and $prevMap.ContainsKey($f.group + '|' + $f.rel)) {
            $ref = Join-Path $prevDir ('files\' + $f.group + '\' + $f.rel)
            if (-not (Test-Path -LiteralPath $ref)) { $ref = $null }
        }
        $h = Test-HGFileHealth $f.full $ref
        if (-not $h.ok) { $bad += [ordered]@{ group = $f.group; file = $f.rel; reason = $h.reason } }
        elseif ($h.warn) { $warn += [ordered]@{ group = $f.group; file = $f.rel; note = $h.warn } }
    }
    if ($bad.Count -gt 0 -and -not $Force) {
        $r = [ordered]@{ ok = $false; tool = 'Update-Snapshot'; error = 'Some code files look damaged, so no snapshot was saved. Fix them (Test-Integrity.ps1 -Repair) or use -Force.'; damaged = $bad }
        if (-not $Json) { Write-Host $r.error; foreach ($b in $bad) { Write-Host ("  " + $b.group + ': ' + $b.file + ' (' + $b.reason + ')') } }
        ConvertTo-HGJson $r; exit 1
    }

    $stamp = Get-HGStamp
    $partial = Join-Path $P.SnapshotDir ($stamp + '.partial')
    $final = Join-Path $P.SnapshotDir $stamp
    if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Recurse -Force }
    $entries = New-Object System.Collections.Generic.List[object]
    $skipped = @()
    $totalBytes = 0L
    foreach ($f in $files) {
        $dest = Join-Path $partial ('files\' + $f.group + '\' + $f.rel)
        $dd = Split-Path $dest -Parent
        if (-not (Test-Path -LiteralPath $dd)) { New-Item -ItemType Directory -Path $dd -Force | Out-Null }
        $done = $false
        for ($try = 0; $try -lt 3 -and -not $done; $try++) {
            try {
                $before = Get-Item -LiteralPath $f.full -Force
                Copy-Item -LiteralPath $f.full -Destination $dest -Force
                $hCopy = Get-HGHash $dest
                $hSrc = Get-HGHash $f.full
                if ($hCopy -and $hCopy -eq $hSrc) {
                    $entries.Add([ordered]@{
                        group = $f.group; rel = $f.rel; admin = [bool]$f.admin
                        sha256 = $hCopy; size = $before.Length
                        mtimeUtc = $before.LastWriteTimeUtc.ToString('o'); mtimeTicks = $before.LastWriteTimeUtc.Ticks
                    })
                    $totalBytes += $before.Length
                    $done = $true
                } else { Start-Sleep -Milliseconds 300 }   # file changed while copying, try again
            } catch { Start-Sleep -Milliseconds 300 }
        }
        if (-not $done) { $skipped += $f.rel; Remove-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue }
    }

    $manifest = [ordered]@{
        version  = 1
        snapshot = $stamp
        created  = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
        computer = $env:COMPUTERNAME
        roots    = [ordered]@{ app = $P.AppRoot; gamemode = $P.GameModeDir; programfiles = $P.ProgramFilesDir }
        count    = $entries.Count
        bytes    = $totalBytes
        files    = $entries.ToArray()
    }
    $mText = ConvertTo-HGJson $manifest
    Write-HGTextAtomic (Join-Path $partial 'manifest.json') $mText
    Rename-Item -LiteralPath $partial -NewName $stamp
    Write-HGTextAtomic $P.ManifestPath $mText     # only now does the new snapshot become "current"

    # rotate: keep the newest $Keep finished snapshots, drop leftovers from interrupted runs
    Get-ChildItem -LiteralPath $P.SnapshotDir -Directory -Force | Where-Object { $_.Name -like '*.partial' } |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
    $removed = @()
    Get-ChildItem -LiteralPath $P.SnapshotDir -Directory -Force | Where-Object { $_.Name -match '^\d{8}-\d{6}$' } |
        Sort-Object Name -Descending | Select-Object -Skip ([Math]::Max(1, $Keep)) |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue; $removed += $_.Name }
    $kept = @(Get-ChildItem -LiteralPath $P.SnapshotDir -Directory -Force | Where-Object { $_.Name -match '^\d{8}-\d{6}$' } | Sort-Object Name -Descending | ForEach-Object Name)

    $byGroup = [ordered]@{}
    foreach ($e in $entries) { if (-not $byGroup.Contains($e.group)) { $byGroup[$e.group] = 0 }; $byGroup[$e.group]++ }
    $r = [ordered]@{
        ok = ($skipped.Count -eq 0); tool = 'Update-Snapshot'; snapshot = $stamp; files = $entries.Count; bytes = $totalBytes
        groups = $byGroup; forcedDamaged = $bad; notes = $warn; skippedBusy = $skipped; kept = $kept; removed = $removed
        manifest = $P.ManifestPath
    }
    if (-not $Json) {
        Write-Host ("Snapshot " + $stamp + " saved: " + $entries.Count + " code files, " + [Math]::Round($totalBytes / 1MB, 1) + " MB.")
        foreach ($k in $byGroup.Keys) { Write-Host ("  " + $k + ': ' + $byGroup[$k] + ' files') }
        if ($skipped.Count) { Write-Host ("  Could not copy (kept changing): " + ($skipped -join ', ')) }
        if ($bad.Count) { Write-Host ("  Saved anyway with -Force although damaged: " + (($bad | ForEach-Object { $_.file }) -join ', ')) }
        Write-Host ("  Snapshots kept: " + ($kept -join ', '))
    }
    ConvertTo-HGJson $r
    if ($skipped.Count) { exit 1 } else { exit 0 }
} finally { Exit-HGIntegrityLock $lock }
