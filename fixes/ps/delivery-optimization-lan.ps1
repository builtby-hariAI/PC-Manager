# Built by Hari - MIT License
<#
.SYNOPSIS  Limits Windows Update peer sharing to your local network. Admin (HKLM policy). Supports -WhatIf.
.DESCRIPTION  The policy key is exported to -BackupDir first (or noted as absent). Settings then shows the option as managed by your organization.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir = (Join-Path $env:TEMP 'pcm-fix-backup'))
. (Join-Path $PSScriptRoot '_common.ps1')
Assert-Admin
Backup-RegKey 'HKLM\SOFTWARE\Policies\Microsoft\Windows\DeliveryOptimization' $BackupDir 'deliveryoptimization'
Set-RegDwordSafe 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\DeliveryOptimization' 'DODownloadMode' 1 $PSCmdlet
