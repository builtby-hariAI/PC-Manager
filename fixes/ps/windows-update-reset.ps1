# Built by Hari - MIT License
<#
.SYNOPSIS  Resets a stuck Windows Update. Admin. Supports -WhatIf.
.DESCRIPTION  Stops the update services, RENAMES (never deletes) SoftwareDistribution and catroot2 to *.old-<stamp>, restarts the services. The planned renames are written to -BackupDir first.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir = (Join-Path $env:TEMP 'pcm-fix-backup'))
. (Join-Path $PSScriptRoot '_common.ps1')
Assert-Admin
$svc = 'wuauserv','bits','cryptSvc'
$stamp = Get-Date -Format 'yyyyMMdd_HHmm'
$folders = "$([Environment]::GetFolderPath('Windows'))\SoftwareDistribution", "$([Environment]::GetFolderPath('System'))\catroot2"
$plan = @($folders | ForEach-Object { "$_ -> $(Split-Path $_ -Leaf).old-$stamp" })
if ($PSCmdlet.ShouldProcess($BackupDir, 'Write the rename list')) {
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    Set-Content -Path (Join-Path $BackupDir 'windows-update-reset.txt') -Encoding ascii -Value (@('Renamed by this fix. Undo: stop the services, rename them back, start the services.') + $plan)
}
try {
    foreach ($s in $svc) { if ($PSCmdlet.ShouldProcess($s, 'Stop service')) { Stop-Service $s -Force -ErrorAction SilentlyContinue } }
    foreach ($p in $folders) {
        if ($PSCmdlet.ShouldProcess($p, "Rename to $(Split-Path $p -Leaf).old-$stamp")) { Rename-Item $p "$(Split-Path $p -Leaf).old-$stamp" -ErrorAction Continue }
    }
} finally {
    foreach ($s in $svc) { if ($PSCmdlet.ShouldProcess($s, 'Start service')) { Start-Service $s -ErrorAction SilentlyContinue } }
}
