<#
.SYNOPSIS
    Removes PC Manager: scheduled tasks, desktop shortcuts and the code in C:\Program Files\PCManager.

.DESCRIPTION
    Default: the owner's data is KEPT (the Start Here folder with its telemetry history, crash reports,
    settings and the page, plus the Game Mode folder and its keep-list).
    -RemoveData: also moves the Start Here and Game Mode folders to the Recycle Bin.
    Admin steps (tasks, Program Files) run in ONE elevated process (one UAC prompt).
    Also removes an older install made under the previous name "Hari's Gift" (see LEGACY NAMES below).
    The HariAI add-on is a separate product and is left alone (its own uninstaller removes it).
    Supports -WhatIf (dry run).
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [switch]$RemoveData,
    [string]$InstallPath
)
$ErrorActionPreference = 'Continue'
$DryRun = [bool]$WhatIfPreference
function Say([string]$m, [string]$c = 'Gray') { Write-Host $m -ForegroundColor $c }
function Plan([string]$m) { Write-Host "   WHATIF: $m" -ForegroundColor DarkYellow }

# LEGACY NAMES: PC Manager was called "Hari's Gift" before 0.1.0, so existing installs may still have these.
# They are removed together with the current names. HarisGift-Weekly is NOT listed: it belongs to the HariAI add-on.
# HarisGift-Phone is removed only when it runs this install's phone server (the HariAI add-on may own a task of that name).
$LegacyTaskNames    = @('HarisGift-Sensors', 'HarisGift-Helper', 'HarisGift-Integrity', 'HarisGift-Memory')
$LegacyPhoneTask    = 'HarisGift-Phone'
$LegacyProgramFiles = 'C:\Program Files\HarisGift'
$LegacyLauncher     = 'Start-HarisGift.vbs'
$ProgramFilesRoot   = 'C:\Program Files\PCManager'

function Get-OwnedTasks([string]$appDir) {
    $t = @(Get-ScheduledTask -TaskName 'PCManager-*' -ErrorAction SilentlyContinue)
    $t += @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $LegacyTaskNames -contains $_.TaskName })
    $ph = Get-ScheduledTask -TaskName $LegacyPhoneTask -ErrorAction SilentlyContinue
    if ($ph -and $appDir) {
        $acts = ($ph.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)" }) -join ' '
        if ($acts -like "*$appDir\phone\*") { $t += $ph }
    }
    return $t
}

$UserHome = [Environment]::GetFolderPath('UserProfile')
$Desktop  = [Environment]::GetFolderPath('Desktop')
$DevDir   = Join-Path $UserHome 'Developer'
if (-not $InstallPath) {
    $InstallPath = Join-Path $DevDir 'Start Here'
    foreach ($hn in 'PCManager-Helper', 'HarisGift-Helper') {
        $h = Get-ScheduledTask -TaskName $hn -ErrorAction SilentlyContinue
        if ($h -and $h.Actions[0].Arguments -match '"([^"]+)\\app\\(Start-PCManager|Start-HarisGift)\.vbs"') { $InstallPath = $Matches[1]; break }
    }
}
$AppDir  = Join-Path $InstallPath 'app'

# ELEVATED PART: an in-memory script (-EncodedCommand), see Get-ElevatedRemoveScript. Nothing on disk is trusted: no -File of this script, no
# install path or task name taken from user-writable data without being checked against a fixed allow-list inside the elevated script.
function Get-ElevatedRemoveScript([string[]]$Tasks) {
    $q = { param($v) "'" + ([string]$v).Replace("'", "''") + "'" }
    $list = ($Tasks | ForEach-Object { & $q $_ }) -join ','
    @"
`$ErrorActionPreference = 'Continue'
`$ok = '^(PCManager-[A-Za-z0-9._-]{1,60}|HarisGift-(Sensors|Helper|Integrity|Memory|Phone))`$'
foreach (`$t in @($list)) {
    if (`$t -notmatch `$ok) { Write-Host "REFUSED task `$t"; continue }
    Stop-ScheduledTask -TaskName `$t -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName `$t -Confirm:`$false -ErrorAction SilentlyContinue
    Write-Host "removed task `$t"
}
Get-CimInstance Win32_Process | Where-Object { `$_.CommandLine -match '(PCManager|HarisGift)\\telemetry\\collector\.ps1' } | ForEach-Object { Stop-Process -Id `$_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 1
foreach (`$root in 'C:\Program Files\PCManager', 'C:\Program Files\HarisGift') {
    `$code = Join-Path `$root 'telemetry'
    if (Test-Path -LiteralPath `$code) { Remove-Item -LiteralPath `$code -Recurse -Force; Write-Host "removed `$code" }
    if ((Test-Path -LiteralPath `$root) -and -not (Get-ChildItem -LiteralPath `$root -Force)) { Remove-Item -LiteralPath `$root -Force; Write-Host "removed `$root" }
}
exit 0
"@
}

$GameDir = Join-Path $DevDir 'Game Mode'
Say "Removing PC Manager ($InstallPath)" 'Cyan'

# 1. stop the helper/server, phone server and widget (they run as this user). HariAI's own processes are left running.
$procs = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe' OR Name='wscript.exe'" | Where-Object {
    $cl = "$($_.CommandLine)"
    ($cl -match 'Start-PCManager\.vbs|Start-HarisGift\.vbs') -or (($cl -match 'server\.ps1|Widget\.ps1|phone-server\.ps1|aichat-memory') -and $cl.IndexOf($InstallPath, [StringComparison]::OrdinalIgnoreCase) -ge 0)
})
foreach ($p in $procs) { if ($DryRun) { Plan "stop process $($p.ProcessId) ($($p.Name))" } else { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } }

# 1b. the user-level memory task (current and legacy name): no admin needed, so it goes even if UAC is cancelled below
foreach ($tn in 'PCManager-Memory', 'HarisGift-Memory') {
    if (Get-ScheduledTask -TaskName $tn -ErrorAction SilentlyContinue) {
        if ($DryRun) { Plan "remove task $tn (no admin needed)" } else { try { Unregister-ScheduledTask -TaskName $tn -Confirm:$false -ErrorAction Stop; Say "   removed task $tn" } catch { } }
    }
}
# 2. tasks + Program Files code: one elevation
$tasks = @(Get-OwnedTasks $AppDir | ForEach-Object TaskName | Sort-Object -Unique)
$codeThere = (Test-Path (Join-Path $ProgramFilesRoot 'telemetry')) -or (Test-Path (Join-Path $LegacyProgramFiles 'telemetry'))
if ($DryRun) {
    Plan "one elevated PowerShell (UAC): remove tasks [$($tasks -join ', ')] and $ProgramFilesRoot\telemetry (plus the legacy $LegacyProgramFiles\telemetry if present)"
} elseif ($tasks.Count -or $codeThere) {
    try {
        $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes((Get-ElevatedRemoveScript $tasks)))
        $pr = Start-Process -FilePath "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -Verb RunAs -Wait -PassThru -WindowStyle Hidden `
              -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc
        Say "   tasks and Program Files code removed (exit $($pr.ExitCode))"
    } catch { Say "   UAC cancelled: tasks and $ProgramFilesRoot were NOT removed. Run this again." 'Red' }
} else { Say '   no tasks or Program Files code found' }

# 3. shortcuts that point at the app or Game Mode (desktop, Start menu, Startup). HariAI's "Start AI" shortcut is left alone.
$sh = New-Object -ComObject WScript.Shell
$dirs = @($Desktop, [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Startup'))
$lnkRx = 'Start-PCManager\.vbs|' + [regex]::Escape($LegacyLauncher) + '|Game Mode\.vbs|Widget\.vbs'
foreach ($d in $dirs) {
    foreach ($f in @(Get-ChildItem -LiteralPath $d -Filter *.lnk -ErrorAction SilentlyContinue)) {
        $l = $sh.CreateShortcut($f.FullName)
        if ("$($l.Arguments) $($l.TargetPath)" -match $lnkRx) {
            if ($DryRun) { Plan "delete shortcut $($f.FullName)" } else { Remove-Item -LiteralPath $f.FullName -Force; Say "   removed $($f.FullName)" }
        }
    }
}

# 4. data
if ($RemoveData) {
    Add-Type -AssemblyName Microsoft.VisualBasic
    foreach ($d in $InstallPath, $GameDir) {
        if (-not (Test-Path -LiteralPath $d)) { continue }
        if ($DryRun) { Plan "move $d to the Recycle Bin (-RemoveData)"; continue }
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($d, 'OnlyErrorDialogs', 'SendToRecycleBin')
        Say "   moved $d to the Recycle Bin"
    }
} else {
    Say "   kept the owner's data: $InstallPath (history, crash reports, settings, page) and $GameDir" 'Green'
    Say '   (run with -RemoveData to move those to the Recycle Bin too)'
}
Say 'Done.' 'Green'
