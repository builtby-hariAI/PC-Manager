<#
Test-Integrity.ps1 - checks (and with -Repair, heals) PC Manager.

  CODE   Compares every code file with manifest.json (see Update-Snapshot.ps1).
         -Repair restores from the snapshot: missing files, damaged files (empty, zero bytes, cut-off page,
         new syntax errors, bad DLL header) and files whose content changed while their timestamp did not
         (that only happens through disk errors). A healthy file with a newer timestamp is treated as a
         deliberate edit: it is reported, and only restored with -Force. Replaced files are kept in
         integrity\replaced\<stamp>\ so nothing is ever lost.
         Program Files code needs admin. It is never elevated silently: the command to run is printed.
  DATA   Every user data JSON must parse. A broken one is copied to <name>.bad-<stamp>, then restored from
         <name>.bak if that parses, otherwise reset to safe defaults (Game Mode config is moved aside so
         Game Mode shows its setup screen). Missing data files are fine: the app creates them.
  CSV    telemetry\history\*.csv: header must be valid; a damaged last line (half-written row, zero bytes)
         is moved to <name>.bad-<stamp>.

  Output: a readable summary, then one JSON object (only the JSON with -Json).
  Also writes app\integrity\last-result.json for the Settings page (skip with -NoResultFile).

  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<this file>" [-Repair] [-Force] [-Json]
  Admin-only fix for Program Files (run in an admin window):  ... -File "<this file>" -Repair -AdminOnly
  Exit codes: 0 clean or fully healed, 1 problems remain, 3 another integrity run is busy.
#>
[CmdletBinding()]
param(
    [switch]$Repair,
    [switch]$Force,
    [switch]$AdminOnly,
    [switch]$Json,
    [switch]$NoResultFile,
    [switch]$SkipCode, [switch]$SkipData, [switch]$SkipCsv,
    [string]$AppRoot, [string]$GameModeDir, [string]$ProgramFilesDir, [string]$IntegrityDir
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'IntegrityCommon.ps1')
$P = Get-HGIntegrityPaths -AppRoot $AppRoot -GameModeDir $GameModeDir -ProgramFilesDir $ProgramFilesDir -IntegrityDir $IntegrityDir
$IsAdmin = Test-HGIsAdmin
$Stamp = Get-HGStamp
if ($AdminOnly) { $SkipData = $true; $SkipCsv = $true }

$lock = Enter-HGIntegrityLock 60000
if (-not $lock) {
    $r = [ordered]@{ ok = $false; tool = 'Test-Integrity'; time = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz'); error = 'Another integrity check is running. Try again in a minute.' }
    if (-not $Json) { Write-Host $r.error }
    ConvertTo-HGJson $r; exit 3
}

$code = [ordered]@{ status = 'skipped'; snapshot = $null; checked = 0; ok = 0; problems = @(); newFiles = @(); needsAdmin = @(); adminCommand = $null }
$data = [ordered]@{ status = 'skipped'; checked = 0; files = @() }
$csv  = [ordered]@{ status = 'skipped'; checked = 0; files = @() }
$errors = @()

try {
    # ================================================================ CODE
    if (-not $SkipCode) {
        $manifest = $null
        if (Test-Path -LiteralPath $P.ManifestPath) {
            $mt = Test-HGJsonFile $P.ManifestPath
            if ($mt.ok) { try { $manifest = [IO.File]::ReadAllText($P.ManifestPath) | ConvertFrom-Json } catch { } }
        }
        if (-not $manifest) {
            # manifest damaged or missing: fall back to the newest snapshot's own copy
            if (Test-Path -LiteralPath $P.SnapshotDir) {
                foreach ($d in (Get-ChildItem -LiteralPath $P.SnapshotDir -Directory -Force | Where-Object { $_.Name -match '^\d{8}-\d{6}$' } | Sort-Object Name -Descending)) {
                    $mp = Join-Path $d.FullName 'manifest.json'
                    if ((Test-HGJsonFile $mp).ok) { try { $manifest = [IO.File]::ReadAllText($mp) | ConvertFrom-Json; break } catch { } }
                }
                if ($manifest -and $Repair -and -not $AdminOnly) { try { Copy-HGFileAtomic (Join-Path (Join-Path $P.SnapshotDir $manifest.snapshot) 'manifest.json') $P.ManifestPath } catch { } }
            }
        }
        if (-not $manifest) {
            $code.status = 'no-baseline'
            $errors += 'No code snapshot yet. Run Update-Snapshot.ps1 once.'
        } else {
            $code.snapshot = $manifest.snapshot
            $snapDirs = @()
            if (Test-Path -LiteralPath $P.SnapshotDir) {
                $snapDirs = @(Get-ChildItem -LiteralPath $P.SnapshotDir -Directory -Force | Where-Object { $_.Name -match '^\d{8}-\d{6}$' } | Sort-Object Name -Descending | ForEach-Object FullName)
                $cur = Join-Path $P.SnapshotDir $manifest.snapshot
                $snapDirs = @($cur) + @($snapDirs | Where-Object { $_ -ne $cur })
            }
            $known = @{}
            $replacedRoot = Join-Path $P.ReplacedDir $Stamp
            foreach ($e in @($manifest.files)) {
                $root = Get-HGGroupRoot $P $e.group
                if (-not $root) { continue }
                $known[($e.group + '|' + $e.rel).ToLowerInvariant()] = $true
                if ($AdminOnly -and -not $e.admin) { continue }
                $code.checked++
                $full = Join-Path $root $e.rel
                if ($e.group -eq 'programfiles' -and -not (Test-Path -LiteralPath $root)) { $code.ok++; continue }  # telemetry not installed here

                # find a verified good copy (current snapshot first, then older ones)
                $good = $null
                foreach ($sd in $snapDirs) {
                    $c = Join-Path $sd ('files\' + $e.group + '\' + $e.rel)
                    if ((Test-Path -LiteralPath $c -PathType Leaf) -and ((Get-HGHash $c) -eq $e.sha256)) { $good = $c; break }
                }

                $exists = Test-Path -LiteralPath $full -PathType Leaf
                $kind = $null; $reason = ''
                if (-not $exists) { $kind = 'missing'; $reason = 'file is missing' }
                else {
                    $h = Get-HGHash $full
                    if ($h -eq $e.sha256) { $code.ok++; continue }
                    $health = Test-HGFileHealth $full $good
                    $fi = Get-Item -LiteralPath $full -Force
                    $sameTime = [Math]::Abs($fi.LastWriteTimeUtc.Ticks - [int64]$e.mtimeTicks) -lt 20000000   # 2 s
                    if (-not $health.ok) { $kind = 'damaged'; $reason = $health.reason }
                    elseif ($sameTime) { $kind = 'silent-change'; $reason = 'content changed but the file was not saved (disk error)' }
                    else { $kind = 'edited'; $reason = 'changed and saved on ' + $fi.LastWriteTime.ToString('yyyy-MM-dd HH:mm') + '; looks healthy' }
                }
                $item = [ordered]@{ group = $e.group; file = $e.rel; path = $full; kind = $kind; reason = $reason; action = 'none' }
                $wantFix = ($kind -ne 'edited') -or $Force
                if ($e.admin -and -not $IsAdmin) {
                    # Program Files: never elevate on our own, just report and print the command
                    $code.needsAdmin += $e.rel
                    if ($kind -eq 'edited') { $script:adminNeedsForce = $true }
                    if ($Repair) { $item.action = 'needs-admin' }
                    $code.problems += $item
                    continue
                }
                if ($Repair -and $wantFix) {
                    if (-not $good) { $item.action = 'cannot-fix: no good copy in any snapshot' }
                    else {
                        try {
                            if ($exists) {
                                $keepCopy = Join-Path $replacedRoot ($e.group + '\' + $e.rel)
                                $kd = Split-Path $keepCopy -Parent
                                if (-not (Test-Path -LiteralPath $kd)) { New-Item -ItemType Directory -Path $kd -Force | Out-Null }
                                Copy-Item -LiteralPath $full -Destination $keepCopy -Force
                            }
                            Copy-HGFileAtomic $good $full
                            if ((Get-HGHash $full) -eq $e.sha256) { $item.action = 'restored' } else { $item.action = 'restore-failed: copy did not verify' }
                        } catch { $item.action = 'restore-failed: ' + $_.Exception.Message }
                    }
                } elseif ($Repair -and -not $wantFix) {
                    $item.action = 'kept (use -Force to restore, or Update-Snapshot.ps1 to accept)'
                }
                $code.problems += $item
            }
            # code files that appeared after the snapshot (informational)
            if (-not $AdminOnly) {
                foreach ($f in (Get-HGCodeFiles $P)) {
                    if (-not $known.ContainsKey(($f.group + '|' + $f.rel).ToLowerInvariant())) { $code.newFiles += ($f.group + ': ' + $f.rel) }
                }
            }
            if ($code.needsAdmin.Count -gt 0) {
                $self = Join-Path $PSScriptRoot 'Test-Integrity.ps1'
                $extra = $(if ($script:adminNeedsForce) { ' -Force' } else { '' })
                # no ready-made elevated command any more (security review 3): a -File line over a user-writable script is exactly what must not be offered. Admin repairs go through the installer.
                $code.adminCommand = $null
            }
            $open = @($code.problems | Where-Object { $_.action -ne 'restored' })
            $code.status = $(if ($code.problems.Count -eq 0) { 'clean' } elseif ($open.Count -eq 0) { 'repaired' } else { 'problems' })

            # tidy: DLLs renamed aside while in use can be deleted once they are no longer loaded
            foreach ($rt in @($P.AppRoot, $P.GameModeDir)) {
                if (Test-Path -LiteralPath $rt) {
                    Get-ChildItem -LiteralPath $rt -Recurse -File -Force -Filter '*.integrity-old-*' -ErrorAction SilentlyContinue |
                        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
                }
            }
            if (Test-Path -LiteralPath $P.ReplacedDir) {
                Get-ChildItem -LiteralPath $P.ReplacedDir -Directory -Force | Sort-Object Name -Descending | Select-Object -Skip 10 |
                    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
            }
        }
    }

    # ================================================================ DATA JSON
    if (-not $SkipData) {
        $data.status = 'clean'
        foreach ($d in (Get-HGDataFiles $P)) {
            $data.checked++
            $t = Test-HGJsonFile $d.path
            $row = [ordered]@{ id = $d.id; path = $d.path; status = 'ok'; reason = ''; action = 'none'; badCopy = $null }
            if ($t.ok) { $data.files += $row; continue }
            if ($t.missing) { $row.status = 'missing'; $row.reason = 'not created yet (fine)'; $data.files += $row; continue }
            $row.status = 'bad'; $row.reason = $t.reason
            if ($Repair) {
                try {
                    $badCopy = $d.path + '.bad-' + $Stamp
                    Copy-Item -LiteralPath $d.path -Destination $badCopy -Force
                    $row.badCopy = $badCopy
                    Limit-HGSiblings $d.path '.bad-' 5
                    $bak = $d.path + '.bak'
                    if ((Test-Path -LiteralPath $bak) -and (Test-HGJsonFile $bak).ok) {
                        Write-HGFileAtomic $d.path ([IO.File]::ReadAllBytes($bak))
                        $row.action = 'restored-from-backup'
                    } elseif ($null -ne $d.default) {
                        Write-HGTextAtomic $d.path $d.default
                        $row.action = 'reset-to-defaults (' + $d.note + ')'
                    } else {
                        Remove-HGToBin $d.path
                        $row.action = 'moved-aside (' + $d.note + ')'
                    }
                    $row.status = 'fixed'
                } catch { $row.action = 'fix-failed: ' + $_.Exception.Message }
            }
            $data.files += $row
        }
        $badLeft = @($data.files | Where-Object { $_.status -eq 'bad' })
        $fixed = @($data.files | Where-Object { $_.status -eq 'fixed' })
        $data.status = $(if ($badLeft.Count) { 'problems' } elseif ($fixed.Count) { 'repaired' } else { 'clean' })
    }

    # ================================================================ CSV history
    if (-not $SkipCsv) {
        $csv.status = 'clean'
        $hist = Join-Path $P.AppDir 'telemetry\history'
        $stateCols = $null
        try { $st = [IO.File]::ReadAllText((Join-Path $P.AppDir 'telemetry\state.json')) | ConvertFrom-Json; if ($st.csvColumns) { $stateCols = @($st.csvColumns) } } catch { }
        if (Test-Path -LiteralPath $hist) {
            foreach ($f in (Get-ChildItem -LiteralPath $hist -File -Force -Filter '*.csv')) {
                $csv.checked++
                $row = [ordered]@{ file = $f.Name; status = 'ok'; reason = ''; action = 'none'; badCopy = $null }
                $isSummary = ($f.Name -eq 'daily-summary.csv')
                $firstCol = $(if ($isSummary) { 'date' } else { 'timestamp' })
                $rowRx = $(if ($isSummary) { '^\d{4}-\d\d-\d\d$' } else { '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d' })
                try {
                    $fs = [IO.File]::Open($f.FullName, 'Open', 'Read', 'ReadWrite')
                    try { $bytes = New-Object byte[] $fs.Length; $n = 0; while ($n -lt $bytes.Length) { $k = $fs.Read($bytes, $n, $bytes.Length - $n); if ($k -le 0) { break }; $n += $k } } finally { $fs.Dispose() }
                    if ($bytes.Length -eq 0) { $row.status = 'ok'; $row.reason = 'empty'; $csv.files += $row; continue }
                    # header
                    $nl = [Array]::IndexOf($bytes, [byte]10)
                    $hdrEnd = $(if ($nl -lt 0) { $bytes.Length } else { $nl })
                    $header = [Text.Encoding]::UTF8.GetString($bytes, 0, $hdrEnd).TrimEnd("`r").TrimStart([char]0xFEFF)
                    $hcols = $header.Split(',')
                    $headerOk = ($hcols[0] -eq $firstCol) -and ($hcols.Count -ge 2) -and ($header -match '^[A-Za-z0-9_.,-]+$') -and ($header.IndexOf([char]0) -lt 0)
                    if (-not $headerOk) {
                        $row.status = 'bad'; $row.reason = 'header line is damaged'
                        # day files: rebuild the header from state.json when the data rows match it
                        if ($Repair -and -not $isSummary -and $stateCols -and $nl -ge 0) {
                            $want = 'timestamp,' + ($stateCols -join ',')
                            $rest = [Text.Encoding]::UTF8.GetString($bytes, $nl + 1, $bytes.Length - $nl - 1)
                            $first = ($rest -split "`n" | Where-Object { $_.Trim() } | Select-Object -First 1)
                            if ($first -and ($first.TrimEnd("`r").Split(',').Count -eq ($stateCols.Count + 1))) {
                                $bad = $f.FullName + '.bad-' + $Stamp
                                Copy-Item -LiteralPath $f.FullName -Destination $bad -Force
                                $newBytes = [byte[]]((New-Object Text.UTF8Encoding($false)).GetBytes($want + "`r`n") + $bytes[($nl + 1)..($bytes.Length - 1)])
                                Write-HGFileAtomic $f.FullName $newBytes
                                $row.status = 'fixed'; $row.action = 'header rebuilt from state.json'; $row.badCopy = $bad
                            } else { $row.action = 'left alone: header cannot be rebuilt safely' }
                        }
                        $csv.files += $row; continue
                    }
                    # last line: strip trailing zero bytes / newlines and look at the final row
                    $end = $bytes.Length
                    $hadZeros = $false
                    while ($end -gt 0 -and ($bytes[$end - 1] -eq 0 -or $bytes[$end - 1] -eq 10 -or $bytes[$end - 1] -eq 13 -or $bytes[$end - 1] -eq 32)) { if ($bytes[$end - 1] -eq 0) { $hadZeros = $true }; $end-- }
                    if ($end -le $hdrEnd) { $csv.files += $row; continue }    # header only
                    $lastStart = [Array]::LastIndexOf($bytes, [byte]10, $end - 1) + 1
                    $lastLine = [Text.Encoding]::UTF8.GetString($bytes, $lastStart, $end - $lastStart)
                    $fields = $lastLine.Split(',')
                    $lineOk = (-not $hadZeros) -and ($lastLine.IndexOf([char]0) -lt 0) -and ($fields.Count -eq $hcols.Count) -and ($fields[0] -match $rowRx)
                    if ($lineOk) { $csv.files += $row; continue }
                    $row.status = 'bad'
                    $row.reason = $(if ($hadZeros -or $lastLine.IndexOf([char]0) -ge 0) { 'last line has zero bytes (power cut while writing)' } else { 'last line is incomplete (' + $fields.Count + ' of ' + $hcols.Count + ' columns)' })
                    if ($Repair) {
                        # cut it off in place, holding the file exclusively for a moment (the collector retries its append)
                        $fs = $null
                        try { $fs = [IO.File]::Open($f.FullName, 'Open', 'ReadWrite', 'None') } catch { $row.action = 'busy, will retry next run' }
                        if ($fs) {
                            try {
                                if ($fs.Length -ne $bytes.Length) { $row.action = 'file changed while checking, will retry next run' }
                                else {
                                    $cut = $lastStart
                                    $tail = New-Object byte[] ($bytes.Length - $cut)
                                    [Array]::Copy($bytes, $cut, $tail, 0, $tail.Length)
                                    $bad = $f.FullName + '.bad-' + $Stamp
                                    [IO.File]::WriteAllBytes($bad, $tail)
                                    $fs.SetLength($cut); $fs.Flush($true)
                                    $row.status = 'fixed'; $row.action = 'damaged last line moved out'; $row.badCopy = $bad
                                }
                            } finally { $fs.Dispose() }
                        }
                    }
                } catch { $row.status = 'bad'; $row.reason = 'cannot be read: ' + $_.Exception.Message }
                $csv.files += $row
            }
        }
        $badLeft = @($csv.files | Where-Object { $_.status -eq 'bad' })
        $fixed = @($csv.files | Where-Object { $_.status -eq 'fixed' })
        $csv.status = $(if ($badLeft.Count) { 'problems' } elseif ($fixed.Count) { 'repaired' } else { 'clean' })
    }
} catch {
    $errors += ('Unexpected error: ' + $_.Exception.Message)
} finally { Exit-HGIntegrityLock $lock }

# ================================================================ result
$statuses = @($code.status, $data.status, $csv.status)
$problems = ($statuses -contains 'problems') -or ($statuses -contains 'no-baseline') -or ($errors.Count -gt 0)
$edited = @($code.problems | Where-Object { $_.kind -eq 'edited' -and $_.action -ne 'restored' })
$overall = $(if ($problems) { 'problems' } elseif ($statuses -contains 'repaired') { 'repaired' } else { 'clean' })
# code that was deliberately edited (healthy, newer) is a note, not a failure
if ($overall -eq 'problems' -and -not $errors.Count -and $code.status -eq 'problems' -and $data.status -ne 'problems' -and $csv.status -ne 'problems') {
    $openCode = @($code.problems | Where-Object { $_.action -ne 'restored' -and $_.kind -ne 'edited' })
    if ($openCode.Count -eq 0 -and $code.needsAdmin.Count -eq 0) { $overall = 'clean-with-edits' }
}

$lines = New-Object System.Collections.Generic.List[string]
$head = switch ($overall) {
    'clean'            { "Everything looks healthy." }
    'clean-with-edits' { "Everything looks healthy. Some code was changed on purpose since the last snapshot." }
    'repaired'         { "Some files were damaged and have been fixed." }
    default            { "Some problems need attention." }
}
$lines.Add("PC Manager integrity check: " + $head)
if ($code.status -ne 'skipped') {
    $lines.Add("Code: " + $code.status + " (" + $code.checked + " files checked against snapshot " + $code.snapshot + ")")
    foreach ($p in $code.problems) { $lines.Add("  " + $p.group + ': ' + $p.file + ' - ' + $p.kind + ': ' + $p.reason + $(if ($p.action -ne 'none') { ' => ' + $p.action } else { '' })) }
    if ($code.newFiles.Count) { $lines.Add("  New code files not in the snapshot: " + $code.newFiles.Count + " (run Update-Snapshot.ps1 to include them)") }
    if ($code.needsAdmin.Count) {
        $lines.Add("  Program Files code differs and needs admin to fix. Nothing was elevated. Run the PC Manager installer again to put the checked copy back.")
        $lines.Add("  If the change was a deliberate sensor update, run Update-Snapshot.ps1 instead.")
    }
    if ($edited.Count -and -not $Force) { $lines.Add("  Edited files are kept. To accept them run Update-Snapshot.ps1; to undo them run Test-Integrity.ps1 -Repair -Force.") }
}
if ($data.status -ne 'skipped') {
    $lines.Add("Data: " + $data.status + " (" + $data.checked + " files)")
    foreach ($d in ($data.files | Where-Object { $_.status -ne 'ok' -and $_.status -ne 'missing' })) { $lines.Add("  " + $d.id + ': ' + $d.reason + $(if ($d.action -ne 'none') { ' => ' + $d.action } else { '' })) }
}
if ($csv.status -ne 'skipped') {
    $lines.Add("History CSV: " + $csv.status + " (" + $csv.checked + " files)")
    foreach ($c in ($csv.files | Where-Object { $_.status -ne 'ok' })) { $lines.Add("  " + $c.file + ': ' + $c.reason + $(if ($c.action -ne 'none') { ' => ' + $c.action } else { '' })) }
}
foreach ($e in $errors) { $lines.Add($e) }

$result = [ordered]@{
    ok       = ($overall -ne 'problems')
    status   = $overall
    tool     = 'Test-Integrity'
    time     = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
    mode     = $(if ($Repair) { if ($Force) { 'repair-force' } else { 'repair' } } else { 'check' })
    admin    = $IsAdmin
    headline = $head
    summary  = ($lines -join "`n")
    code     = $code
    data     = $data
    csv      = $csv
    errors   = $errors
}
$jsonText = ConvertTo-HGJson $result
if (-not $NoResultFile -and -not $AdminOnly) { try { Write-HGTextAtomic $P.ResultPath $jsonText } catch { } }
if (-not $Json) { foreach ($l in $lines) { Write-Host $l }; Write-Host '' }
$jsonText
if ($overall -eq 'problems') { exit 1 } else { exit 0 }
