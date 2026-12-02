# Built by Hari - MIT License
<#
.SYNOPSIS  Repairs the Windows component store (DISM /RestoreHealth). Admin. Supports -WhatIf.
.DESCRIPTION  Only damaged components are replaced, so there is nothing to back up or undo. Needs internet.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir)
. (Join-Path $PSScriptRoot '_common.ps1')
Assert-Admin
if ($PSCmdlet.ShouldProcess('Windows component store', 'DISM /Online /Cleanup-Image /RestoreHealth')) {
    & "$([Environment]::GetFolderPath('System'))\Dism.exe" /Online /Cleanup-Image /RestoreHealth
}
