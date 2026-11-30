# Built by Hari - MIT License
<#
.SYNOPSIS  System File Checker (sfc /scannow). Admin. Supports -WhatIf (prints the command only).
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir)
if ($PSCmdlet.ShouldProcess('Windows system files', 'sfc /scannow')) { & "$env:WINDIR\System32\sfc.exe" /scannow }
