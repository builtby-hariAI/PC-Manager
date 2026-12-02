# DEAD (security review 3): nothing in the app calls this script any more (it was started elevated with -File by the legacy offline page). The installer
# (installer\ElevatedInstall.ps1, admin-only hash-verified copy) is the only supported way to set the sensor task up. Kept for reference only.
# PC Manager - ONE elevated setup for the sensor collector. Run via:
#   Start-Process pwsh -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','<this file>'
# Does: machine-wide PowerShell 7 (winget, official MSI) so the elevated task never runs a user-writable exe,
#       installs the collector CODE to C:\Program Files\PCManager\telemetry (admin-only),
#       crash-dump check (+reg backup if a change is needed), optional test-data cleanup (-CleanTestData),
#       register + start scheduled task "PCManager-Sensors". Log: telemetry\setup.log
param([switch]$CleanTestData)
$ErrorActionPreference = 'Continue'
$T    = $PSScriptRoot   # ...\Developer\Start Here\app\telemetry (data folder, second drive)
$Log  = Join-Path $T 'setup.log'
$Code = 'C:\Program Files\PCManager\telemetry'
$RegBackupDir = Join-Path (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $T))) 'Developer - Hari\Changelog\Reg-Backups'
function L($m) { $l = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m; Add-Content -LiteralPath $Log -Value $l -Encoding utf8; Write-Host $l }

L "=== setup start (admin=$(([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole('Administrators')))"

# 1) stop the running collector
Stop-ScheduledTask -TaskName 'PCManager-Sensors' -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='pwsh.exe'" | Where-Object { $_.CommandLine -match 'collector\.ps1' } | ForEach-Object { L "stopping collector pid $($_.ProcessId)"; Stop-Process -Id $_.ProcessId -Force }
Unregister-ScheduledTask -TaskName 'PCManager-Sensors' -Confirm:$false -ErrorAction SilentlyContinue

# 2) admin-only PowerShell 7 interpreter
$Pwsh = 'C:\Program Files\PowerShell\7\pwsh.exe'
if (-not (Test-Path -LiteralPath $Pwsh)) {
    L 'installing PowerShell 7 machine-wide (winget, official Microsoft MSI)...'
    $wg = Get-Command winget.exe -ErrorAction SilentlyContinue
    if ($wg) {
        & $wg.Source install --id Microsoft.PowerShell --exact --scope machine --source winget --silent --accept-package-agreements --accept-source-agreements 2>&1 | Select-Object -Last 3 | ForEach-Object { L "winget: $_" }
    } else { L 'winget not found' }
}
if (-not (Test-Path -LiteralPath $Pwsh)) {
    # fallback: copy the installed Store PowerShell into an admin-only folder
    $pkg = (Get-AppxPackage -AllUsers Microsoft.PowerShell | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation
    if ($pkg) {
        $Pwsh = 'C:\Program Files\PCManager\pwsh\pwsh.exe'
        New-Item -ItemType Directory -Force -Path 'C:\Program Files\PCManager\pwsh' | Out-Null
        Copy-Item -Path "$pkg\*" -Destination 'C:\Program Files\PCManager\pwsh' -Recurse -Force
        L "winget failed - copied Store PowerShell from $pkg to C:\Program Files\PCManager\pwsh"
    }
}
L "interpreter: $Pwsh (exists=$(Test-Path -LiteralPath $Pwsh))"

# 3) CODE to Program Files (Administrators/SYSTEM full, Users read+execute)
New-Item -ItemType Directory -Force -Path "$Code\lib" | Out-Null
Copy-Item -LiteralPath "$T\collector.ps1", "$T\alerts.ps1", "$T\blackbox.ps1", "$T\SCHEMA.md", "$T\uninstall-elevated.ps1" -Destination $Code -Force
Copy-Item -Path "$T\lib\*.dll" -Destination "$Code\lib" -Force
& "$([Environment]::GetFolderPath('System'))\icacls.exe" 'C:\Program Files\PCManager' /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /C /Q | Out-Null
& "$([Environment]::GetFolderPath('System'))\icacls.exe" 'C:\Program Files\PCManager\*' /reset /T /C /Q | Out-Null
& "$([Environment]::GetFolderPath('System'))\icacls.exe" 'C:\Program Files\PCManager' /setowner '*S-1-5-32-544' /T /C /Q | Out-Null
Get-ChildItem -LiteralPath $Code -Recurse -File | Unblock-File
L "code installed to $Code"

# 4) clean test data: ONLY scratch files, sent to the Recycle Bin. records.json and sessions.json are real user data and are never touched here.
function Remove-HGToBin([string]$Path) {
    # Recycle Bin, never permanent. Files only. Never follows or deletes through a junction or symlink.
    Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction Stop
    $it = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (-not $it -or $it.PSIsContainer -or ($it.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
    try { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($Path, 'OnlyErrorDialogs', 'SendToRecycleBin'); return $true }
    catch { return $false }   # on failure keep the file; never fall back to a permanent delete
}
if ($CleanTestData -and -not (Test-Path -LiteralPath "$T\.cleaned")) {
    $rm = @("$T\probe.txt") + @(Get-ChildItem -LiteralPath "$T\history" -File -Filter '*.layout-*.csv' -ErrorAction SilentlyContinue | ForEach-Object FullName)
    foreach ($p in $rm) {
        if (Test-Path -LiteralPath $p) { if (Remove-HGToBin $p) { L "recycled test file $p" } }
    }
    # state.json: drop the in-progress (bogus) session; history: blank impossible gpu_load values (old NVML bug)
    $sp = "$T\state.json"
    if (Test-Path -LiteralPath $sp) {
        $st = Get-Content -LiteralPath $sp -Raw | ConvertFrom-Json -AsHashtable
        $st.Remove('activeSession'); ($st | ConvertTo-Json -Depth 8 -Compress) | Set-Content -LiteralPath $sp -Encoding utf8NoBOM
        L 'state.json: activeSession cleared'
    }
    foreach ($csv in Get-ChildItem -LiteralPath "$T\history" -File -Filter '20??-??-??.csv') {
        $lines = [IO.File]::ReadAllLines($csv.FullName); if ($lines.Count -lt 2) { continue }
        $hdr = $lines[0].Split(','); $ix = [array]::IndexOf($hdr, 'gpu_load'); if ($ix -lt 0) { continue }
        $n = 0
        for ($i = 1; $i -lt $lines.Count; $i++) {
            $p = $lines[$i].Split(','); $d = 0.0
            if ($ix -lt $p.Count -and [double]::TryParse($p[$ix], [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d) -and ($d -gt 100 -or $d -lt 0)) { $p[$ix] = ''; $lines[$i] = $p -join ','; $n++ }
        }
        if ($n) { [IO.File]::WriteAllLines($csv.FullName, $lines); L "$($csv.Name): blanked $n bad gpu_load values" }
    }
    $bb = "$T\blackbox\current.csv"; if (Test-Path -LiteralPath $bb) { if (Remove-HGToBin $bb) { L 'blackbox current.csv recycled (held bad gpu_load)' } }
    Set-Content -LiteralPath "$T\.cleaned" -Value (Get-Date -Format o) -Encoding ascii   # makes the one-shot guard real
}

# 5) crash dump settings (read; change only if dumps are disabled)
$cc = 'HKLM:\SYSTEM\CurrentControlSet\Control\CrashControl'
$cde = (Get-ItemProperty -LiteralPath $cc).CrashDumpEnabled
L "CrashDumpEnabled=$cde (7=automatic, 3=small, 2=kernel, 1=complete, 0=none)"
if ($cde -notin 1, 2, 3, 7) {
    New-Item -ItemType Directory -Force -Path $RegBackupDir | Out-Null
    $bk = Join-Path $RegBackupDir ("CrashControl_{0}.reg" -f (Get-Date -Format 'yyyy-MM-dd_HHmmss'))
    & "$([Environment]::GetFolderPath('System'))\reg.exe" export 'HKLM\SYSTEM\CurrentControlSet\Control\CrashControl' "$bk" /y | Out-Null
    Set-ItemProperty -LiteralPath $cc -Name CrashDumpEnabled -Value 7 -Type DWord
    L "crash dumps were disabled -> set CrashDumpEnabled=7 (automatic). backup: $bk"
} else { L 'crash dumps already enabled - no change' }

# 6) scheduled task. cmd sets DOTNET_GCgen0size (small GC budget -> low RAM; the 96 MB L3 would otherwise size gen0 huge)
# launcher lives in the admin-only code folder (no nested quoting through conhost/cmd)
$launch = Join-Path $Code 'launch.cmd'
Set-Content -LiteralPath $launch -Encoding ascii -Value @(
    '@echo off',
    'set DOTNET_GCgen0size=0x400000',
    "`"$Pwsh`" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$Code\collector.ps1`" -DataDir `"$T`"")
& "$([Environment]::GetFolderPath('System'))\icacls.exe" $launch /reset /C /Q | Out-Null
# hidden start through wscript (conhost.exe --headless exits at once and runs nothing on Windows 10 19045): window style 0, wait for it
$sys = [Environment]::GetFolderPath('System')
$vbs = Join-Path $Code 'launch.vbs'
$run = '"' + "$sys\cmd.exe" + '" /d /c ""' + $launch + '""'
Set-Content -LiteralPath $vbs -Encoding ascii -Value @('Option Explicit', ('WScript.Quit CreateObject("WScript.Shell").Run("' + $run.Replace('"', '""') + '", 0, True)'))
& "$sys\icacls.exe" $vbs /reset /C /Q | Out-Null
$arg = "//B //Nologo //E:VBScript `"$vbs`""
$action    = New-ScheduledTaskAction -Execute "$sys\wscript.exe" -Argument $arg -WorkingDirectory $Code
$trigger   = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
$settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden `
               -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) `
               -MultipleInstances IgnoreNew -StartWhenAvailable -Priority 7
Register-ScheduledTask -TaskName 'PCManager-Sensors' -Description "PC Manager hardware telemetry collector (read-only sensors, LibreHardwareMonitorLib 0.9.6 + PawnIO). Code: $Code  Data: $T" `
    -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
L "task registered: $arg"
Start-ScheduledTask -TaskName 'PCManager-Sensors'
Start-Sleep -Seconds 12
$st = (Get-ScheduledTask -TaskName 'PCManager-Sensors').State
$lj = Get-Item -LiteralPath (Join-Path $T 'live.json') -ErrorAction SilentlyContinue
L "task state after start: $st ; live.json updated $($lj.LastWriteTime)"
L '=== setup done'
