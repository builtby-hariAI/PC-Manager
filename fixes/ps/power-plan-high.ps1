# Built by Hari - MIT License
<#
.SYNOPSIS  Switches to the High performance power plan. Not admin. Supports -WhatIf. Saves the old plan to <BackupDir>\plan.txt.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir = (Join-Path $env:TEMP 'pcm-fix-backup'))
$high = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
$cur = ((powercfg /getactivescheme) -replace '.*:\s*([0-9a-f-]{36}).*','$1').Trim()
if ($PSCmdlet.ShouldProcess('Power plan', "Switch $cur -> High performance")) {
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    Set-Content -Path (Join-Path $BackupDir 'plan.txt') -Value $cur -Encoding ascii
    powercfg /setactive $high
    Write-Host "Switched. Previous plan saved: $cur"
}
