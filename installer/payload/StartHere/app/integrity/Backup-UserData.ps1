<#
Backup-UserData.ps1 - keeps good copies of PC Manager user data.

  1. For every user data JSON that parses, writes <name>.bak next to it (atomic, skipped when unchanged).
     A file that does not parse is NOT backed up, so a broken file never overwrites a good .bak.
  2. Zips app settings, sensor settings, records, sessions, crashes\index and Game Mode config into
     app\integrity\backups\userdata-<yyyy-MM-dd>.zip (one per day, newest 14 kept).
     Again only files that parse go into the zip.

  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<this file>" [-Json]
  Exit codes: 0 done, 1 something could not be saved, 3 another integrity run is busy.
#>
[CmdletBinding()]
param(
    [switch]$Json,
    [int]$Keep = 14,
    [string]$AppRoot, [string]$GameModeDir, [string]$IntegrityDir
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'IntegrityCommon.ps1')
$P = Get-HGIntegrityPaths -AppRoot $AppRoot -GameModeDir $GameModeDir -IntegrityDir $IntegrityDir

$lock = Enter-HGIntegrityLock 60000
if (-not $lock) {
    $r = [ordered]@{ ok = $false; tool = 'Backup-UserData'; error = 'Another integrity check is running. Try again in a minute.' }
    if (-not $Json) { Write-Host $r.error }
    ConvertTo-HGJson $r; exit 3
}
$baks = @(); $zipInfo = $null; $errors = @()
try {
    $data = Get-HGDataFiles $P
    # ---------------------------------------------------------- .bak copies
    foreach ($d in $data) {
        $row = [ordered]@{ id = $d.id; status = 'skipped'; reason = '' }
        $t = Test-HGJsonFile $d.path
        if ($t.missing) { $row.reason = 'not created yet' }
        elseif (-not $t.ok) { $row.status = 'not-backed-up'; $row.reason = 'current file is damaged (' + $t.reason + '); the old .bak was kept' }
        else {
            try {
                $bytes = [IO.File]::ReadAllBytes($d.path)
                $bak = $d.path + '.bak'
                if ((Test-Path -LiteralPath $bak) -and ((Get-HGHash $bak) -eq (Get-HGHash $d.path))) { $row.status = 'unchanged' }
                else {
                    # re-check the bytes we actually copy (the app may have rewritten the file in between)
                    if ((Test-HGJsonBytes $bytes).ok) { Write-HGFileAtomic $bak $bytes; $row.status = 'saved' }
                    else { $row.status = 'not-backed-up'; $row.reason = 'file changed while reading' }
                }
            } catch { $row.status = 'failed'; $row.reason = $_.Exception.Message; $errors += ($d.id + ': ' + $_.Exception.Message) }
        }
        $baks += $row
    }

    # ---------------------------------------------------------- daily zip
    Add-Type -AssemblyName System.IO.Compression -ErrorAction Stop
    Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction Stop
    if (-not (Test-Path -LiteralPath $P.BackupDir)) { New-Item -ItemType Directory -Path $P.BackupDir -Force | Out-Null }
    $zipPath = Join-Path $P.BackupDir ('userdata-' + (Get-Date -Format 'yyyy-MM-dd') + '.zip')
    $tmp = $zipPath + '.tmp'
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force }
    $added = @(); $left = @()
    $zs = [IO.File]::Open($tmp, 'CreateNew', 'ReadWrite', 'None')
    try {
        $za = New-Object IO.Compression.ZipArchive($zs, [IO.Compression.ZipArchiveMode]::Create, $true)
        try {
            foreach ($d in ($data | Where-Object { $_.zip })) {
                if (-not (Test-Path -LiteralPath $d.path)) { $left += ($d.zip + ' (not created yet)'); continue }
                $bytes = [IO.File]::ReadAllBytes($d.path)
                if (-not (Test-HGJsonBytes $bytes).ok) { $left += ($d.zip + ' (damaged, skipped)'); continue }
                $en = $za.CreateEntry($d.zip, [IO.Compression.CompressionLevel]::Optimal)
                $en.LastWriteTime = (Get-Item -LiteralPath $d.path -Force).LastWriteTime
                $es = $en.Open(); try { $es.Write($bytes, 0, $bytes.Length) } finally { $es.Dispose() }
                $added += $d.zip
            }
            $info = [ordered]@{ created = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz'); computer = $env:COMPUTERNAME; files = $added }
            $ib = (New-Object Text.UTF8Encoding($false)).GetBytes((ConvertTo-HGJson $info))
            $en = $za.CreateEntry('backup-info.json'); $es = $en.Open(); try { $es.Write($ib, 0, $ib.Length) } finally { $es.Dispose() }
        } finally { $za.Dispose() }
        $zs.Flush($true)
    } finally { $zs.Dispose() }
    # verify, then swap in
    $chk = [IO.Compression.ZipFile]::OpenRead($tmp); try { $n = $chk.Entries.Count } finally { $chk.Dispose() }
    if ($n -ne ($added.Count + 1)) { throw "zip check failed ($n entries)" }
    if (Test-Path -LiteralPath $zipPath) { [IO.File]::Replace($tmp, $zipPath, [NullString]::Value, $true) } else { [IO.File]::Move($tmp, $zipPath) }
    $removed = @()
    Get-ChildItem -LiteralPath $P.BackupDir -File -Force -Filter 'userdata-*.zip' | Sort-Object Name -Descending | Select-Object -Skip ([Math]::Max(1, $Keep)) |
        Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
        ForEach-Object {
            # old backups go to the Recycle Bin, never a permanent delete; a failure must never stop the backup
            try {
                Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction Stop
                [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($_.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin'); $removed += $_.Name
            } catch { }
        }
    $zipInfo = [ordered]@{ path = $zipPath; files = $added; skipped = $left; bytes = (Get-Item -LiteralPath $zipPath).Length; removedOld = $removed;
                          kept = @(Get-ChildItem -LiteralPath $P.BackupDir -File -Filter 'userdata-*.zip' | Sort-Object Name -Descending | ForEach-Object Name) }
} catch {
    $errors += ('Unexpected error: ' + $_.Exception.Message)
} finally { Exit-HGIntegrityLock $lock }

$r = [ordered]@{
    ok = ($errors.Count -eq 0); tool = 'Backup-UserData'; time = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
    bak = $baks; zip = $zipInfo; errors = $errors
}
$jt = ConvertTo-HGJson $r
try { Write-HGTextAtomic (Join-Path $P.IntegrityDir 'last-backup.json') $jt } catch { }
if (-not $Json) {
    $saved = @($baks | Where-Object { $_.status -eq 'saved' }).Count
    $same = @($baks | Where-Object { $_.status -eq 'unchanged' }).Count
    Write-Host ("Backups: " + $saved + " .bak files updated, " + $same + " unchanged.")
    foreach ($b in ($baks | Where-Object { $_.status -eq 'not-backed-up' -or $_.status -eq 'failed' })) { Write-Host ("  " + $b.id + ': ' + $b.reason) }
    if ($zipInfo) { Write-Host ("Daily zip: " + $zipInfo.path + " (" + $zipInfo.files.Count + " files, " + $zipInfo.kept.Count + " zips kept)") }
    foreach ($e in $errors) { Write-Host $e }
    Write-Host ''
}
$jt
if ($errors.Count) { exit 1 } else { exit 0 }
