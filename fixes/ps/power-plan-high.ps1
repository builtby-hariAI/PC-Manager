# Built by Hari - MIT License
<#
.SYNOPSIS  Switches to the High performance power plan. Not admin. Supports -WhatIf. Saves the old plan to <BackupDir>\plan.txt.
.DESCRIPTION  Does nothing if High performance is already on, or if this PC does not have that plan. High performance uses more power.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir = (Join-Path $env:TEMP 'pcm-fix-backup'))
$Powercfg = "$([Environment]::GetFolderPath('System'))\powercfg.exe"
$high = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
$cur = ((& $Powercfg /getactivescheme) -replace '.*:\s*([0-9a-f-]{36}).*','$1').Trim()
if ($cur -eq $high) { Write-Host 'High performance is already on. Nothing to do.'; return }
if (-not (((& $Powercfg /list) -join ' ') -match $high)) { Write-Warning 'The High performance plan is not on this PC. Nothing was changed.'; return }
if ($PSCmdlet.ShouldProcess('Power plan', "Switch $cur -> High performance")) {
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    Set-Content -Path (Join-Path $BackupDir 'plan.txt') -Value $cur -Encoding ascii
    & $Powercfg /setactive $high
    Write-Host "Switched. Previous plan saved: $cur"
}
