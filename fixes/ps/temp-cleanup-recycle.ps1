# Built by Hari - MIT License
<#
.SYNOPSIS  Sends user temp files older than -Days to the Recycle Bin (never permanent delete). Not admin. Supports -WhatIf.
.DESCRIPTION  Writes the list of moved items to <BackupDir>\temp-cleanup-recycle.txt. Items in use are skipped.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir = (Join-Path $env:TEMP 'pcm-fix-backup'), [int]$Days = 7)
Add-Type -AssemblyName Microsoft.VisualBasic
$cut = (Get-Date).AddDays(-$Days)
$items = @(Get-ChildItem $env:TEMP -Force -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt $cut })
Write-Host "$($items.Count) item(s) older than $Days days in $env:TEMP"
$moved = @()
foreach ($i in $items) {
    if ($PSCmdlet.ShouldProcess($i.FullName, 'Send to Recycle Bin')) {
        try {
            if ($i.PSIsContainer) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($i.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin') }
            else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($i.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin') }
            $moved += $i.FullName
        } catch { Write-Host "SKIPPED (in use): $($i.Name)" }
    }
}
if ($moved.Count -gt 0) {
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    Set-Content -Path (Join-Path $BackupDir 'temp-cleanup-recycle.txt') -Encoding utf8 -Value (@('Sent to the Recycle Bin. Restore from there.') + $moved)
}
