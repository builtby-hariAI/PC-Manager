# Built by Hari - MIT License
<#
.SYNOPSIS  Turns Game Bar background capture off. Not admin (HKCU). Supports -WhatIf. Keys exported to -BackupDir first.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir = (Join-Path $env:TEMP 'pcm-fix-backup'))
. (Join-Path $PSScriptRoot '_common.ps1')
Backup-RegKey 'HKCU\System\GameConfigStore' $BackupDir 'gameconfigstore'
Backup-RegKey 'HKCU\Software\Microsoft\Windows\CurrentVersion\GameDVR' $BackupDir 'gamedvr'
Set-RegDwordSafe 'HKCU:\System\GameConfigStore' 'GameDVR_Enabled' 0 $PSCmdlet
Set-RegDwordSafe 'HKCU:\Software\Microsoft\Windows\CurrentVersion\GameDVR' 'AppCaptureEnabled' 0 $PSCmdlet
