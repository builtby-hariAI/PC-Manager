# Built by Hari - MIT License
<#
.SYNOPSIS  Rebuilds the Windows Search index. Admin. Supports -WhatIf.
.DESCRIPTION  Stops WSearch, RENAMES the index folder to Windows.old-<stamp> (never deletes it), then starts WSearch so Windows builds a new index. The rename and undo steps are written to -BackupDir.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir = (Join-Path $env:TEMP 'pcm-fix-backup'),
      [string]$SearchDataDir = (Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Microsoft\Search\Data\Applications\Windows'))
. (Join-Path $PSScriptRoot '_common.ps1')
Assert-Admin
$oldLeaf = (Split-Path $SearchDataDir -Leaf) + '.old-' + (Get-Date -Format 'yyyyMMdd_HHmm')
$oldPath = Join-Path (Split-Path $SearchDataDir -Parent) $oldLeaf
try {
    if ($PSCmdlet.ShouldProcess('WSearch service', 'Stop')) { Stop-Service WSearch -Force }
    if (Test-Path -LiteralPath $SearchDataDir) {
        if ($PSCmdlet.ShouldProcess($SearchDataDir, "Rename to $oldLeaf")) {
            New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
            Set-Content -Path (Join-Path $BackupDir 'search-index-rebuild.txt') -Encoding ascii -Value @(
                "Renamed: $SearchDataDir -> $oldPath",
                'Undo: stop WSearch, delete the new Windows folder, rename the .old folder back to Windows, start WSearch.')
            Rename-Item -LiteralPath $SearchDataDir -NewName $oldLeaf -ErrorAction Stop
        }
    }
} finally {
    if ($PSCmdlet.ShouldProcess('WSearch service', 'Start')) { Start-Service WSearch; Write-Host 'Search index is rebuilding in the background.' }
}
