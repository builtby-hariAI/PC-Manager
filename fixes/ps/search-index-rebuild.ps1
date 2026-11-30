# Built by Hari - MIT License
<#
.SYNOPSIS  Rebuilds the Windows Search index. Admin. Supports -WhatIf. The index rebuilds itself; nothing to restore.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir)
$dir = Join-Path $env:ProgramData 'Microsoft\Search\Data\Applications\Windows'
if ($PSCmdlet.ShouldProcess('WSearch service', 'Stop')) { Stop-Service WSearch -Force }
if ($PSCmdlet.ShouldProcess($dir, 'Delete index files (Windows.edb and related)')) {
    Get-ChildItem $dir -Include *.edb,*.log,*.jrs,*.chk -Recurse -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
}
if ($PSCmdlet.ShouldProcess('WSearch service', 'Start')) { Start-Service WSearch; Write-Host 'Search index is rebuilding.' }
