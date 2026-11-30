# Built by Hari - MIT License
<#
.SYNOPSIS  Resets a stuck Windows Update. Admin. Supports -WhatIf.
.DESCRIPTION  Stops the update services, RENAMES (never deletes) SoftwareDistribution and catroot2 to *.old-<stamp>, restarts the services.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir)
$svc = 'wuauserv','bits','cryptSvc'
$stamp = Get-Date -Format 'yyyyMMdd_HHmm'
foreach ($s in $svc) { if ($PSCmdlet.ShouldProcess($s, 'Stop service')) { Stop-Service $s -Force -ErrorAction SilentlyContinue } }
foreach ($p in "$env:WINDIR\SoftwareDistribution", "$env:WINDIR\System32\catroot2") {
    if ($PSCmdlet.ShouldProcess($p, "Rename to $(Split-Path $p -Leaf).old-$stamp")) { Rename-Item $p "$(Split-Path $p -Leaf).old-$stamp" -ErrorAction Continue }
}
foreach ($s in $svc) { if ($PSCmdlet.ShouldProcess($s, 'Start service')) { Start-Service $s -ErrorAction SilentlyContinue } }
