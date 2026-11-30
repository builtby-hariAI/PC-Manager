# Built by Hari - MIT License
<#
.SYNOPSIS  Turns web (Bing) results in Start menu search off. Not admin (HKCU). Supports -WhatIf.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir = (Join-Path $env:TEMP 'pcm-fix-backup'))
. (Join-Path $PSScriptRoot '_common.ps1')
Backup-RegKey 'HKCU\Software\Microsoft\Windows\CurrentVersion\Search' $BackupDir 'search-hkcu'
Set-RegDwordSafe 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Search' 'BingSearchEnabled' 0 $PSCmdlet
