# Built by Hari - MIT License
<#
.SYNOPSIS  Undoes a fix from its backup folder: imports every saved .reg and re-activates the saved power plan. Supports -WhatIf.
#>
[CmdletBinding(SupportsShouldProcess)]
param([Parameter(Mandatory)][string]$BackupDir)
foreach ($f in Get-ChildItem $BackupDir -Filter *.reg -ErrorAction SilentlyContinue) {
    if ($PSCmdlet.ShouldProcess($f.Name, 'reg import')) { reg import $f.FullName | Out-Null; Write-Host "RESTORED $($f.Name)" }
}
$plan = Join-Path $BackupDir 'plan.txt'
if (Test-Path $plan) {
    $g = (Get-Content $plan -Raw).Trim()
    if ($PSCmdlet.ShouldProcess($g, 'powercfg /setactive')) { powercfg /setactive $g; Write-Host "RESTORED power plan $g" }
}
