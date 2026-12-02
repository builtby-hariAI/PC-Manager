# Built by Hari - MIT License
<#
  Game Mode: the ONLY elevated step (pause / resume Windows Update, which writes HKLM).
  Never run by hand and never started from a user-writable path: electron/api/gm-elevate.js copies this file into an admin-only staging folder under
  Program Files\PCManager\.stage, checks the COPY against a SHA-256 baked into the app, and only then runs it elevated.
    -Action Pause   remember the CURRENT values in an ADMIN-OWNED file (Program Files\PCManager\gamemode\updates-previous.json), then pause for 12 hours
    -Action Resume  put those values back, read ONLY from that admin-owned file and only after validating every value; then delete the file
  This script takes no path, no value and no state from the user's profile. Exit code 0 = done.
#>
param([Parameter(Mandatory)][ValidateSet('Pause', 'Resume')][string]$Action)
$ErrorActionPreference = 'Stop'
$WuKey = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
$WuNames = 'PauseUpdatesExpiryTime', 'PauseFeatureUpdatesEndTime', 'PauseQualityUpdatesEndTime', 'PauseUpdatesStartTime'
$Trusted = @('S-1-5-32-544', 'S-1-5-18')
$IsoRx = '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,7})?Z$'

function Test-IsoTime($v) { return ($v -is [string]) -and ($v -match $IsoRx) }
function Get-OwnerSid([string]$Path) { (Get-Acl -LiteralPath $Path).GetOwner([System.Security.Principal.SecurityIdentifier]).Value }
function Test-AdminItem([string]$Path) {
    $i = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $false }
    return ($Trusted -contains (Get-OwnerSid $Path))
}
# values read back from the state file: only the four known names, each null or an ISO-8601 UTC time. Anything else is dropped (and then simply removed on resume).
function ConvertTo-CleanPrevious($raw) {
    $o = [ordered]@{}
    foreach ($n in $WuNames) { $v = $null; if ($raw -and $raw.PSObject.Properties[$n]) { $v = $raw.$n }; $o[$n] = $(if (Test-IsoTime $v) { $v } else { $null }) }
    return $o
}

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Write-Host 'needs admin'; exit 2 }
$pf = [IO.Path]::GetFullPath([Environment]::GetFolderPath('ProgramFiles')).TrimEnd('\')
$dir = Join-Path $pf 'PCManager\gamemode'
$file = Join-Path $dir 'updates-previous.json'
if (-not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir | Out-Null
    & "$([Environment]::GetFolderPath('System'))\icacls.exe" $dir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /C /Q | Out-Null
    & "$([Environment]::GetFolderPath('System'))\icacls.exe" $dir /setowner '*S-1-5-32-544' /C /Q | Out-Null
}
if (-not (Test-AdminItem $dir)) { Write-Host 'REFUSED: the Game Mode folder is not admin-owned'; exit 3 }

if ($Action -eq 'Pause') {
    if (-not (Test-Path -LiteralPath $file)) {   # the first saved values are the user's ORIGINAL ones: a second pause must never overwrite them with our own
        $prev = [ordered]@{}
        foreach ($n in $WuNames) { try { $prev[$n] = (Get-ItemProperty -LiteralPath $WuKey -Name $n -ErrorAction Stop).$n } catch { $prev[$n] = $null } }
        ConvertTo-Json -InputObject (ConvertTo-CleanPrevious ([pscustomobject]$prev)) | Set-Content -LiteralPath $file -Encoding UTF8
    }
    if (-not (Test-AdminItem $file)) { Write-Host 'REFUSED: the saved values are not admin-owned'; exit 3 }
    if (-not (Test-Path -LiteralPath $WuKey)) { [void](New-Item -Path $WuKey -Force) }
    $now = (Get-Date).ToUniversalTime(); $end = $now.AddHours(12).ToString('yyyy-MM-ddTHH:mm:ssZ'); $start = $now.ToString('yyyy-MM-ddTHH:mm:ssZ')
    Set-ItemProperty -LiteralPath $WuKey -Name PauseUpdatesStartTime -Value $start
    foreach ($n in 'PauseUpdatesExpiryTime', 'PauseFeatureUpdatesEndTime', 'PauseQualityUpdatesEndTime') { Set-ItemProperty -LiteralPath $WuKey -Name $n -Value $end }
    Write-Host 'paused'; exit 0
}
# Resume
if (-not (Test-Path -LiteralPath $file)) { Write-Host 'nothing saved: nothing to put back'; exit 0 }
if (-not (Test-AdminItem $file)) { Write-Host 'REFUSED: the saved values are not admin-owned'; exit 3 }
$prev = ConvertTo-CleanPrevious (Get-Content -LiteralPath $file -Raw | ConvertFrom-Json)
foreach ($n in $WuNames) {
    if ($null -eq $prev[$n]) { Remove-ItemProperty -LiteralPath $WuKey -Name $n -ErrorAction SilentlyContinue } else { Set-ItemProperty -LiteralPath $WuKey -Name $n -Value $prev[$n] }
}
Remove-Item -LiteralPath $file -Force
Write-Host 'resumed'; exit 0
