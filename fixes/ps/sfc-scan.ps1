# Built by Hari - MIT License
<#
.SYNOPSIS  System File Checker (sfc /scannow). Admin. Supports -WhatIf (prints the command only).
.DESCRIPTION  Windows replaces only the system files it finds damaged, so there is nothing to back up or undo.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir)
. (Join-Path $PSScriptRoot '_common.ps1')
Assert-Admin
if ($PSCmdlet.ShouldProcess('Windows system files', 'sfc /scannow')) { & "$([Environment]::GetFolderPath('System'))\sfc.exe" /scannow }
