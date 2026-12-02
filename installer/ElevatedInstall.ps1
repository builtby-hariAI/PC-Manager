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
# NOT $env:*: an elevated process started through UAC inherits the USER's environment (HKCU\Environment can override most names), so the system folders come from the shell API.
$pf = [IO.Path]::GetFullPath([Environment]::GetFolderPath('ProgramFiles')).TrimEnd('\')
$winDir = [IO.Path]::GetFullPath([Environment]::GetFolderPath('Windows')).TrimEnd('\')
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
$pd = [IO.Path]::GetFullPath([Environment]::GetFolderPath('CommonApplicationData')).TrimEnd('\')
if (-not ([IO.Path]::GetFullPath($DataDir)).StartsWith($pd + '\PCManager\', [StringComparison]::OrdinalIgnoreCase)) { Fail 'DataDir must be under ProgramData\PCManager' }
$SafePath = '^[A-Za-z0-9 _.:()\\\-]+$'   # these paths are written into a .cmd launcher and a task argument: no % ^ & " or other cmd metacharacters
if ($DataDir -notmatch $SafePath) { Fail 'DataDir has characters that are not allowed' }
if ($Pwsh) {   # an ABSOLUTE binary in an admin-only folder (Program Files) - never a PATH lookup, never a user-writable copy
    $full = [IO.Path]::GetFullPath($Pwsh)
    if (-not $full.StartsWith($pf + '\', [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $full -PathType Leaf) -or ((Split-Path $full -Leaf) -ne 'pwsh.exe')) { Fail 'pwsh.exe must be an existing file under Program Files' }
    if ($full -notmatch $SafePath) { Fail 'pwsh.exe path has characters that are not allowed' }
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
# ---- admin-owned folders (security review 3, HIGH 1) ----
# C:\ProgramData lets any user create folders, so ProgramData\PCManager\telemetry may have been pre-created (or swapped later) by a non-admin. The elevated
# collector writes there, so every folder of the chain is created or VERIFIED here: owner Administrators/SYSTEM, protected ACL (Administrators/SYSTEM full,
# Users read+execute), no link anywhere in the tree. Anything else is moved aside (never deleted, never followed) and re-created; if it cannot be moved, refuse.
$TrustedOwners = @('S-1-5-32-544', 'S-1-5-18')
function Get-OwnerSid([string]$Path) { (Get-Acl -LiteralPath $Path).GetOwner([System.Security.Principal.SecurityIdentifier]).Value }
function Test-TreeTrusted([string]$Root, [bool]$Deep) {
    # $null = trusted, otherwise the reason. Any link is untrusted; every sub-folder must be admin-owned (files in an admin-owned, admin-writable-only folder are admin-created).
    $stack = New-Object System.Collections.Stack; $stack.Push($Root); $seen = 0
    while ($stack.Count) {
        $d = $stack.Pop()
        foreach ($e in ([IO.DirectoryInfo]$d).EnumerateFileSystemInfos()) {
            if ((++$seen) -gt 100000) { return 'too many entries' }
            if ($e.Attributes -band [IO.FileAttributes]::ReparsePoint) { return "link: $($e.FullName)" }
            if ($e.Attributes -band [IO.FileAttributes]::Directory) {
                if ($TrustedOwners -notcontains (Get-OwnerSid $e.FullName)) { return "folder not owned by an administrator: $($e.FullName)" }
                if ($Deep) { $stack.Push($e.FullName) }
            }
        }
    }
    return $null
}
function Set-AdminOnlyAcl([string]$Path) {
    icacls.exe $Path /setowner '*S-1-5-32-544' /C /Q | Out-Null          # enables the take-ownership privilege and makes Administrators the owner
    $sec = New-Object System.Security.AccessControl.DirectorySecurity    # a FRESH ACL: planted entries cannot survive
    $sec.SetAccessRuleProtection($true, $false)                          # inheritance off
    foreach ($r in @(@('S-1-5-32-544', 'FullControl'), @('S-1-5-18', 'FullControl'), @('S-1-5-32-545', 'ReadAndExecute'))) {
        $sec.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($r[0])), $r[1], 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
    }
    Set-Acl -LiteralPath $Path -AclObject $sec
}
function Initialize-AdminDir([string]$Path, [bool]$Deep) {
    $full = [IO.Path]::GetFullPath($Path)
    if (Test-Path -LiteralPath $full) {
        $item = Get-Item -LiteralPath $full -Force
        $bad = $null
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { $bad = 'it is a link' }
        elseif (-not $item.PSIsContainer) { $bad = 'it is a file' }
        elseif ($TrustedOwners -notcontains (Get-OwnerSid $full)) { $bad = 'it is not owned by an administrator' }
        else { $bad = Test-TreeTrusted $full $Deep }
        if ($bad) {
            $aside = "$full.untrusted-" + [guid]::NewGuid().ToString('N').Substring(0, 8)
            try { Move-Item -LiteralPath $full -Destination $aside -ErrorAction Stop } catch { Fail "$full is not trustworthy ($bad) and could not be moved aside" }
            L "moved $full aside to $aside ($bad)"
        }
    }
    if (-not (Test-Path -LiteralPath $full)) { New-Item -ItemType Directory -Path $full | Out-Null }
    Set-AdminOnlyAcl $full
    $item = Get-Item -LiteralPath $full -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ($TrustedOwners -notcontains (Get-OwnerSid $full))) { Fail "$full is not admin-owned after setup" }
}
# a backup target below the user's profile: re-checked right before every copy (and again once created), so a link planted after the start is refused
function Copy-Backup([string]$From, [string]$To) {
    $hit = Test-LinkInChain $To; if ($hit) { throw "backup target goes through a link: $hit" }
    New-Item -ItemType Directory -Force -Path $To | Out-Null
    $hit = Test-LinkInChain $To; if ($hit) { throw "backup target goes through a link: $hit" }
    Copy-Item -Path (Join-Path $From '*') -Destination $To -Recurse -Force
}
# The collector's launcher, written into the admin-only code folder. The on-demand task runs as the USER (highest rights, no prompt), and a task starts with the
# user's own environment (HKCU\Environment): DOTNET_STARTUP_HOOKS, CORECLR_PROFILER*, COMPlus_*, PSModulePath ... would then run inside the ELEVATED .NET process.
# So the launcher first deletes EVERY inherited variable and then sets a small fixed environment (explicit PATH, PSModulePath of the machine only).
function New-CollectorLauncher([string]$Pwsh, [string]$CodeDir, [string]$WinDir, [string]$PfDir, [string]$PdDir, [string]$TmpDir) {
    $blocked = 'DOTNET_STARTUP_HOOKS', 'DOTNET_ADDITIONAL_DEPS', 'DOTNET_SHARED_STORE', 'DOTNET_ROOT', 'COR_ENABLE_PROFILING', 'COR_PROFILER', 'COR_PROFILER_PATH', 'CORECLR_ENABLE_PROFILING', 'CORECLR_PROFILER', 'CORECLR_PROFILER_PATH', 'CORECLR_PROFILER_PATH_32', 'CORECLR_PROFILER_PATH_64', 'COMPlus_ReadyToRun', 'COMPlus_EnableDiagnostics', 'PSModulePath', 'PATHEXT', 'PSExecutionPolicyPreference'
    $L = @('@echo off', 'rem Built by Hari - MIT License. Written by ElevatedInstall.ps1 into the admin-only code folder; do not edit.',
        'setlocal DisableDelayedExpansion',
        'rem 1. drop the WHOLE inherited environment (the task runs with the user''s HKCU\Environment)',
        'for /f "delims==" %%V in (''set'') do set "%%V="')
    foreach ($b in $blocked) { $L += "set `"$b=`"" }
    $L += @("set `"SystemRoot=$WinDir`"", "set `"windir=$WinDir`"", "set `"SystemDrive=$($WinDir.Substring(0, 2))`"", "set `"ComSpec=$WinDir\System32\cmd.exe`"",
        "set `"PATH=$WinDir\System32;$WinDir;$WinDir\System32\Wbem;$WinDir\System32\WindowsPowerShell\v1.0;$([IO.Path]::GetDirectoryName($Pwsh))`"",
        'set "PATHEXT=.COM;.EXE;.BAT;.CMD"',
        "set `"PSModulePath=$PfDir\PowerShell\Modules;$([IO.Path]::GetDirectoryName($Pwsh))\Modules;$WinDir\System32\WindowsPowerShell\v1.0\Modules`"",
        "set `"ProgramFiles=$PfDir`"", "set `"ProgramData=$PdDir`"", "set `"ALLUSERSPROFILE=$PdDir`"", "set `"TEMP=$TmpDir`"", "set `"TMP=$TmpDir`"",
        'set "DOTNET_GCgen0size=0x400000"', 'set "DOTNET_CLI_TELEMETRY_OPTOUT=1"', 'set "POWERSHELL_TELEMETRY_OPTOUT=1"',
        "`"$Pwsh`" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$CodeDir\collector.ps1`" %*", 'exit /b %ERRORLEVEL%')
    return ($L -join "`r`n") + "`r`n"
}
# ---- hidden task launcher (identical in sensors-run.ps1 and ElevatedInstall.ps1; a test keeps them in step) ----
# The task's action: System32\wscript.exe //B //Nologo //E:VBScript <code>\run-collector.vbs. It starts the .cmd launcher with NO window (style 0) and waits for it
# (True), so the task stays Running while the collector runs. (conhost.exe --headless exits at once and runs nothing on Windows 10 19045.) Every path is
# baked in here (no arguments): DataDir included. The collector gets -StopWithLauncher and exits by itself as soon as this wscript.exe is gone, which is
# what `schtasks /end` ends (only the task's top process).
function New-CollectorVbs([string]$WinDir, [string]$Launcher, [string]$DataDir) {
    $cmd = '"' + "$WinDir\System32\cmd.exe" + '" /d /c ""' + $Launcher + '" -DataDir "' + $DataDir + '" -StopWithLauncher"'
    $L = @("' Built by Hari - MIT License. Written into the admin-only code folder by the elevated setup; do not edit.", 'Option Explicit',
        ('WScript.Quit CreateObject("WScript.Shell").Run("' + $cmd.Replace('"', '""') + '", 0, True)'))
    return ($L -join "`r`n") + "`r`n"
}
function Get-CollectorTaskArgument([string]$Vbs) { return "//B //Nologo //E:VBScript `"$Vbs`"" }
# ---- end hidden task launcher ----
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
        Copy-Backup $legacyCode $bk
        Remove-Item -LiteralPath $legacyCode -Recurse -Force -ErrorAction SilentlyContinue
        if (-not (Get-ChildItem -LiteralPath $LegacyProgramFiles -Force -ErrorAction SilentlyContinue)) { Remove-Item -LiteralPath $LegacyProgramFiles -Force -ErrorAction SilentlyContinue }
        L "moved legacy code $legacyCode to the backup $bk"
    }
    # back up existing code, then copy
    if (Test-Path -LiteralPath $code) {
        $bk = Join-Path $p.BackupDir 'ProgramFiles-PCManager-telemetry'
        Copy-Backup $code $bk
        L "backed up old code to $bk"
    }
    New-Item -ItemType Directory -Force -Path (Join-Path $code 'lib') | Out-Null
    $src = $p.TelemetrySrc
    foreach ($f in 'collector.ps1', 'alerts.ps1', 'blackbox.ps1', 'SCHEMA.md', 'uninstall-elevated.ps1') {
        if (Test-Path -LiteralPath (Join-Path $src $f)) { Copy-Item -LiteralPath (Join-Path $src $f) -Destination $code -Force }
    }
    Copy-Item -Path (Join-Path $src 'lib\*') -Destination (Join-Path $code 'lib') -Recurse -Force
    $tmpDir = Join-Path $pf 'PCManager\tmp'
    New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
    $launcher = Join-Path $code 'run-collector.cmd'
    if ($p.Pwsh) { [IO.File]::WriteAllText($launcher, (New-CollectorLauncher $p.Pwsh $code $winDir $pf $pd $tmpDir), [Text.Encoding]::ASCII) }
    icacls.exe 'C:\Program Files\PCManager' /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /C /Q | Out-Null
    icacls.exe 'C:\Program Files\PCManager\*' /reset /T /C /Q | Out-Null
    icacls.exe 'C:\Program Files\PCManager' /setowner '*S-1-5-32-544' /T /C /Q | Out-Null
    Get-ChildItem -LiteralPath $code -Recurse -File | Unblock-File
    L "code installed to $code (Administrators/SYSTEM full, Users read+execute)"

    # PCManager-Sensors: elevated, ON DEMAND ONLY (no trigger, nothing at sign-in). The app runs it with
    # `schtasks /run /tn PCManager-Sensors` while its window is open and ends it when the window is hidden or closed.
    Unregister-ScheduledTask -TaskName 'PCManager-Sensors' -Confirm:$false -ErrorAction SilentlyContinue
    if ($p.Pwsh) {
        # the task never starts pwsh directly: it starts the admin-only launcher, which first replaces the inherited (user) environment with a fixed one
        # hidden through wscript + run-collector.vbs (see New-CollectorVbs); written here, after the icacls reset above, so it inherits the admin-only ACL
        $vbs = Join-Path $code 'run-collector.vbs'
        [IO.File]::WriteAllText($vbs, (New-CollectorVbs $winDir $launcher $p.DataDir), [Text.Encoding]::ASCII)
        $action    = New-ScheduledTaskAction -Execute "$winDir\System32\wscript.exe" -Argument (Get-CollectorTaskArgument $vbs) -WorkingDirectory $code
        $principal = New-ScheduledTaskPrincipal -UserId $p.User -LogonType Interactive -RunLevel Highest
        $settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -Priority 7
        Register-ScheduledTask -TaskName 'PCManager-Sensors' -Description "$($p.AppName) hardware telemetry collector (read-only sensors), on demand: started by the app while it is open. Code: $code. Data: $($p.DataDir)" -Action $action -Principal $principal -Settings $settings -Force | Out-Null
        L 'task PCManager-Sensors registered (on demand, no logon trigger; not started)'
        # EVERY folder from ProgramData\PCManager down to the data folder is created or verified here (owner, ACL, no links); a pre-planted one is moved aside
        $dd = [IO.Path]::GetFullPath($p.DataDir).TrimEnd('\')
        Initialize-AdminDir (Join-Path $pd 'PCManager') $false
        $rel = $dd.Substring((Join-Path $pd 'PCManager').Length).Trim('\')
        $cur = Join-Path $pd 'PCManager'
        foreach ($part in @($rel -split '\\' | Where-Object { $_ })) { $cur = Join-Path $cur $part; Initialize-AdminDir $cur ($cur -eq $dd) }
        $probe = Start-Process -FilePath "$winDir\System32\cmd.exe" -ArgumentList ('/d /c ""' + $launcher + '" -Probe -DataDir "' + $dd + '""') -Wait -PassThru -WindowStyle Hidden
        L "sensor probe done (probe.txt), exit $($probe.ExitCode)"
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
