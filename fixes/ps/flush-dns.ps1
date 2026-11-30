# Built by Hari - MIT License
<#
.SYNOPSIS  Clears the DNS cache. Not admin. Supports -WhatIf.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir)
if ($PSCmdlet.ShouldProcess('DNS cache', 'Clear')) { Clear-DnsClientCache; Write-Host 'DNS cache cleared.' }
