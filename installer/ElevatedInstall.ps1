# Built by Hari - MIT License
<#
.SYNOPSIS  The ELEVATED half of Install-PCManager.ps1. Never run directly: Install-PCManager.ps1 starts it through a bootstrap that
           (1) copies it and the telemetry code into a fresh ADMIN-ONLY staging folder under Program Files, (2) hashes the COPIES against
           SHA-256 values embedded in the installer, and only then (3) runs this staged copy. Nothing in %TEMP% or any user-writable
           folder is trusted at this point, and there is no plan file: everything arrives as the validated parameters below.
#>
param(
    [Parameter(Mandatory)][string]$Stage, [Parameter(Mandatory)][string]$User, [Parameter(Mandatory)][string]$AppName,
    [Parameter(Mandatory)][string]$DataDir, [Parameter(Mandatory)][string]$BackupDir, [Parameter(Mandatory)][string]$LogPath,
    [string]$Pwsh
)
$ErrorActionPreference = 'Stop'
$LegacyTaskNames    = @('HarisGift-Sensors', 'HarisGift-Helper', 'PCManager-Helper')
$LegacyProgramFiles = 'C:\Program Files\HarisGift'

# ---- parameter validation: anything outside these shapes aborts before a single change is made ----
function Fail([string]$m) { Write-Host "REFUSED: $m"; exit 3 }
$pf = [IO.Path]::GetFullPath($env:ProgramFiles).TrimEnd('\')
$stageRoot = Join-Path $pf 'PCManager\.stage'
if (-not ([IO.Path]::GetFullPath($Stage)).StartsWith($stageRoot + '\', [StringComparison]::OrdinalIgnoreCase)) { Fail 'stage folder is not under Program Files\PCManager\.stage' }
if ($AppName -notmatch "^[A-Za-z0-9 '-]{1,40}$") { Fail 'app name' }
if ($User -notmatch '^[A-Za-z0-9._ \\@-]{1,100}$') { Fail 'user name' }
try { [void](New-Object System.Security.Principal.NTAccount($User)).Translate([System.Security.Principal.SecurityIdentifier]) } catch { Fail "unknown user $User" }
$prof = [IO.Path]::GetFullPath([Environment]::GetFolderPath('UserProfile')).TrimEnd('\')
foreach ($pair in @(@('BackupDir', $BackupDir), @('LogPath', $LogPath))) {
    if (-not ([IO.Path]::GetFullPath($pair[1])).StartsWith($prof + '\', [StringComparison]::OrdinalIgnoreCase)) { Fail "$($pair[0]) is outside the user profile" }
}
# The sensor collector runs ELEVATED and writes live.json/history here, so its data folder must not be user-writable: it is created by this script under
# ProgramData\PCManager (Administrators/SYSTEM full, Users read only). The app reads it; nothing the user controls is written through.
$pd = [IO.Path]::GetFullPath($env:ProgramData).TrimEnd('\')
if (-not ([IO.Path]::GetFullPath($DataDir)).StartsWith($pd + '\PCManager\', [StringComparison]::OrdinalIgnoreCase)) { Fail 'DataDir must be under ProgramData\PCManager' }
if ($Pwsh) {   # an ABSOLUTE binary in an admin-only folder (Program Files) - never a PATH lookup, never a user-writable copy
    $full = [IO.Path]::GetFullPath($Pwsh)
    if (-not $full.StartsWith($pf + '\', [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $full -PathType Leaf) -or ((Split-Path $full -Leaf) -ne 'pwsh.exe')) { Fail 'pwsh.exe must be an existing file under Program Files' }
    $Pwsh = $full
}

# An admin write into a user-controlled folder must not be redirected by a junction/symlink planted in ANY component of the path (not only the leaf).
function Test-LinkInChain([string]$Path) {
    $x = [IO.Path]::GetFullPath($Path)
    while ($x) {
        if ((Test-Path -LiteralPath $x) -and ((Get-Item -LiteralPath $x -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $x }
        $up = Split-Path -Parent $x
        if (-not $up -or $up -eq $x) { break }
        $x = $up
    }
    return $null
}
foreach ($pair in @(@('DataDir', $DataDir), @('BackupDir', $BackupDir), @('LogPath', $LogPath), @('LogDir', (Split-Path $LogPath)))) {
    $hit = Test-LinkInChain $pair[1]
    if ($hit) { Fail "$($pair[0]) goes through a link: $hit" }
}
$p = [pscustomobject]@{ User = $User; AppName = $AppName; DataDir = $DataDir; BackupDir = $BackupDir; LogPath = $LogPath; Pwsh = $Pwsh; TelemetrySrc = (Join-Path $Stage 'telemetry') }
$log = $p.LogPath
function L([string]$m) { $l = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m; Add-Content -LiteralPath $log -Value $l -Encoding UTF8; Write-Host $l }
try {
    L "=== elevated part start (user=$($p.User))"
    $code = 'C:\Program Files\PCManager\telemetry'
    # stop the old collector so files can be replaced
    Stop-ScheduledTask -TaskName 'PCManager-Sensors' -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '(PCManager|HarisGift)\\telemetry\\collector\.ps1' } | ForEach-Object { L "stopping collector pid $($_.ProcessId)"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    # upgrade from "Hari's Gift": remove its tasks (re-created below under the new names) and its old telemetry code
    foreach ($lt in $LegacyTaskNames) {
        if (Get-ScheduledTask -TaskName $lt -ErrorAction SilentlyContinue) {
            Stop-ScheduledTask -TaskName $lt -ErrorAction SilentlyContinue
            Unregister-ScheduledTask -TaskName $lt -Confirm:$false -ErrorAction SilentlyContinue
            L "removed legacy task $lt"
        }
    }
    $legacyCode = Join-Path $LegacyProgramFiles 'telemetry'
    if (Test-Path -LiteralPath $legacyCode) {
        $bk = Join-Path $p.BackupDir 'ProgramFiles-HarisGift-telemetry'
        New-Item -ItemType Directory -Force -Path $bk | Out-Null
        Copy-Item -Path (Join-Path $legacyCode '*') -Destination $bk -Recurse -Force
        Remove-Item -LiteralPath $legacyCode -Recurse -Force -ErrorAction SilentlyContinue
        if (-not (Get-ChildItem -LiteralPath $LegacyProgramFiles -Force -ErrorAction SilentlyContinue)) { Remove-Item -LiteralPath $LegacyProgramFiles -Force -ErrorAction SilentlyContinue }
        L "moved legacy code $legacyCode to the backup $bk"
    }
    # back up existing code, then copy
    if (Test-Path -LiteralPath $code) {
        $bk = Join-Path $p.BackupDir 'ProgramFiles-PCManager-telemetry'
        New-Item -ItemType Directory -Force -Path $bk | Out-Null
        Copy-Item -Path (Join-Path $code '*') -Destination $bk -Recurse -Force
        L "backed up old code to $bk"
    }
    New-Item -ItemType Directory -Force -Path (Join-Path $code 'lib') | Out-Null
    $src = $p.TelemetrySrc
    foreach ($f in 'collector.ps1', 'alerts.ps1', 'blackbox.ps1', 'SCHEMA.md', 'uninstall-elevated.ps1') {
        if (Test-Path -LiteralPath (Join-Path $src $f)) { Copy-Item -LiteralPath (Join-Path $src $f) -Destination $code -Force }
    }
    Copy-Item -Path (Join-Path $src 'lib\*') -Destination (Join-Path $code 'lib') -Recurse -Force
    icacls.exe 'C:\Program Files\PCManager' /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /C /Q | Out-Null
    icacls.exe 'C:\Program Files\PCManager\*' /reset /T /C /Q | Out-Null
    icacls.exe 'C:\Program Files\PCManager' /setowner '*S-1-5-32-544' /T /C /Q | Out-Null
    Get-ChildItem -LiteralPath $code -Recurse -File | Unblock-File
    L "code installed to $code (Administrators/SYSTEM full, Users read+execute)"

    # PCManager-Sensors: elevated, ON DEMAND ONLY (no trigger, nothing at sign-in). The app runs it with
    # `schtasks /run /tn PCManager-Sensors` while its window is open and ends it when the window is hidden or closed.
    Unregister-ScheduledTask -TaskName 'PCManager-Sensors' -Confirm:$false -ErrorAction SilentlyContinue
    if ($p.Pwsh) {
        $arg = "--headless $env:WINDIR\System32\cmd.exe /d /c `"set DOTNET_GCgen0size=0x400000&& `"$($p.Pwsh)`" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$code\collector.ps1`" -DataDir `"$($p.DataDir)`"`""
        $action    = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\conhost.exe" -Argument $arg -WorkingDirectory $code
        $principal = New-ScheduledTaskPrincipal -UserId $p.User -LogonType Interactive -RunLevel Highest
        $settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -Priority 7
        Register-ScheduledTask -TaskName 'PCManager-Sensors' -Description "$($p.AppName) hardware telemetry collector (read-only sensors), on demand: started by the app while it is open. Code: $code. Data: $($p.DataDir)" -Action $action -Principal $principal -Settings $settings -Force | Out-Null
        L 'task PCManager-Sensors registered (on demand, no logon trigger; not started)'
        New-Item -ItemType Directory -Force -Path $p.DataDir | Out-Null
        icacls.exe $p.DataDir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /C /Q | Out-Null   # admin-owned: the elevated collector writes here
        try { & $p.Pwsh -NoProfile -ExecutionPolicy Bypass -File (Join-Path $code 'collector.ps1') -Probe -DataDir $p.DataDir | Out-Null; L 'sensor probe done (probe.txt)' } catch { L "probe failed: $($_.Exception.Message)" }
    } else {
        L 'PowerShell 7 not found: PCManager-Sensors NOT registered (install PowerShell 7 and run the installer again)'
    }
    # no PCManager-Helper task: the legacy ones are removed above ($LegacyTaskNames)
    L '=== elevated part done'
    $rc = 0
} catch {
    L "ERROR: $($_.Exception.Message)"
    $rc = 1
} finally {
    Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue   # the staging copy is not kept
}
exit $rc
