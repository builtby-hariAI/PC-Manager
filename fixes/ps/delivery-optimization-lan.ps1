# Built by Hari - MIT License
<#
.SYNOPSIS  Limits Windows Update peer sharing to your local network. Admin (HKLM policy). Supports -WhatIf.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir = (Join-Path $env:TEMP 'pcm-fix-backup'))
. (Join-Path $PSScriptRoot '_common.ps1')
Backup-RegKey 'HKLM\SOFTWARE\Policies\Microsoft\Windows\DeliveryOptimization' $BackupDir 'deliveryoptimization'
Set-RegDwordSafe 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\DeliveryOptimization' 'DODownloadMode' 1 $PSCmdlet
