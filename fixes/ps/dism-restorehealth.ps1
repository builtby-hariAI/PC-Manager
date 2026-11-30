# Built by Hari - MIT License
<#
.SYNOPSIS  Repairs the Windows component store (DISM /RestoreHealth). Admin. Supports -WhatIf.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir)
if ($PSCmdlet.ShouldProcess('Windows component store', 'DISM /Online /Cleanup-Image /RestoreHealth')) {
    & "$env:WINDIR\System32\Dism.exe" /Online /Cleanup-Image /RestoreHealth
}
