<#
.SYNOPSIS
    Installs the generic "PC Manager" app on this PC (one click: Install-PCManager.cmd).

.DESCRIPTION
    1. Reads config.json (owner name, app name, note, theme, games...) and asks for anything missing.
    2. Detects the hardware (CPU, GPU, RAM, board, drives).
    3. Copies the app to %USERPROFILE%\Developer\Start Here (or -InstallPath), Game Mode and the tools.
       Anything it would overwrite is backed up first to
       %USERPROFILE%\Developer\Developer - Hari\Changelog\Backups\<date_time>\
    4. Builds index.html with any Python it finds; falls back to the prebuilt page if there is none.
    5. ONE elevation (UAC) for the admin steps: telemetry code to C:\Program Files\PCManager\telemetry
       (Administrators/SYSTEM write, Users read+execute), scheduled tasks PCManager-Sensors (elevated,
       code from Program Files, data in the user folder) and PCManager-Helper (user, at logon, restart on failure).
    6. Desktop shortcuts for the app and Game Mode, centered with recenter-gift.ps1.
    7. Runs the selftest and prints the results.
    8. Optional Mole cleaner (off unless "mole": true; asks first).
    9. HariAI add-on: detected if it was installed separately (it is never installed from here). When it is
       present, the AI pages are switched on and the nightly memory task is registered; when not, skipped cleanly.
    Safe to re-run: unchanged files are skipped, tasks are replaced, shortcuts rewritten.
    Upgrades an older "Hari's Gift" install in place: its HarisGift-* tasks, Program Files folder and desktop
    shortcut are replaced by the PC Manager ones (see $LegacyTaskNames below).
    Offline except the steps that say what they download and ask first (Mole).

.PARAMETER WhatIf
    Dry run: detects and prints every step, builds a preview page in %TEMP% only, changes nothing.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File Install-PCManager.ps1 -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$ConfigPath,         # default: config.json next to this script
    [string]$InstallPath,
    [string]$OwnerName,
    [string]$AppName,
    [string]$NoteText,
    [switch]$NoPrompt,          # never ask; use config.json / defaults
    [switch]$SkipSensors,       # no telemetry task (no elevation needed for it)
    [switch]$SkipSelftest,
    [switch]$NoElevation,       # skip every admin step (Program Files code, PCManager-Sensors)
    [switch]$SkipAI,            # ignore the HariAI add-on even if it is installed (no AI pages, no memory task)
    [switch]$NoPython,         # ignore Python and use the prebuilt page (for testing the fallback)
    [switch]$Mole,              # install the Mole cleaner even if config.json has "mole": false (still asks first)
    [switch]$SkipMole,          # never install Mole, whatever config.json says
    [string]$ElevatedPlan       # internal: the elevated half of the install
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Off
$Pkg     = $(if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path })
if (-not $ConfigPath) { $ConfigPath = Join-Path $Pkg 'config.json' }
$Payload = Join-Path $Pkg 'payload'
$Stamp   = Get-Date -Format 'yyyyMMdd_HHmmss'
$DryRun  = [bool]$WhatIfPreference
# Every write below is gated on $DryRun by hand, so cmdlets themselves run normally (no "What if:" noise from module loading).
$WhatIfPreference = $false

function Say([string]$m, [string]$c = 'Gray') { Write-Host $m -ForegroundColor $c }
function Step([string]$m) { Write-Host ''; Write-Host "== $m" -ForegroundColor Cyan }
function Plan([string]$m) { Write-Host "   WHATIF: $m" -ForegroundColor DarkYellow }

# LEGACY NAMES: PC Manager was called "Hari's Gift" before 0.1.0. Existing installs have these scheduled tasks,
# this Program Files folder, this launcher and this desktop shortcut name. They are only used to stop/replace
# the old install on upgrade (and by Uninstall-PCManager.ps1 to remove it). Never create anything with them.
$LegacyTaskNames    = @('HarisGift-Sensors', 'HarisGift-Helper')   # replaced by PCManager-Sensors / PCManager-Helper
$LegacyMemoryTask   = 'HarisGift-Memory'                            # replaced by PCManager-Memory (only when HariAI is present)
$LegacyProgramFiles = 'C:\Program Files\HarisGift'
$LegacyLauncher     = 'Start-HarisGift.vbs'
$LegacyAppName      = "Hari's Gift"

# =====================================================================================================
# ELEVATED HALF (runs in the single UAC-approved process)
# =====================================================================================================
if ($ElevatedPlan) {
    $p = Get-Content -LiteralPath $ElevatedPlan -Raw | ConvertFrom-Json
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

        # PCManager-Sensors: elevated, at logon of the user, code from Program Files, data in the user folder
        Unregister-ScheduledTask -TaskName 'PCManager-Sensors' -Confirm:$false -ErrorAction SilentlyContinue
        if ($p.Pwsh) {
            $arg = "--headless $env:WINDIR\System32\cmd.exe /d /c `"set DOTNET_GCgen0size=0x400000&& `"$($p.Pwsh)`" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$code\collector.ps1`" -DataDir `"$($p.DataDir)`"`""
            $action    = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\conhost.exe" -Argument $arg -WorkingDirectory $code
            $trigger   = New-ScheduledTaskTrigger -AtLogOn -User $p.User
            $principal = New-ScheduledTaskPrincipal -UserId $p.User -LogonType Interactive -RunLevel Highest
            $settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable -Priority 7
            Register-ScheduledTask -TaskName 'PCManager-Sensors' -Description "$($p.AppName) hardware telemetry collector (read-only sensors). Code: $code. Data: $($p.DataDir)" -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
            L 'task PCManager-Sensors registered'
            New-Item -ItemType Directory -Force -Path $p.DataDir | Out-Null
            try { & $p.Pwsh -NoProfile -ExecutionPolicy Bypass -File (Join-Path $code 'collector.ps1') -Probe -DataDir $p.DataDir | Out-Null; L 'sensor probe done (probe.txt)' } catch { L "probe failed: $($_.Exception.Message)" }
            Start-ScheduledTask -TaskName 'PCManager-Sensors'
            L 'task PCManager-Sensors started'
        } else {
            L 'PowerShell 7 not found: PCManager-Sensors NOT registered (install PowerShell 7 and run the installer again)'
        }

        # PCManager-Helper: the user, at logon, not elevated, restart on failure
        Unregister-ScheduledTask -TaskName 'PCManager-Helper' -Confirm:$false -ErrorAction SilentlyContinue
        $ha = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\wscript.exe" -Argument "`"$($p.AppDir)\Start-PCManager.vbs`" /helper" -WorkingDirectory $p.AppDir
        $ht = New-ScheduledTaskTrigger -AtLogOn -User $p.User
        $hp = New-ScheduledTaskPrincipal -UserId $p.User -LogonType Interactive -RunLevel Limited
        $hs = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
        Register-ScheduledTask -TaskName 'PCManager-Helper' -Description "$($p.AppName) local helper (127.0.0.1 only)" -Action $ha -Trigger $ht -Principal $hp -Settings $hs -Force | Out-Null
        L 'task PCManager-Helper registered'
        L '=== elevated part done'
        exit 0
    } catch {
        L "ERROR: $($_.Exception.Message)"
        exit 1
    }
}

# =====================================================================================================
# 1. CONFIG
# =====================================================================================================
Step '1. Settings'
if (-not (Test-Path -LiteralPath $ConfigPath)) { throw "config.json not found: $ConfigPath" }
if (-not (Test-Path -LiteralPath (Join-Path $Payload 'StartHere\index.html'))) { throw 'payload\StartHere\index.html is missing: rebuild the package' }
$cfg = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
$ask = -not ($NoPrompt -or $DryRun)
function Get-Val($param, $cfgVal, [string]$prompt, [string]$default) {
    if ($param) { return $param.Trim() }
    if ($cfgVal -and "$cfgVal".Trim()) { return "$cfgVal".Trim() }
    if ($ask) { $r = Read-Host "$prompt [$default]"; if ($r.Trim()) { return $r.Trim() } }
    return $default
}
$nameRx = "^[\p{L}\p{N} '\-]{1,40}$"
$defOwner = ($env:USERNAME -replace "[^\p{L}\p{N} '\-]", ' ').Trim(); if (-not $defOwner) { $defOwner = 'Friend' }
$owner = Get-Val $OwnerName $cfg.ownerName "Owner's first name (shown in the app)" $defOwner
if ($owner -notmatch $nameRx) { throw "Owner name '$owner': use 1-40 letters, numbers, spaces, ' or -" }
$app = Get-Val $AppName $cfg.appName 'App name' "PC Manager"
if ($app -notmatch $nameRx) { throw "App name '$app': use 1-40 letters, numbers, spaces, ' or -" }
$note = Get-Val $NoteText $cfg.noteText 'Note from Hari (Enter = default note)' ''
if ($note -match '[\u2013\u2014]') { $note = $note -replace '\s*[\u2013\u2014]\s*', ', ' }
$UserHome   = [Environment]::GetFolderPath('UserProfile')
$Desktop   = [Environment]::GetFolderPath('Desktop')
$DevDir    = Join-Path $UserHome 'Developer'
if (-not $InstallPath) { $InstallPath = $(if ($cfg.installPath) { [Environment]::ExpandEnvironmentVariables($cfg.installPath) } else { Join-Path $DevDir 'Start Here' }) }
$AppDir    = Join-Path $InstallPath 'app'
$GameDir   = Join-Path $DevDir 'Game Mode'
$ToolsDir  = Join-Path $DevDir 'Developer - Hari\Tools'
$BackupDir = Join-Path $DevDir "Developer - Hari\Changelog\Backups\$Stamp"
$User      = "$env:USERDOMAIN\$env:USERNAME"
Say "   owner: $owner   app: $app   note: $(if ($note) { 'custom' } else { 'default' })   theme: $($cfg.theme)"
Say "   install to: $InstallPath"
Say "   game mode:  $GameDir"
Say "   tools:      $ToolsDir"
Say "   backups:    $BackupDir (only if something is overwritten)"

# =====================================================================================================
# 2. HARDWARE
# =====================================================================================================
Step '2. Hardware'
function Get-HW {
    $hw = [ordered]@{ computerName = $env:COMPUTERNAME }
    try { $c = @(Get-CimInstance Win32_Processor)[0]; $hw.cpu = ($c.Name -replace '\s+', ' ').Trim() -replace '\s*\d+-Core Processor$', ''; $hw.cores = [int]$c.NumberOfCores } catch { }
    try {
        $g = @(Get-CimInstance Win32_VideoController | Where-Object { $_.Name -notmatch 'Basic|Virtual|Remote|Parsec|Meta' } | Sort-Object { $_.Name -match 'NVIDIA|Radeon RX|Arc' } -Descending)[0]
        if ($g) {
            $hw.gpu = $g.Name.Trim()
            $vram = $null
            $smi = Join-Path $env:WINDIR 'System32\nvidia-smi.exe'
            if ($hw.gpu -match 'NVIDIA' -and (Test-Path $smi)) { try { $m = (& $smi --query-gpu=memory.total --format=csv,noheader,nounits 2>$null | Select-Object -First 1); if ($m) { $vram = [math]::Round([double]$m / 1024) } } catch { } }
            if (-not $vram) {
                Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue | ForEach-Object {
                    $q = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
                    if ($q.DriverDesc -eq $g.Name -and $q.'HardwareInformation.qwMemorySize') { $vram = [math]::Round([double]$q.'HardwareInformation.qwMemorySize' / 1GB) }
                }
            }
            if (-not $vram -and $g.AdapterRAM -gt 0) { $vram = [math]::Round($g.AdapterRAM / 1GB) }
            if ($vram) { $hw.gpuVramGB = $vram }
        }
    } catch { }
    try {
        $mods = @(Get-CimInstance Win32_PhysicalMemory)
        $tot = [math]::Round((($mods | Measure-Object Capacity -Sum).Sum) / 1GB)
        $spd = ($mods | Measure-Object ConfiguredClockSpeed -Maximum).Maximum
        $type = switch ([int]($mods[0].SMBIOSMemoryType)) { 34 { 'DDR5' } 26 { 'DDR4' } 24 { 'DDR3' } default { 'RAM' } }
        $hw.ramGB = $tot; $hw.ramType = $type
        $hw.ram = "$tot GB $type" + $(if ($spd) { "-$spd" } else { '' }) + " ($($mods.Count) x $([math]::Round($mods[0].Capacity / 1GB)) GB)"
    } catch { }
    try { $b = Get-CimInstance Win32_BaseBoard; $hw.board = (("{0} {1}" -f ($b.Manufacturer -replace 'Gigabyte Technology Co., Ltd.', 'Gigabyte' -replace 'Micro-Star International Co., Ltd.', 'MSI' -replace 'ASUSTeK COMPUTER INC.', 'ASUS'), $b.Product) -replace '\s+', ' ').Trim() } catch { }
    try { $cs = Get-CimInstance Win32_ComputerSystem; $mdl = ("{0} {1}" -f $cs.Manufacturer, $cs.Model).Trim(); if ($mdl -and $mdl -notmatch 'System Product Name|To Be Filled|Default string') { $hw.model = $mdl } } catch { }
    try { $o = Get-CimInstance Win32_OperatingSystem; $hw.os = ($o.Caption -replace '^Microsoft\s+', '').Trim() } catch { }
    $drives = @()
    try {
        foreach ($v in @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Sort-Object DeviceID)) {
            $d = [ordered]@{ letter = $v.DeviceID; label = $v.VolumeName; sizeGB = [math]::Round($v.Size / 1GB); freeGB = [math]::Round($v.FreeSpace / 1GB) }
            try {
                $part = Get-Partition -DriveLetter $v.DeviceID.TrimEnd(':') -ErrorAction Stop
                $pd = Get-PhysicalDisk | Where-Object { $_.DeviceId -eq "$($part.DiskNumber)" } | Select-Object -First 1
                if ($pd) { $d.model = $pd.FriendlyName; $d.kind = $(if ($pd.BusType -eq 'NVMe') { 'NVMe' } elseif ($pd.MediaType -eq 'SSD') { 'SSD' } elseif ($pd.MediaType -eq 'HDD') { 'HDD' } else { "$($pd.BusType)" }) }
            } catch { }
            $drives += $d
        }
    } catch { }
    $hw.drives = $drives
    return $hw
}
$hw = Get-HW
# hardware fields in config.json win over detection when filled in
foreach ($k in 'cpu', 'gpu', 'gpuVramGB', 'ram', 'board') { if ($cfg.hardware -and $cfg.hardware.$k) { $hw[$k] = $cfg.hardware.$k } }
$sys = $env:SystemDrive
$fast = $(if ($cfg.fastDrive) { ($cfg.fastDrive.Trim().Substring(0, 1).ToUpper() + ':') } else { $sys })
$games = $null
if ($cfg.gamesDrive) { $games = $cfg.gamesDrive.Trim().Substring(0, 1).ToUpper() + ':' }
else {
    $cand = @($hw.drives | Where-Object { $_.letter -ne $sys })
    $g1 = @($cand | Where-Object { $_.label -match 'gam' }) + @($cand | Sort-Object sizeGB -Descending)
    if ($g1.Count) { $games = $g1[0].letter }
}
if (-not $games) { $games = $fast }
$hw.gamesDrive = $games
$gamesRoot = $(if ($games -ne $fast) { $games } else { "$fast\Games" })
Say "   CPU:   $($hw.cpu) ($($hw.cores) cores)"
Say "   GPU:   $($hw.gpu) $(if ($hw.gpuVramGB) { "($($hw.gpuVramGB) GB)" })"
Say "   RAM:   $($hw.ram)"
Say "   Board: $($hw.board)"
Say "   OS:    $($hw.os)"
foreach ($d in $hw.drives) { Say ("   Drive: {0} {1,-12} {2} {3}, {4} GB, {5} GB free" -f $d.letter, $d.label, $d.model, $d.kind, $d.sizeGB, $d.freeGB) }
Say "   fast drive: $fast   games drive: $games"

# "<Owner> AI": the owner's own AI (vault folder, desktop shortcut, name in the app). config.json "aiName" overrides.
$ownerPlain = ($owner -replace "[^\p{L}\p{N} \-]", '').Trim(); if (-not $ownerPlain) { $ownerPlain = 'My' }
$aiName = ("$($cfg.aiName)" -replace "[^\p{L}\p{N} \-]", '').Trim(); if (-not $aiName) { $aiName = "$ownerPlain AI" }
# chat model for this PC's graphics memory (same tiers as the HariAI add-on's Install-AISuite.ps1)
$vr = [double]"$($hw.gpuVramGB)"
$chatModel = $(if ("$($hw.gpu)" -match 'NVIDIA' -and $vr -ge 12) { 'huihui_ai/qwen3-abliterated:8b' } elseif ("$($hw.gpu)" -match 'NVIDIA' -and $vr -ge 4) { 'huihui_ai/qwen3-abliterated:4b' } else { 'huihui_ai/qwen3-abliterated:1.7b' })
Say "   AI name: $aiName   chat model: $chatModel"
# resolved config for the page builder
$rc = [ordered]@{}
foreach ($pp in $cfg.PSObject.Properties) { if ($pp.Name -ne '_help') { $rc[$pp.Name] = $pp.Value } }
$rc.ownerName = $owner; $rc.aiName = $aiName; $rc.appName = $app; $rc.noteText = $note; $rc.gamesDrive = $games; $rc.fastDrive = $fast
if (-not $rc.theme) { $rc.theme = 'dark' }

# HariAI is a separate product (its own repo and installer). PC Manager only detects it: config.json "hariAI"
# "auto" (default) = look for its folders under Developer\AI; true/false force it; -SkipAI ignores it.
$haMode = "$($cfg.hariAI)"; if (-not $haMode) { $haMode = 'auto' }
$haPaths = @('AI\Ollama', 'AI\Launchers', 'AI\Voice') | ForEach-Object { Join-Path $DevDir $_ }
$HariAIFound = [bool](@($haPaths | Where-Object { Test-Path -LiteralPath $_ }).Count)
$HariAI = $(if ($SkipAI -or $haMode -match '^(?i:false|no|off|0)$') { $false } elseif ($haMode -match '^(?i:true|yes|on|1)$') { $true } else { $HariAIFound })
if ($SkipAI) { $rc.aiTools = $false } elseif ("$($rc.aiTools)" -notmatch '^(?i:true|false)$') { $rc.aiTools = $HariAI }   # "auto": AI pages follow the add-on
Say "   HariAI add-on: $(if ($HariAI) { 'found (AI pages on)' } elseif ($HariAIFound) { 'found but ignored' } else { 'not installed (optional; install it separately to add the AI pages)' })"

# =====================================================================================================
# 3. PYTHON + POWERSHELL 7
# =====================================================================================================
Step '3. Python and PowerShell 7'
function Find-Python {
    $c = @()
    $py = Get-Command py.exe -ErrorAction SilentlyContinue; if ($py) { $c += , @($py.Source, '-3') }
    foreach ($n in 'python.exe', 'python3.exe') { $x = Get-Command $n -ErrorAction SilentlyContinue | Where-Object { $_.Source -notmatch 'WindowsApps' }; if ($x) { $c += , @($x[0].Source) } }
    foreach ($glob in "$env:ProgramFiles\Python3*\python.exe", "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe", "$DevDir\AI\ComfyUI\python_embeded\python.exe") {
        Get-ChildItem -Path $glob -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | ForEach-Object { $c += , @($_.FullName) }
    }
    foreach ($cand in $c) {
        try { $v = & $cand[0] @($cand[1..9] | Where-Object { $_ }) -I -c 'import sys;print(sys.version_info[0]*100+sys.version_info[1])' 2>$null; if ([int]"$v" -ge 308) { return , $cand } } catch { }
    }
    return $null
}
$Python = $(if ($NoPython) { $null } else { Find-Python })
Say "   Python: $(if ($Python) { $Python -join ' ' } else { 'none found (the prebuilt page will be used)' })"
$Pwsh = $null
foreach ($cand in "$env:ProgramFiles\PowerShell\7\pwsh.exe", "$env:ProgramFiles\PCManager\pwsh\pwsh.exe") { if (Test-Path -LiteralPath $cand) { $Pwsh = $cand; break } }
if (-not $Pwsh) { $x = Get-Command pwsh.exe -ErrorAction SilentlyContinue; if ($x) { $Pwsh = $x[0].Source } }
Say "   PowerShell 7: $(if ($Pwsh) { $Pwsh } else { 'not found: live sensors (PCManager-Sensors) will be skipped' })"

# =====================================================================================================
# 4. COPY FILES (with backups, install-time tokens)
# =====================================================================================================
Step '4. Copy files'
$Tokens = @{ '{{GAMES_DRIVE}}' = $games; '{{FAST_DRIVE}}' = $fast; '{{GAMES_ROOT}}' = $gamesRoot; '{{OWNER_NAME}}' = [System.Net.WebUtility]::HtmlEncode($owner)
            '{{OWNER_PLAIN}}' = $ownerPlain; '{{AI_NAME}}' = $aiName; '{{CHAT_MODEL}}' = $chatModel; '{{PROFILE}}' = $UserHome; '{{TODAY}}' = (Get-Date -Format 'yyyy-MM-dd'); '{{APP_NAME}}' = $app }
$NoTokens = '.obsidian\plugins\*', 'gift-page-template.html', 'build-gift-page.py', 'gift-modules\*.js', 'gift-modules\*.css', 'gift-modules\*.json', 'gift-glossary-standin.json'
$TextExt = '.ps1', '.psm1', '.vbs', '.cmd', '.html', '.js', '.css', '.json', '.md', '.txt', '.py', '.cs'
$script:nNew = 0; $script:nUpd = 0; $script:nSame = 0; $script:nBak = 0
function Backup-File([string]$dest) {
    $rel = $(if ($dest.StartsWith($UserHome, [StringComparison]::OrdinalIgnoreCase)) { $dest.Substring($UserHome.Length).TrimStart('\') } else { '_other\' + ($dest -replace '^([A-Za-z]):', '$1') })
    $b = Join-Path $BackupDir $rel
    if ($DryRun) { Plan "back up $dest"; return }
    New-Item -ItemType Directory -Force -Path (Split-Path $b) | Out-Null
    Copy-Item -LiteralPath $dest -Destination $b -Force
    $script:nBak++
}
function Install-Tree([string]$src, [string]$dst, [string[]]$skip = @()) {
    if (-not (Test-Path -LiteralPath $src)) { Say "   (missing in package: $src)" 'Yellow'; return }
    foreach ($f in Get-ChildItem -LiteralPath $src -Recurse -File) {
        $rel = $f.FullName.Substring($src.Length).TrimStart('\')
        if ($skip | Where-Object { $rel -like $_ }) { continue }
        $out = Join-Path $dst $rel
        $isText = $TextExt -contains $f.Extension.ToLower()
        $raw = [bool]($NoTokens | Where-Object { $rel -like $_ })   # page sources keep their {{placeholders}} for build-gift-page.py
        if ($isText) {
            $bytes = [IO.File]::ReadAllBytes($f.FullName)
            $bom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
            $txt = [IO.File]::ReadAllText($f.FullName)
            if (-not $raw) { foreach ($k in $Tokens.Keys) { $txt = $txt.Replace($k, $Tokens[$k]) } }
            $enc = New-Object System.Text.UTF8Encoding($bom)
            $newBytes = $enc.GetPreamble() + $enc.GetBytes($txt)
        } else { $newBytes = $null }
        if (Test-Path -LiteralPath $out) {
            $same = $false
            if ($isText) { $same = ([Convert]::ToBase64String([IO.File]::ReadAllBytes($out)) -eq [Convert]::ToBase64String([byte[]]$newBytes)) }
            else { $same = ((Get-FileHash -LiteralPath $out).Hash -eq (Get-FileHash -LiteralPath $f.FullName).Hash) }
            if ($same) { $script:nSame++; continue }
            Backup-File $out
            if ($DryRun) { Plan "update $out"; $script:nUpd++; continue }
            $script:nUpd++
        } else {
            if ($DryRun) { Plan "create $out"; $script:nNew++; continue }
            $script:nNew++
        }
        New-Item -ItemType Directory -Force -Path (Split-Path $out) | Out-Null
        if ($isText) { [IO.File]::WriteAllBytes($out, [byte[]]$newBytes) } else { Copy-Item -LiteralPath $f.FullName -Destination $out -Force }
        Unblock-File -LiteralPath $out -ErrorAction SilentlyContinue
    }
}
Install-Tree (Join-Path $Payload 'StartHere\app') $AppDir
Install-Tree (Join-Path $Payload 'GameMode') $GameDir
Install-Tree (Join-Path $Payload 'Tools') $ToolsDir
Install-Tree (Join-Path $Payload 'licenses') (Join-Path $AppDir 'telemetry\lib\licenses')
Say "   files: $script:nNew new, $script:nUpd updated, $script:nSame unchanged, $script:nBak backed up"

# per-PC data files (never overwritten blindly)
$pcInfo = Join-Path $AppDir 'pc-info.json'
$cfgOut = Join-Path $AppDir 'gift-config.json'
$setPath = Join-Path $AppDir 'settings.json'
if ($DryRun) {
    Plan "write $pcInfo (detected hardware) and $cfgOut (resolved config)"
    if (-not (Test-Path -LiteralPath $setPath)) { Plan "create $setPath (appName, theme, accent)" } else { Say "   settings.json exists: kept as is" }
} else {
    New-Item -ItemType Directory -Force -Path (Join-Path $AppDir 'telemetry') | Out-Null
    foreach ($pair in @(@($pcInfo, $hw), @($cfgOut, $rc))) {
        if (Test-Path -LiteralPath $pair[0]) { Backup-File $pair[0] }
        [IO.File]::WriteAllText($pair[0], ($pair[1] | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))
    }
    if (-not (Test-Path -LiteralPath $setPath)) {
        $s = [ordered]@{ appName = $app; iconId = 'star'; theme = $rc.theme; accent = $(if ($rc.accent) { $rc.accent } else { '#38d0ff' }); historyDays = 90
                         alerts = [ordered]@{ enabled = $true; gpuTempC = 85; cpuTempC = 90; diskFreePct = 10 }; widget = [ordered]@{ enabled = $false }; ui = $(if ($chatModel -notmatch ':8b$') { [ordered]@{ 'ai.chat.model' = $chatModel } } else { [ordered]@{} }); showNote = [bool]($rc.noteEnabled -ne $false) }
        [IO.File]::WriteAllText($setPath, ($s | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
        Say "   created settings.json"
    } else { Say "   settings.json exists: kept as is (the owner's own choices)" }
}

# =====================================================================================================
# 5. BUILD THE PAGE
# =====================================================================================================
Step '5. Build the page'
$index = Join-Path $InstallPath 'index.html'
$buildOut = $(if ($DryRun) { Join-Path $env:TEMP 'PCManager-WhatIf\index.html' } else { $index })
$tmpCfg = Join-Path $env:TEMP "PCManager-config-$Stamp.json"
[IO.File]::WriteAllText($tmpCfg, ($rc | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))
$tmpHw = Join-Path $env:TEMP "PCManager-hw-$Stamp.json"
[IO.File]::WriteAllText($tmpHw, ($hw | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))
$built = $false
if ($Python) {
    # in a dry run, build from the package; otherwise from the installed tools
    $script = $(if ($DryRun) { Join-Path $Payload 'Tools\build-gift-page.py' } else { Join-Path $ToolsDir 'build-gift-page.py' })
    $args2 = @($Python[1..9] | Where-Object { $_ }) + @('-I', $script, '--config', $tmpCfg, '--hardware', $tmpHw, '--out', $buildOut, '--profile', $UserHome)
    foreach ($opt in @(@('--before-after', 'before-after.json'), @('--changes', 'changes.json'))) { $pth = Join-Path $Pkg $opt[1]; if (Test-Path -LiteralPath $pth) { $args2 += $opt[0], $pth } }
    if ($DryRun) { $args2 += '--no-backup'; Say "   preview build (temp only): $buildOut" }
    $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $o = & $Python[0] @args2 2>&1 | ForEach-Object { "$_" }
    $ErrorActionPreference = $eap
    $o | ForEach-Object { Say "   $_" 'DarkGray' }
    $built = ($LASTEXITCODE -eq 0) -and (Test-Path -LiteralPath $buildOut)
    if (-not $built) { Say '   Python build failed; using the prebuilt page.' 'Yellow' }
}
if (-not $built) {
    $pre = Join-Path $Payload 'StartHere\index.html'
    $h = [IO.File]::ReadAllText($pre)
    $enc = { param($s) [System.Net.WebUtility]::HtmlEncode($s) }
    $js = { param($s) ($s -replace '\\', '\\' -replace "'", "\'" -replace '"', '\"') }
    $poss = $(if ($owner -match 's$') { "$owner'" } else { "$owner's" })
    $defNote = "$owner, this PC is set up, cleaned and tested for you. This app shows what's on it, starts things in one click and lists what was changed. Enjoy it! - Hari"
    $map = [ordered]@{ OWNER_NAME = $owner; OWNER_PLAIN = $ownerPlain; AI_NAME = $aiName; OWNER_POSS = $poss; APP_NAME = $app; NOTE = $(if ($note) { $note } else { $defNote }); THEME = $rc.theme
                       GAMES_DRIVE = $games; GAMES_L = $games.Substring(0, 1).ToLower(); FAST_DRIVE = $fast; FAST_L = $fast.Substring(0, 1).ToLower(); PROFILE = $UserHome }
    foreach ($k in $map.Keys) { $h = $h.Replace("@@$($k)_JS@@", (& $js $map[$k])).Replace("@@$k@@", (& $enc $map[$k])) }
    $on = @{ AI = (Test-Path (Join-Path $DevDir 'AI')); DEV = (Test-Path (Join-Path $DevDir 'Playground')); NOTE = ($rc.noteEnabled -ne $false)
             NVIDIA = ("$($hw.gpu)" -match 'NVIDIA' -or -not $hw.gpu); TOR = (Test-Path (Join-Path $Desktop 'Tor Browser')); GAMESDRIVE = ($games -ne $fast)
             FANCONTROL = ((Test-Path "${env:ProgramFiles(x86)}\FanControl") -or (Test-Path "$env:ProgramFiles\FanControl")) }
    if ("$($rc.aiTools)" -match '^(true|false)$') { $on.AI = ("$($rc.aiTools)" -eq 'true') }
    if ("$($rc.devStarters)" -match '^(true|false)$') { $on.DEV = ("$($rc.devStarters)" -eq 'true') }
    foreach ($k in $on.Keys) {
        $rx = New-Object Text.RegularExpressions.Regex("<!--IF:$k-->(.*?)<!--/IF:$k-->", 'Singleline')
        $keep = [bool]$on[$k]
        $h = $rx.Replace($h, [Text.RegularExpressions.MatchEvaluator] { param($m) if ($keep) { $m.Groups[1].Value } else { '' } })
    }
    if ($DryRun) {
        New-Item -ItemType Directory -Force -Path (Split-Path $buildOut) -WhatIf:$false | Out-Null
        [IO.File]::WriteAllText($buildOut, $h, (New-Object System.Text.UTF8Encoding($false)))
        Plan "write prebuilt page to $index (preview written to $buildOut)"; $built = $true
    }
    else {
        if (Test-Path -LiteralPath $index) { Backup-File $index }
        New-Item -ItemType Directory -Force -Path $InstallPath | Out-Null
        [IO.File]::WriteAllText($index, $h, (New-Object System.Text.UTF8Encoding($false)))
        $built = $true; Say "   wrote prebuilt page: $index"
    }
}
Remove-Item -LiteralPath $tmpCfg, $tmpHw -ErrorAction SilentlyContinue -WhatIf:$false

# =====================================================================================================
# 6. ADMIN STEPS: ONE elevation
# =====================================================================================================
Step '6. Admin steps (one UAC prompt)'
$plan = [ordered]@{
    User = $User; AppName = $app; AppDir = $AppDir; DataDir = (Join-Path $AppDir 'telemetry')
    TelemetrySrc = (Join-Path $AppDir 'telemetry'); Pwsh = $(if ($SkipSensors) { $null } else { $Pwsh })
    BackupDir = $BackupDir; LogPath = (Join-Path $AppDir "install-$Stamp.log")
}
if ($NoElevation) { Say '   skipped (-NoElevation)' 'Yellow' }
elseif ($DryRun) {
    Plan "one elevated PowerShell (UAC) that will:"
    Plan "  copy telemetry code + lib (and licenses) to C:\Program Files\PCManager\telemetry; ACL Administrators/SYSTEM full, Users read+execute"
    if ($plan.Pwsh) { Plan "  register PCManager-Sensors: at logon of $User, highest privileges, $($plan.Pwsh) -File C:\Program Files\PCManager\telemetry\collector.ps1 -DataDir $($plan.DataDir)" }
    else { Plan '  skip PCManager-Sensors (no PowerShell 7)' }
    Plan "  register PCManager-Helper: at logon of $User, not elevated, restart every 1 min on failure, wscript `"$AppDir\Start-PCManager.vbs`" /helper"
    foreach ($t in 'PCManager-Sensors', 'PCManager-Helper') { if (Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue) { Say "   (task $t exists now: it would be replaced)" } }
} else {
    New-Item -ItemType Directory -Force -Path $AppDir | Out-Null   # the backup folder is created only when something is backed up
    $planFile = Join-Path $env:TEMP "PCManager-plan-$Stamp.json"
    [IO.File]::WriteAllText($planFile, ($plan | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
    $self = $MyInvocation.MyCommand.Path
    try {
        $pr = Start-Process -FilePath "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -Verb RunAs -Wait -PassThru -WindowStyle Hidden `
              -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$self`"", '-ElevatedPlan', "`"$planFile`""
        if (Test-Path -LiteralPath $plan.LogPath) { Get-Content -LiteralPath $plan.LogPath | ForEach-Object { Say "   $_" 'DarkGray' } }
        if ($pr.ExitCode -ne 0) { Say "   elevated part reported an error (exit $($pr.ExitCode)); see $($plan.LogPath)" 'Red' }
    } catch { Say "   UAC was cancelled or failed: $($_.Exception.Message). Run the installer again to finish the admin steps." 'Red' }
    Remove-Item -LiteralPath $planFile -ErrorAction SilentlyContinue
}

# =====================================================================================================
# 7. SHORTCUTS + RECENTER
# =====================================================================================================
Step '7. Desktop shortcuts'
$wscript = "$env:WINDIR\System32\wscript.exe"
$links = @(
    @{ Path = (Join-Path $Desktop "$app.lnk"); Args = "`"$AppDir\Start-PCManager.vbs`""; Wd = $AppDir; Icon = "$env:WINDIR\System32\imageres.dll,204"; Desc = "$app (offline)" },
    @{ Path = (Join-Path $Desktop 'Game Mode.lnk'); Args = "`"$GameDir\Game Mode.vbs`""; Wd = $GameDir; Icon = "$env:WINDIR\System32\ddores.dll,29"; Desc = 'Game Mode: close background apps before playing' }
)
$sh = New-Object -ComObject WScript.Shell
foreach ($l in $links) {
    if (Test-Path -LiteralPath $l.Path) {
        $cur = $sh.CreateShortcut($l.Path)
        if ($cur.TargetPath -eq $wscript -and $cur.Arguments -eq $l.Args) { Say "   unchanged: $($l.Path)"; continue }
        Backup-File $l.Path
    }
    if ($DryRun) { Plan "shortcut $($l.Path) -> wscript.exe $($l.Args)"; continue }
    $s = $sh.CreateShortcut($l.Path); $s.TargetPath = $wscript; $s.Arguments = $l.Args; $s.WorkingDirectory = $l.Wd; $s.IconLocation = $l.Icon; $s.Description = $l.Desc; $s.Save()
    Say "   wrote $($l.Path)"
}
# upgrade from "Hari's Gift": its desktop shortcut started the old launcher; the new one above replaces it
$oldLnk = Join-Path $Desktop "$LegacyAppName.lnk"
if (($oldLnk -ine $links[0].Path) -and (Test-Path -LiteralPath $oldLnk)) {
    $cur = $sh.CreateShortcut($oldLnk)
    if ("$($cur.Arguments)" -like "*$LegacyLauncher*" -or "$($cur.Arguments)" -like '*Start-PCManager.vbs*') {
        Backup-File $oldLnk
        if ($DryRun) { Plan "remove the old shortcut $oldLnk (backed up first)" } else { Remove-Item -LiteralPath $oldLnk -Force; Say "   removed the old shortcut $oldLnk (backed up)" }
    }
}
$rec = Join-Path $ToolsDir 'recenter-gift.ps1'
if ($DryRun) { Plan "center the icons: powershell -File `"$rec`" -AppName `"$app`"" }
elseif (Test-Path -LiteralPath $rec) {
    try { & "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $rec -AppName $app | Select-Object -First 1 | ForEach-Object { Say "   $_" } } catch { Say "   recenter failed: $($_.Exception.Message)" 'Yellow' }
}

# =====================================================================================================
# 8. SELFTEST
# =====================================================================================================
Step '8. Selftest'
$st = Join-Path $AppDir 'selftest\Test-PCManager.ps1'
if ($SkipSelftest) { Say '   skipped (-SkipSelftest)' }
elseif ($DryRun) { Plan "run `"$st`" -StartIfNeeded and print the results" }
elseif (Test-Path -LiteralPath $st) {
    & "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $st -StartIfNeeded
    Say "   selftest exit code: $LASTEXITCODE (0 = no FAIL). Full results: $(Join-Path $AppDir 'selftest\last-result.json')"
}

# =====================================================================================================
# 9. MOLE CLEANER (optional, off by default): free open-source cleaner, user level, no admin
#     Same steps as the reference PC: git clone --depth 1 --branch windows, fetch the tags, then Mole's own
#     install.ps1 -InstallDir <dir> -AddToPath. The app's Mole buttons stay hidden while Mole is missing.
# =====================================================================================================
Step '9. Mole cleaner (optional)'
$MoleDir = Join-Path $env:LOCALAPPDATA 'Programs\mole-cli'
$MoleUrl = 'https://github.com/tw93/Mole.git'
$moleOn  = ($Mole -or ($cfg.mole -eq $true) -or ("$($cfg.mole)" -match '^(?i:true|yes|on|1)$')) -and -not $SkipMole
if (-not $moleOn) { Say '   skipped (config.json "mole" is false; set it to true, or run with -Mole, to install it)' }
elseif (Test-Path -LiteralPath (Join-Path $MoleDir 'mo.cmd')) { Say "   already installed: $MoleDir (it updates itself with: mo update)" }
else {
    $git = Get-Command git.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $git) {
        Say '   skipped: git is not installed. Mole for Windows is installed as a git checkout.' 'Yellow'
        Say '   Install Git for Windows (winget install --id Git.Git -e), then run this installer again.' 'Yellow'
    } else {
        Say "   Mole is a free, open-source clean-up tool (MIT licence): $($MoleUrl -replace '\.git$', '') (branch: windows)."
        Say "   It installs for $env:USERNAME only, no admin. What it downloads (from github.com only):"
        Say "     1. git clone --depth 1 --branch windows $MoleUrl `"$MoleDir`"   (the scripts, a few MB)"
        Say '     2. git fetch --unshallow --tags   (branch history and version tags, so Mole can find its release)'
        Say "     3. Mole's own install.ps1 -InstallDir `"$MoleDir`" -AddToPath: downloads its prebuilt analyze.exe and"
        Say "        status.exe from Mole's GitHub releases, makes mo.cmd / mole.cmd, adds the folder to your user PATH."
        Say '   Nothing else is changed. Remove it later with: mo remove'
        $moleLog = Join-Path $AppDir "mole-install-$Stamp.log"
        if ($DryRun) {
            Plan "ask 'Install Mole now? [y/N]', then run the 3 steps above with $($git.Source), log to $moleLog"
        } else {
            $go = [bool]$NoPrompt   # -NoPrompt: config.json "mole": true is the consent
            if (-not $go) { $r = Read-Host '   Install Mole now? [y/N]'; $go = ($r -match '^\s*(y|yes)\s*$') }
            if (-not $go) { Say '   skipped (answer was not Y). Run the installer again to add it later.' }
            else {
                New-Item -ItemType Directory -Force -Path $AppDir | Out-Null
                function ML([string]$m) { $l = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m; Add-Content -LiteralPath $moleLog -Value $l -Encoding UTF8; Say "   $m" 'DarkGray' }
                $env:GIT_TERMINAL_PROMPT = '0'; $env:GCM_INTERACTIVE = 'never'   # never a credential popup for a public repo
                $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
                $created = -not (Test-Path -LiteralPath $MoleDir)
                try {
                    ML "start user=$env:USERNAME dir=$MoleDir git=$($git.Source)"
                    $o = & $git.Source clone --depth 1 --branch windows $MoleUrl $MoleDir 2>&1 | ForEach-Object { "$_" }
                    ML "git clone exit=$LASTEXITCODE $($o -join ' | ')"
                    if ($LASTEXITCODE -ne 0) { throw 'git clone failed' }
                    $o = & $git.Source -C $MoleDir fetch --unshallow --tags origin 2>&1 | ForEach-Object { "$_" }
                    ML "git fetch exit=$LASTEXITCODE ($(@($o).Count) lines)"
                    ML ('commit: ' + ((& $git.Source -C $MoleDir log -1 --format='%H %cd' 2>&1) -join ' '))
                    $inst = Join-Path $MoleDir 'install.ps1'
                    if (-not (Test-Path -LiteralPath $inst)) { throw "install.ps1 not found in $MoleDir" }
                    $o = & "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $inst -InstallDir $MoleDir -AddToPath 2>&1 | ForEach-Object { "$_" }
                    ML "install.ps1 exit=$LASTEXITCODE"
                    $o | Where-Object { "$_".Trim() } | ForEach-Object { Add-Content -LiteralPath $moleLog -Value "    $_" -Encoding UTF8 }
                    $mo = Join-Path $MoleDir 'mo.cmd'
                    if (Test-Path -LiteralPath $mo) {
                        $v = (& $mo --version 2>&1 | Select-Object -First 1) -join ''
                        ML "installed: $v"
                        Say "   Mole installed. The app's Mole buttons (Care > Clean-up) show up the next time it opens." 'Green'
                    } else { throw 'mo.cmd was not created' }
                } catch {
                    ML "ERROR: $($_.Exception.Message)"
                    Say "   Mole was not installed: $($_.Exception.Message). Details: $moleLog" 'Yellow'
                    if ($created -and (Test-Path -LiteralPath (Join-Path $MoleDir '.git')) -and -not (Test-Path -LiteralPath (Join-Path $MoleDir 'mo.cmd'))) {
                        Remove-Item -LiteralPath $MoleDir -Recurse -Force -ErrorAction SilentlyContinue   # only the half-made checkout this run created
                    }
                } finally { $ErrorActionPreference = $eap }
            }
        }
    }
}

# =====================================================================================================
# 10. HARIAI ADD-ON (optional, installed separately): detect it, never install it from here
#     HariAI (AI chat, voice orb, notes vault, life importers) has its own repo and installer. When it is present,
#     PC Manager registers its own nightly memory task for the AI chat page (user level, no admin).
# =====================================================================================================
Step '10. HariAI add-on (optional)'
if (-not $HariAI) {
    if ($HariAIFound) { Say '   found, but ignored (-SkipAI or config.json "hariAI": false)' }
    else { Say '   not installed: skipped. PC Manager works without it; install HariAI separately to add the AI pages.' }
} else {
    Say "   found under $(Join-Path $DevDir 'AI'): AI pages are on"
    $regM = Join-Path $ToolsDir 'gift-modules\Register-MemoryTask.ps1'
    if ($DryRun) {
        Plan "register the user task PCManager-Memory with $regM (current user, not elevated, hidden)"
        if (Get-ScheduledTask -TaskName $LegacyMemoryTask -ErrorAction SilentlyContinue) { Plan "remove the legacy task $LegacyMemoryTask (replaced by PCManager-Memory)" }
    } elseif (-not (Test-Path -LiteralPath $regM)) { Say "   PCManager-Memory: script not found ($regM); skipped" 'Yellow' }
    else {
        try {
            $o = & "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $regM 2>&1 | Select-Object -Last 1; Say "   task PCManager-Memory: $o"
            if (Get-ScheduledTask -TaskName $LegacyMemoryTask -ErrorAction SilentlyContinue) {
                Unregister-ScheduledTask -TaskName $LegacyMemoryTask -Confirm:$false -ErrorAction SilentlyContinue; Say "   removed the legacy task $LegacyMemoryTask"
            }
        } catch { Say "   task PCManager-Memory failed: $($_.Exception.Message)" 'Yellow' }
    }
}

Step 'Done'
if ($DryRun) { Say '   Dry run only: nothing was installed or changed.' 'Green' }
else { Say "   Installed. Open '$app' from the desktop. Backups (if any): $BackupDir" 'Green' }
