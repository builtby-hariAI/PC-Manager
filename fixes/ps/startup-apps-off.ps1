# Built by Hari - MIT License
<#
.SYNOPSIS  Turns launcher apps off at startup (keeps them installed). Not admin. Supports -WhatIf.
.DESCRIPTION  Sets the HKCU StartupApproved flag only; Run values are never deleted. The Run and StartupApproved keys are exported to -BackupDir first.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir = (Join-Path $env:TEMP 'pcm-fix-backup'),
      [string]$Pattern = 'GHUB|LGHUB|Logitech|Medal|Overwolf|Battle\.?net|Riot|Epic')
. (Join-Path $PSScriptRoot '_common.ps1')
$run  = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$appr = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
if (-not (Test-Path $run)) { Write-Host 'No startup entries; nothing to do.'; return }
$vals = @((Get-ItemProperty $run).PSObject.Properties | Where-Object { $_.Name -notmatch '^PS' -and $_.Name -match $Pattern })
if ($vals.Count -eq 0) { Write-Host 'No matching startup entries.'; return }
Backup-RegKey 'HKCU\Software\Microsoft\Windows\CurrentVersion\Run' $BackupDir 'hkcu-run'
Backup-RegKey 'HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' $BackupDir 'startupapproved-run'
$off = [byte[]](3,0,0,0,0,0,0,0,0,0,0,0)
foreach ($v in $vals) {
    if ($PSCmdlet.ShouldProcess($v.Name, 'Turn startup off')) {
        Save-RegValue $appr $v.Name $BackupDir
        if (-not (Test-Path $appr)) { New-Item -Path $appr -Force | Out-Null }
        New-ItemProperty -Path $appr -Name $v.Name -Value $off -PropertyType Binary -Force | Out-Null
        Write-Host "OFF: $($v.Name)"
    }
}
