# Built by Hari - MIT License
<#
.SYNOPSIS  Sends user temp files older than -Days to the Recycle Bin (never permanent delete). Not admin. Supports -WhatIf.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir, [int]$Days = 7)
Add-Type -AssemblyName Microsoft.VisualBasic
$cut = (Get-Date).AddDays(-$Days)
$items = @(Get-ChildItem $env:TEMP -Force -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt $cut })
Write-Host "$($items.Count) item(s) older than $Days days in $env:TEMP"
foreach ($i in $items) {
    if ($PSCmdlet.ShouldProcess($i.FullName, 'Send to Recycle Bin')) {
        try {
            if ($i.PSIsContainer) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($i.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin') }
            else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($i.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin') }
        } catch { Write-Host "SKIPPED (in use): $($i.Name)" }
    }
}
