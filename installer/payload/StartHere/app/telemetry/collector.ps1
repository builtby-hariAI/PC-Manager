#Requires -Version 7.0
<#
  PC Manager - hardware telemetry collector (HWMonitor replacement)
  -----------------------------------------------------------------
  Runs hidden, forever, from the scheduled task "PCManager-Sensors" (elevated, at logon).
  Reads sensors with LibreHardwareMonitorLib 0.9.6 (official NuGet build, PawnIO driver -
  the same library + driver FanControl uses; read-only, never touches fan control).

  Outputs (all next to this script):
    live.json                  every 2 s (atomic temp+rename)
    history\YYYY-MM-DD.csv     every 10 s (10 s averages) - kept forever
    history\archive\YYYY-MM.zip  day CSVs older than 30 days, zipped per month (CSV deleted only after the zip is verified)
    history\daily-summary.csv  min/avg/max per finished day
    sessions.json              gaming sessions (GPU load > 60 % for >= 3 min)
    records.json               all-time records
    blackbox\current.csv       last 10 min of 2 s samples, flushed every 30 s (survives a hard crash)
    crashes\*.json, index.json crash reports (see blackbox.ps1)
    alerts.json                recent alerts (also shown as Windows toasts; see alerts.ps1)
    settings.json              user settings read by the collector ({"alerts":{"enabled":true}})
    state.json                 internal (CSV column layout, in-progress session, last-alive time)
    collector.log              errors / events, rotated at 1 MB

  Switches:
    -Probe          dump every sensor + timings to probe.txt and exit (for diagnostics)
    -Console        also print log lines to the console
    -SimulateCrash  write a fake crash report from the current black box and exit (testing)
    -TestAlert      send one test alert (toast + alerts.json) and exit (testing)
    -StopWithLauncher  started by the task (run-collector.vbs -> run-collector.cmd): exit as soon as that wscript.exe is gone
  Schema: see SCHEMA.md
#>
param(
    [switch]$Probe,
    [switch]$Console,
    [switch]$SimulateCrash,     # test only: writes a fake crash record (id ends in _SIMULATED) and exits
    [switch]$TestAlert,         # test only: sends one test toast/alert and exits
    # DATA folder (user-writable). CODE lives in C:\Program Files\PCManager\telemetry (admin-only) - see setup-elevated.ps1
    # Default: this script's own folder (the source copy in Start Here\app\telemetry). The Program Files copy always gets -DataDir from launch.cmd.
    [string]$DataDir = $PSScriptRoot,
    [switch]$StopWithLauncher   # set only by run-collector.vbs (the task PCManager-Sensors); see "stop with the task" below
)

# PSModulePath hardening: only PowerShell 7's own modules (the task runs elevated; a user-writable module must never be loaded). Autoloading off, imports by absolute $PSHOME path.
$env:PSModulePath = "$PSHOME\Modules;$([Environment]::GetFolderPath('System'))\WindowsPowerShell\v1.0\Modules"; $PSModuleAutoLoadingPreference = 'None'
# The import path is a plain string: with autoloading off, Join-Path (Microsoft.PowerShell.Management) does not exist until that module is imported.
foreach ($m in 'Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Security') { Import-Module -Name "$PSHOME\Modules\$m\$m.psd1" -ErrorAction Stop }

$ErrorActionPreference = 'Stop'
Set-StrictMode -Off

# ------------------------------------------------------------------ constants
$Version        = '1.0.0'
$CodeRoot       = $PSScriptRoot
$Root           = $DataDir
$LibDir         = Join-Path $CodeRoot 'lib'
$HistDir        = Join-Path $Root 'history'
$LivePath       = Join-Path $Root 'live.json'
$SessionsPath   = Join-Path $Root 'sessions.json'
$RecordsPath    = Join-Path $Root 'records.json'
$StatePath      = Join-Path $Root 'state.json'
$LogPath        = Join-Path $Root 'collector.log'
$SummaryPath    = Join-Path $HistDir 'daily-summary.csv'

$TickSec            = 2
$CsvEveryTicks      = 5        # 5 x 2 s = 10 s
$RawKeepDays        = 30
$ArchiveDir         = Join-Path $HistDir 'archive'
$StorageWarnBytes   = 5GB      # never delete history; just warn in live.json above this
$LogMaxBytes        = 1MB
$SessionLoadPct     = 60
$SessionMinSec      = 180
$SessionGraceSec    = 30       # short dips below 60 % (loading screens) don't end a session
$SleepGapSec        = 15       # a tick gap bigger than this = sleep/hibernate/resume
$MaxSessionsKept    = 5000
$ForegroundIgnore   = @('explorer','pwsh','powershell','conhost','ApplicationFrameHost','ShellExperienceHost',
                        'SearchHost','StartMenuExperienceHost','LockApp','dwm','TextInputHost','Idle','FanControl',
                        'Taskmgr','SystemSettings','WindowsTerminal','OpenConsole','Claude','msedge')


# ------------------------------------------------------------------ reparse-point guard (the data dir is user-writable;
# this process is elevated, so never write/append/delete through a symlink or junction planted there)
function Test-Reparse([string]$p) {
    try {
        foreach ($i in @([IO.FileInfo]::new($p), [IO.DirectoryInfo]::new($p))) {
            if ($i.Exists -and (($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { return $true }
        }
    } catch { return $true }
    return $false
}
# EVERY component from the drive root down to the path is checked (not just the leaf and its parent): a swapped grandparent (ProgramData\PCManager -> junction)
# would otherwise redirect all writes. Existing components only; a not-yet-created leaf is fine.
function Test-ChainReparse([string]$p) {
    $x = [IO.Path]::GetFullPath($p)
    while ($x) {
        if (Test-Reparse $x) { return $x }
        $up = [IO.Path]::GetDirectoryName($x)
        if (-not $up -or $up -eq $x) { break }
        $x = $up
    }
    return $null
}
function Assert-Safe([string]$p) {
    $hit = Test-ChainReparse $p
    if ($hit) { throw "refusing reparse point: $hit (in the path of $p)" }
}
# Elevated: the data folder (and its parent) must be owned by Administrators/SYSTEM, i.e. created by the installer, never pre-created by a user.
# settings.json, state.json and records.json are read back from here, so a user-owned tree must not be trusted.
function Test-AdminOwned([string]$d) {
    try {
        $sid = (Get-Acl -LiteralPath $d).GetOwner([System.Security.Principal.SecurityIdentifier]).Value
        return (@('S-1-5-32-544', 'S-1-5-18') -contains $sid)
    } catch { return $false }
}
$IsElevated = $false
try { $IsElevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } catch { }
foreach ($d in @($Root, $HistDir, (Join-Path $HistDir 'archive'), (Join-Path $Root 'blackbox'), (Join-Path $Root 'crashes'))) {
    if (Test-ChainReparse $d) { exit 3 }
}
if ($IsElevated -and -not ((Test-AdminOwned $Root) -and (Test-AdminOwned ([IO.Path]::GetDirectoryName($Root))))) { exit 4 }
New-Item -ItemType Directory -Force -Path $HistDir | Out-Null
if (Test-ChainReparse $HistDir) { exit 3 }

# ------------------------------------------------------------------ logging
$script:LastLogMsg = @{}
function Write-Log([string]$Level, [string]$Msg) {
    try {
        # throttle identical messages to once per 5 minutes
        $key = "$Level|$Msg"
        $now = [DateTime]::UtcNow
        if ($script:LastLogMsg.ContainsKey($key) -and ($now - $script:LastLogMsg[$key]).TotalSeconds -lt 300) { return }
        $script:LastLogMsg[$key] = $now
        if ($script:LastLogMsg.Count -gt 200) { $script:LastLogMsg.Clear() }

        Assert-Safe $LogPath; Assert-Safe "$LogPath.1"
        $fi = [IO.FileInfo]::new($LogPath)
        if ($fi.Exists -and $fi.Length -gt $LogMaxBytes) {
            $old = "$LogPath.1"
            if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Force }
            Move-Item -LiteralPath $LogPath -Destination $old -Force
        }
        $line = '{0} [{1}] {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level, $Msg
        [IO.File]::AppendAllText($LogPath, $line + [Environment]::NewLine)
        if ($Console) { Write-Host $line }
    } catch { }
}

# ------------------------------------------------------------------ helpers
function NowIso { (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz') }

function Write-Atomic([string]$Path, [string]$Text) {
    $tmp = "$Path.tmp"
    Assert-Safe $Path; Assert-Safe $tmp
    [IO.File]::WriteAllText($tmp, $Text, [Text.UTF8Encoding]::new($false))
    for ($i = 0; $i -lt 5; $i++) {
        try { [IO.File]::Move($tmp, $Path, $true); return }
        catch { Start-Sleep -Milliseconds 40 }   # a reader may hold the file for a moment
    }
    Write-Log 'WARN' "atomic rename failed for $Path"
}

function Read-JsonFile([string]$Path) {
    try {
        if (Test-Path -LiteralPath $Path) {
            $t = [IO.File]::ReadAllText($Path)
            if ($t.Trim()) { return ($t | ConvertFrom-Json -AsHashtable -Depth 20) }
        }
    } catch {
        Write-Log 'WARN' "could not parse $([IO.Path]::GetFileName($Path)): $($_.Exception.Message) - copied to .bad"
        try { Assert-Safe "$Path.bad"; [IO.File]::Copy($Path, "$Path.bad", $true) } catch { }
    }
    return $null
}

function SVal($s, [int]$digits = 1) {
    # sensor value -> rounded double or $null
    if ($null -eq $s) { return $null }
    $v = $s.Value
    if ($null -eq $v) { return $null }
    $d = [double]$v
    if ([double]::IsNaN($d) -or [double]::IsInfinity($d)) { return $null }
    return [math]::Round($d, $digits)
}

function TVal($s) { $v = SVal $s; if ($null -ne $v -and $v -le 0) { return $null }; return $v }   # temps/power: <= 0 means not read

function N($v, [int]$digits = 1) {
    if ($null -eq $v) { return $null }
    $d = [double]$v
    if ([double]::IsNaN($d) -or [double]::IsInfinity($d)) { return $null }
    return [math]::Round($d, $digits)
}

function First-Sensor($hw, [string]$type, [string]$pattern) {
    if ($null -eq $hw) { return $null }
    foreach ($s in $hw.Sensors) {
        if ($s.SensorType.ToString() -eq $type -and $s.Name -match $pattern) { return $s }
    }
    return $null
}

function Safe-Name([string]$n) { ($n -replace '[^A-Za-z0-9]+', '_').Trim('_').ToLowerInvariant() }

# ------------------------------------------------------------------ native helpers (no C# compiler, low memory)
$script:Native = $null
try {
    $an = [Reflection.AssemblyName]::new('HGNative')
    $ab = [Reflection.Emit.AssemblyBuilder]::DefineDynamicAssembly($an, [Reflection.Emit.AssemblyBuilderAccess]::Run)
    $mb = $ab.DefineDynamicModule('HGNative')
    $tb = $mb.DefineType('HGNative.Win32', [Reflection.TypeAttributes]'Public, Class, Sealed, Abstract')
    $defs = @(
        @('GetForegroundWindow',        'user32.dll',   [IntPtr], [Type[]]@()),
        @('GetWindowThreadProcessId',   'user32.dll',   [UInt32], [Type[]]@([IntPtr], [UInt32].MakeByRefType())),
        @('SetProcessWorkingSetSize',   'kernel32.dll', [bool],   [Type[]]@([IntPtr], [IntPtr], [IntPtr])),
        @('OpenProcess',                'kernel32.dll', [IntPtr], [Type[]]@([UInt32], [bool], [UInt32])),
        @('CloseHandle',                'kernel32.dll', [bool],   [Type[]]@([IntPtr])),
        @('QueryFullProcessImageNameW', 'kernel32.dll', [bool],   [Type[]]@([IntPtr], [UInt32], [Text.StringBuilder], [UInt32].MakeByRefType())),
        @('GlobalMemoryStatusEx',       'kernel32.dll', [bool],   [Type[]]@([IntPtr])),
        # NVIDIA NVML (ships with the driver in System32) - microsecond-cheap GPU reads, used every 2 s
        @('nvmlInit_v2',                     'nvml.dll', [int], [Type[]]@()),
        @('nvmlDeviceGetHandleByIndex_v2',   'nvml.dll', [int], [Type[]]@([UInt32], [IntPtr].MakeByRefType())),
        @('nvmlDeviceGetTemperature',        'nvml.dll', [int], [Type[]]@([IntPtr], [int], [UInt32].MakeByRefType())),
        @('nvmlDeviceGetUtilizationRates',   'nvml.dll', [int], [Type[]]@([IntPtr], [UInt64].MakeByRefType())),
        @('nvmlDeviceGetPowerUsage',         'nvml.dll', [int], [Type[]]@([IntPtr], [UInt32].MakeByRefType())),
        @('nvmlDeviceGetEnforcedPowerLimit', 'nvml.dll', [int], [Type[]]@([IntPtr], [UInt32].MakeByRefType())),
        @('nvmlDeviceGetClockInfo',          'nvml.dll', [int], [Type[]]@([IntPtr], [int], [UInt32].MakeByRefType())),
        @('nvmlDeviceGetMemoryInfo',         'nvml.dll', [int], [Type[]]@([IntPtr], [IntPtr])),
        @('nvmlDeviceGetNumFans',            'nvml.dll', [int], [Type[]]@([IntPtr], [UInt32].MakeByRefType())),
        @('nvmlDeviceGetFanSpeed_v2',        'nvml.dll', [int], [Type[]]@([IntPtr], [UInt32], [UInt32].MakeByRefType())),
        @('nvmlDeviceGetFanSpeedRPM',        'nvml.dll', [int], [Type[]]@([IntPtr], [IntPtr])),
        @('nvmlDeviceGetName',               'nvml.dll', [int], [Type[]]@([IntPtr], [IntPtr], [UInt32]))
    )
    foreach ($d in $defs) {
        $m = $tb.DefinePInvokeMethod($d[0], $d[1], [Reflection.MethodAttributes]'Public, Static, PinvokeImpl, HideBySig',
            [Reflection.CallingConventions]::Standard, $d[2], $d[3],
            [Runtime.InteropServices.CallingConvention]::Winapi, [Runtime.InteropServices.CharSet]::Unicode)
        $m.SetImplementationFlags([Reflection.MethodImplAttributes]::PreserveSig)
    }
    $script:Native = $tb.CreateType()
} catch { Write-Log 'WARN' "native helpers unavailable: $($_.Exception.Message)" }

$script:TitleCache = @{}   # process name -> launcher id (kept in memory only; never a game title)
function Get-LauncherId([string]$path) {
    # Hard rule: no game titles are stored. Only the store/launcher the exe lives under, else 'game'.
    if (-not $path) { return 'game' }
    $p = $path.ToLowerInvariant()
    if ($p -like '*\steamapps\*' -or $p -like '*\steam\*') { return 'steam' }
    if ($p -like '*\epic games\*') { return 'epic' }
    if ($p -like '*\xboxgames\*' -or $p -like '*\windowsapps\*') { return 'xbox' }
    if ($p -like '*\ea games\*' -or $p -like '*\electronic arts\*') { return 'ea' }
    if ($p -like '*\ubisoft\*') { return 'ubisoft' }
    if ($p -like '*\battle.net\*' -or $p -like '*\blizzard*') { return 'battlenet' }
    if ($p -like '*\gog galaxy\*' -or $p -like '*\gog games\*') { return 'gog' }
    if ($p -like '*\riot games\*') { return 'riot' }
    return 'game'
}
function Get-Foreground {
    # returns @{ name = '<process>'; title = $null; launcher = 'steam'|'epic'|...|'game' } or $null
    # name stays in memory only (ForegroundIgnore check); it is never written to disk.
    if (-not $script:Native) { return $null }
    try {
        $h = $script:Native::GetForegroundWindow()
        if ($h -eq [IntPtr]::Zero) { return $null }
        [uint32]$fpid = 0
        [void]$script:Native::GetWindowThreadProcessId($h, [ref]$fpid)
        if ($fpid -eq 0) { return $null }
        if ($fpid -eq $script:FgPid -and $script:FgLast) { return $script:FgLast }   # same window as last tick: no lookup
        $p = [Diagnostics.Process]::GetProcessById([int]$fpid)
        $name = $p.ProcessName
        $p.Dispose()
        if (-not $script:TitleCache.ContainsKey($name)) {
            $launcher = 'game'
            # PROCESS_QUERY_LIMITED_INFORMATION only - anti-cheat friendly, no memory reads
            $hp = $script:Native::OpenProcess(0x1000, $false, $fpid)
            if ($hp -ne [IntPtr]::Zero) {
                try {
                    $sb = [Text.StringBuilder]::new(1024); [uint32]$len = 1024
                    if ($script:Native::QueryFullProcessImageNameW($hp, 0, $sb, [ref]$len)) { $launcher = Get-LauncherId $sb.ToString() }
                } catch { } finally { [void]$script:Native::CloseHandle($hp) }
            }
            if ($script:TitleCache.Count -gt 500) { $script:TitleCache.Clear() }
            $script:TitleCache[$name] = $launcher
        }
        $script:FgPid = $fpid
        $script:FgLast = @{ name = $name; title = $null; launcher = $script:TitleCache[$name] }
        return $script:FgLast
    } catch { return $null }
}

# ------------------------------------------------------------------ NVML (GPU every 2 s without LHM's expensive D3D poll)
$script:Nvml = $null
function Init-Nvml {
    if (-not $script:Native) { return }
    try {
        if ($script:Native::nvmlInit_v2() -ne 0) { return }
        $h = [IntPtr]::Zero
        if ($script:Native::nvmlDeviceGetHandleByIndex_v2(0, [ref]$h) -ne 0) { return }
        $buf = [Runtime.InteropServices.Marshal]::AllocHGlobal(128)
        [uint32]$nf = 0; [void]$script:Native::nvmlDeviceGetNumFans($h, [ref]$nf)
        $name = $null
        if ($script:Native::nvmlDeviceGetName($h, $buf, 96) -eq 0) { $name = [Runtime.InteropServices.Marshal]::PtrToStringAnsi($buf) }
        $script:Nvml = @{ dev = $h; buf = $buf; fans = [int]$nf; name = $name; rpmOk = $true }
        Write-Log 'INFO' "NVML ready: $name, $nf fan(s)"
    } catch { Write-Log 'WARN' "NVML unavailable: $($_.Exception.Message)"; $script:Nvml = $null }
}
function Read-Nvml {
    $n = $script:Nvml; $X = $script:Native; $h = $n.dev; $M = [Runtime.InteropServices.Marshal]
    $r = @{}
    [uint32]$v = 0
    if ($X::nvmlDeviceGetTemperature($h, 0, [ref]$v) -eq 0) { $r.temp = [double]$v }
    [uint64]$u = 0
    if ($X::nvmlDeviceGetUtilizationRates($h, [ref]$u) -eq 0) { $r.load = [double][math]::Min(100, [math]::Max(0, [double]([uint64]$u % [uint64]4294967296))) }   # low 32 bits = gpu %
    $v = 0; if ($X::nvmlDeviceGetPowerUsage($h, [ref]$v) -eq 0) { $r.power = [math]::Round($v / 1000, 1) }
    $v = 0; if ($X::nvmlDeviceGetEnforcedPowerLimit($h, [ref]$v) -eq 0) { $r.limit = [math]::Round($v / 1000, 1) }
    $v = 0; if ($X::nvmlDeviceGetClockInfo($h, 0, [ref]$v) -eq 0) { $r.core = [double]$v }
    $v = 0; if ($X::nvmlDeviceGetClockInfo($h, 2, [ref]$v) -eq 0) { $r.mem = [double]$v }
    if ($X::nvmlDeviceGetMemoryInfo($h, $n.buf) -eq 0) {
        $r.vramTotal = [math]::Round($M::ReadInt64($n.buf, 0) / 1MB, 0); $r.vramUsed = [math]::Round($M::ReadInt64($n.buf, 16) / 1MB, 0)
    }
    $fans = @()
    for ($i = 0; $i -lt $n.fans; $i++) {
        $pct = $null; $rpm = $null
        $v = 0; if ($X::nvmlDeviceGetFanSpeed_v2($h, [uint32]$i, [ref]$v) -eq 0) { $pct = [double]$v }
        if ($n.rpmOk) {
            $M::WriteInt32($n.buf, 0, 0x100000C); $M::WriteInt32($n.buf, 4, $i); $M::WriteInt32($n.buf, 8, 0)
            if ($X::nvmlDeviceGetFanSpeedRPM($h, $n.buf) -eq 0) { $rpm = [double]$M::ReadInt32($n.buf, 8) } else { $n.rpmOk = $false }
        }
        $fans += [ordered]@{ name = "GPU Fan $($i + 1)"; rpm = $rpm; pct = $pct }
    }
    $r.fans = $fans
    return $r
}

function Get-RamStatus {
    # GlobalMemoryStatusEx: no LHM needed for used/total RAM
    $buf = $script:MemBuf
    if (-not $buf) { $buf = [Runtime.InteropServices.Marshal]::AllocHGlobal(64); $script:MemBuf = $buf }
    [Runtime.InteropServices.Marshal]::WriteInt32($buf, 0, 64)
    if (-not $script:Native::GlobalMemoryStatusEx($buf)) { return $null }
    $tot = [Runtime.InteropServices.Marshal]::ReadInt64($buf, 8); $av = [Runtime.InteropServices.Marshal]::ReadInt64($buf, 16)
    return @{ total = $tot; avail = $av; load = [Runtime.InteropServices.Marshal]::ReadInt32($buf, 4) }
}

function Trim-Memory {
    try {
        [GC]::Collect(2, [GCCollectionMode]::Forced, $true, $true)
        [GC]::WaitForPendingFinalizers()
        if ($script:Native) {
            $self = [Diagnostics.Process]::GetCurrentProcess()
            [void]$script:Native::SetProcessWorkingSetSize($self.Handle, [IntPtr]::new(-1), [IntPtr]::new(-1))
            $self.Dispose()
        }
        $self = [Diagnostics.Process]::GetCurrentProcess()
        $gi = [GC]::GetGCMemoryInfo()
        $script:MemInfo = [ordered]@{
            privateMB = [math]::Round($self.PrivateMemorySize64 / 1MB, 1); workingSetMB = [math]::Round($self.WorkingSet64 / 1MB, 1)
            gcHeapMB = [math]::Round([GC]::GetTotalMemory($false) / 1MB, 1); gcCommittedMB = [math]::Round($gi.TotalCommittedBytes / 1MB, 1)
            cpuSec = [math]::Round($self.TotalProcessorTime.TotalSeconds, 1)
        }
        $self.Dispose()
    } catch { }
}

# ------------------------------------------------------------------ stop with the task
# The task PCManager-Sensors runs wscript.exe (run-collector.vbs) -> cmd.exe (run-collector.cmd) -> this pwsh. The app ends the task with schtasks /end, which
# ends only the top process (wscript); cmd and this elevated process would keep running, and the app (not elevated) cannot end them. So with -StopWithLauncher
# the collector holds a handle to that wscript.exe and exits as soon as it is gone. No launcher found = exit at once: never an elevated poller nobody can stop.
$script:Launcher = $null
if ($StopWithLauncher) {
    try {
        $self = Get-Process -Id $PID
        $c = $self.Parent; $w = $null
        if ($c -and $c.ProcessName -eq 'cmd') { $w = $c.Parent }
        if ($w -and $w.ProcessName -eq 'wscript' -and $w.Path -eq (Join-Path ([Environment]::GetFolderPath('System')) 'wscript.exe') -and $w.StartTime -le $c.StartTime -and $c.StartTime -le $self.StartTime) {
            $null = $w.Handle   # opened now and kept: a later process that reuses the pid is never taken for it
            if (-not $w.HasExited) { $script:Launcher = $w }
        }
    } catch { $script:Launcher = $null }
    if (-not $script:Launcher) { Write-Log 'ERROR' 'started for the task, but its launcher (wscript.exe) was not found - exiting'; exit 5 }
}
function Test-LauncherGone([int]$WaitMs = 0) {
    # waits up to WaitMs; $true = the task's launcher is gone (stop now). Without -StopWithLauncher this is a plain sleep and always $false.
    if (-not $script:Launcher) { if ($WaitMs -gt 0) { Start-Sleep -Milliseconds $WaitMs }; return $false }
    try { return $script:Launcher.WaitForExit($WaitMs) } catch { return $true }
}
function Stop-WithLauncher {
    Write-Log 'INFO' 'the task was ended (launcher gone) - collector exiting'
    try { if ($script:RecordsDirty) { Save-Records } } catch { }
    try { Close-Computer } catch { }
    exit 0
}
# ---- end stop with the task ----

# ------------------------------------------------------------------ single instance
$script:Mutex = $null
if (-not ($Probe -or $SimulateCrash -or $TestAlert)) {
    $created = $false
    foreach ($name in @('Global\PCManager-Sensors-Collector', 'Local\PCManager-Sensors-Collector')) {
        try {
            $script:Mutex = [Threading.Mutex]::new($true, $name, [ref]$created)
            break
        } catch [UnauthorizedAccessException] {
            Write-Log 'INFO' 'another collector instance (different privilege level) is running - exiting'
            exit 0
        } catch { $script:Mutex = $null }
    }
    if ($script:Mutex -and -not $created) {
        try { $got = $script:Mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $got = $true }
        # a task run right after /end (window hidden and shown again): the previous collector notices its launcher is gone within a moment; wait for it
        for ($i = 0; $script:Launcher -and -not $got -and $i -lt 40; $i++) {
            if (Test-LauncherGone 0) { exit 0 }
            try { $got = $script:Mutex.WaitOne(500) } catch [Threading.AbandonedMutexException] { $got = $true }
        }
        if (-not $got) { Write-Log 'INFO' 'another collector instance is already running - exiting'; exit 0 }
    }
}

# ------------------------------------------------------------------ process hygiene
try { [Diagnostics.Process]::GetCurrentProcess().PriorityClass = [Diagnostics.ProcessPriorityClass]::BelowNormal } catch { }
$IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

# ------------------------------------------------------------------ LibreHardwareMonitor
$script:Computer = $null
$script:LhmVersion = $null
function Open-Computer {
    if (-not ('LibreHardwareMonitor.Hardware.Computer' -as [type])) {
        Add-Type -Path (Join-Path $LibDir 'LibreHardwareMonitorLib.dll')
    }
    $script:LhmVersion = [Diagnostics.FileVersionInfo]::GetVersionInfo((Join-Path $LibDir 'LibreHardwareMonitorLib.dll')).FileVersion
    $c = [LibreHardwareMonitor.Hardware.Computer]::new()
    $c.IsCpuEnabled         = $true
    $c.IsGpuEnabled         = $true
    $c.IsMemoryEnabled      = $true
    $c.IsMotherboardEnabled = $true
    $c.IsStorageEnabled     = $true
    $c.IsNetworkEnabled     = $false   # cheaper to read NIC counters directly
    $c.IsControllerEnabled  = $false
    $c.IsPsuEnabled         = $false
    $c.IsBatteryEnabled     = $false
    $c.Open()
    $script:Computer = $c
}
function Close-Computer {
    try { if ($script:Computer) { $script:Computer.Close() } } catch { }
    $script:Computer = $null
}

# ------------------------------------------------------------------ probe mode
if ($Probe) {
    $out = [Collections.Generic.List[string]]::new()
    $sw = [Diagnostics.Stopwatch]::StartNew()
    try { Open-Computer } catch { $out.Add("OPEN FAILED: $($_.Exception)") }
    $out.Add("Probe $(NowIso)  admin=$IsAdmin  lhm=$script:LhmVersion  open=$($sw.ElapsedMilliseconds)ms  pwsh=$($PSVersionTable.PSVersion)")
    if ($script:Computer) {
        foreach ($pass in 1..2) {
            foreach ($hw in $script:Computer.Hardware) {
                $sw.Restart(); $hw.Update(); foreach ($sh in $hw.SubHardware) { $sh.Update() }
                if ($pass -eq 2) { $out.Add("UPDATE $($hw.HardwareType) '$($hw.Name)' $($sw.Elapsed.TotalMilliseconds.ToString('0.0'))ms") }
            }
            Start-Sleep -Seconds 1
        }
        function Dump($hw, $ind) {
            $out.Add("$ind[$($hw.HardwareType)] $($hw.Name)  id=$($hw.Identifier)")
            foreach ($s in $hw.Sensors) { $out.Add("$ind    $($s.SensorType) | $($s.Name) | $($s.Value) | $($s.Identifier)") }
            foreach ($sh in $hw.SubHardware) { Dump $sh "$ind    " }
        }
        foreach ($hw in $script:Computer.Hardware) { Dump $hw '' }
        Close-Computer
    }
    $out | Set-Content -Encoding utf8 -LiteralPath (Join-Path $Root 'probe.txt')
    exit 0
}

# ------------------------------------------------------------------ sensor map (built once, rebuilt on resume / every 10 min)
$script:Map = $null
function Build-Map {
    $m = @{
        cpu = $null; gpu = $null; mb = $null; superio = @(); ram = $null; dimms = @(); storage = @()
        cpuPkgTemp = $null; cpuCcdTemps = @(); cpuLoad = $null; cpuPower = $null; cpuClockAvg = $null
        cores = @(); cpuVolts = @()
        gpuTemp = $null; gpuHot = $null; gpuMemJ = $null; gpuCoreClk = $null; gpuMemClk = $null; gpuLoad = $null
        gpuVramUsed = $null; gpuVramTotal = $null; gpuPower = $null; gpuFans = @(); gpuFanCtl = @()
        mbFans = @(); mbTemps = @(); mbVolts = @()
        ramUsed = $null; ramAvail = $null; ramLoad = $null
        drives = @()
    }
    foreach ($hw in $script:Computer.Hardware) {
        switch ($hw.HardwareType.ToString()) {
            'Cpu'         { if (-not $m.cpu) { $m.cpu = $hw } }
            'GpuNvidia'   { if (-not $m.gpu) { $m.gpu = $hw } }
            'GpuAmd'      { if (-not $m.gpu) { $m.gpu = $hw } }
            'Motherboard' { $m.mb = $hw; $m.superio = @($hw.SubHardware) }
            'Memory'      {
                if ($hw.Identifier.ToString() -eq '/ram' -or $hw.Name -eq 'Total Memory') { $m.ram = $hw }
                elseif ($hw.Identifier.ToString() -eq '/vram' -or $hw.Name -match 'Virtual') { }
                else { $m.dimms += $hw }
            }
            'Storage'     { $m.storage += $hw }
        }
    }
    # update once so sensors exist
    foreach ($hw in @($m.cpu, $m.gpu, $m.mb, $m.ram) + $m.superio + $m.dimms + $m.storage) {
        if ($hw) { try { $hw.Update() } catch { } }
    }

    # CPU
    if ($m.cpu) {
        $m.cpuPkgTemp = First-Sensor $m.cpu 'Temperature' '^Core \(Tctl/Tdie\)$'
        if (-not $m.cpuPkgTemp) { $m.cpuPkgTemp = First-Sensor $m.cpu 'Temperature' 'Package|Tctl|Tdie' }
        $m.cpuCcdTemps = @($m.cpu.Sensors | Where-Object { $_.SensorType.ToString() -eq 'Temperature' -and $_.Name -match '^CCD' })
        $m.cpuLoad     = First-Sensor $m.cpu 'Load'  '^CPU Total$'
        $m.cpuPower    = First-Sensor $m.cpu 'Power' '^Package$'
        $m.cpuClockAvg = First-Sensor $m.cpu 'Clock' '^Cores \(Average\)$'
        $cores = @{}
        foreach ($s in $m.cpu.Sensors) {
            $t = $s.SensorType.ToString()
            if ($t -eq 'Clock' -and $s.Name -match '^Core #(\d+)$') { $k = [int]$matches[1]; if (-not $cores[$k]) { $cores[$k] = @{ n = $k; clk = $null; eff = $null; loads = @(); vid = $null } }; $cores[$k].clk = $s }
            elseif ($t -eq 'Clock' -and $s.Name -match '^Core #(\d+) \(Effective\)$') { $k = [int]$matches[1]; if (-not $cores[$k]) { $cores[$k] = @{ n = $k; clk = $null; eff = $null; loads = @(); vid = $null } }; $cores[$k].eff = $s }
            elseif ($t -eq 'Load' -and $s.Name -match '^CPU Core #(\d+)( Thread #\d+)?$') { $k = [int]$matches[1]; if (-not $cores[$k]) { $cores[$k] = @{ n = $k; clk = $null; eff = $null; loads = @(); vid = $null } }; $cores[$k].loads += $s }
            elseif ($t -eq 'Voltage' -and $s.Name -match '^Core #(\d+) VID$') { $k = [int]$matches[1]; if (-not $cores[$k]) { $cores[$k] = @{ n = $k; clk = $null; eff = $null; loads = @(); vid = $null } }; $cores[$k].vid = $s }
            elseif ($t -eq 'Voltage') { $m.cpuVolts += $s }
        }
        $m.cores = @($cores.Keys | Sort-Object | ForEach-Object { $cores[$_] })
    }
    # GPU
    if ($m.gpu) {
        $m.gpuTemp     = First-Sensor $m.gpu 'Temperature' '^GPU Core$'
        $m.gpuHot      = First-Sensor $m.gpu 'Temperature' 'Hot ?Spot'
        $m.gpuMemJ     = First-Sensor $m.gpu 'Temperature' 'Memory Junction'
        $m.gpuCoreClk  = First-Sensor $m.gpu 'Clock' '^GPU Core$'
        $m.gpuMemClk   = First-Sensor $m.gpu 'Clock' '^GPU Memory$'
        $m.gpuLoad     = First-Sensor $m.gpu 'Load' '^GPU Core$'
        $m.gpuVramUsed = First-Sensor $m.gpu 'SmallData' '^GPU Memory Used$'
        $m.gpuVramTotal= First-Sensor $m.gpu 'SmallData' '^GPU Memory Total$'
        $m.gpuPower    = First-Sensor $m.gpu 'Power' '^GPU Package$'
        if (-not $m.gpuPower) { $m.gpuPower = First-Sensor $m.gpu 'Power' 'GPU' }
        $m.gpuFans     = @($m.gpu.Sensors | Where-Object { $_.SensorType.ToString() -eq 'Fan' })
        $m.gpuFanCtl   = @($m.gpu.Sensors | Where-Object { $_.SensorType.ToString() -eq 'Control' })
    }
    # Motherboard (Super I/O chips are sub-hardware)
    foreach ($sio in $m.superio) {
        $ctl = @{}
        foreach ($s in $sio.Sensors) { if ($s.SensorType.ToString() -eq 'Control') { $ctl[$s.Index] = $s } }
        foreach ($s in $sio.Sensors) {
            switch ($s.SensorType.ToString()) {
                'Fan'         { $m.mbFans  += @{ s = $s; ctl = $ctl[$s.Index] } }
                'Temperature' { $m.mbTemps += $s }
                'Voltage'     { $m.mbVolts += $s }
            }
        }
    }
    # RAM
    if ($m.ram) {
        $m.ramUsed  = First-Sensor $m.ram 'Data' '^Memory Used$'
        $m.ramAvail = First-Sensor $m.ram 'Data' '^Memory Available$'
        $m.ramLoad  = First-Sensor $m.ram 'Load' '^Memory$'
    }
    # Drives -> letters
    $letters = Get-DriveLetterMap
    foreach ($st in $m.storage) {
        $d = @{
            hw = $st; name = $st.Name; letters = @()
            temp   = First-Sensor $st 'Temperature' '.'
            life   = First-Sensor $st 'Level' 'Remaining Life|^Life'
            used   = First-Sensor $st 'Level' '^Percentage Used$'
            spare  = First-Sensor $st 'Level' '^Available Spare$'
            dw     = First-Sensor $st 'Data' 'Data Written|Total Bytes Written|Host Writes'
            dr     = First-Sensor $st 'Data' 'Data Read|Total Bytes Read|Host Reads'
            rrate  = First-Sensor $st 'Throughput' 'Read Rate'
            wrate  = First-Sensor $st 'Throughput' 'Write Rate'
        }
        $key = $st.Name.Trim().ToUpperInvariant()
        foreach ($k in $letters.Keys) {
            if ($k -eq $key -or $k.Contains($key) -or $key.Contains($k)) { $d.letters = @($letters[$k]); break }
        }
        $m.drives += $d
    }
    $script:Map = $m
    $script:MapBuiltAt = [DateTime]::UtcNow
}

function Get-DriveLetterMap {
    # FriendlyName (upper) -> @('C:', ...) using Windows Storage WMI (System.Management already loaded by LHM)
    $res = @{}
    try {
        $scope = 'root\Microsoft\Windows\Storage'
        $disks = @{}
        $q1 = [Management.ManagementObjectSearcher]::new($scope, 'SELECT Number, FriendlyName, Model FROM MSFT_Disk')
        foreach ($d in $q1.Get()) {
            $nm = if ($d['FriendlyName']) { [string]$d['FriendlyName'] } else { [string]$d['Model'] }
            $disks[[int]$d['Number']] = $nm.Trim().ToUpperInvariant()
            $d.Dispose()
        }
        $q1.Dispose()
        $q2 = [Management.ManagementObjectSearcher]::new($scope, 'SELECT DiskNumber, DriveLetter FROM MSFT_Partition')
        foreach ($p in $q2.Get()) {
            $dl = $p['DriveLetter']
            if ($dl -and [int][char]$dl -ne 0) {
                $nm = $disks[[int]$p['DiskNumber']]
                if ($nm) { if (-not $res[$nm]) { $res[$nm] = [Collections.Generic.List[string]]::new() }; $res[$nm].Add("$([char]$dl):") }
            }
            $p.Dispose()
        }
        $q2.Dispose()
    } catch { Write-Log 'WARN' "drive letter map failed: $($_.Exception.Message)" }
    $out = @{}
    foreach ($k in $res.Keys) { $out[$k] = @($res[$k] | Sort-Object) }
    return $out
}

# ------------------------------------------------------------------ nvidia-smi (fallback + power limit)
$script:NvSmi = $null
foreach ($p in @("$env:WINDIR\System32\nvidia-smi.exe", "$env:ProgramFiles\NVIDIA Corporation\NVSMI\nvidia-smi.exe")) {
    if (Test-Path -LiteralPath $p) { $script:NvSmi = $p; break }
}
function Invoke-NvSmi([string]$fields) {
    if (-not $script:NvSmi) { return $null }
    try {
        $psi = [Diagnostics.ProcessStartInfo]::new($script:NvSmi, "--query-gpu=$fields --format=csv,noheader,nounits -i 0")
        $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.CreateNoWindow = $true
        $pr = [Diagnostics.Process]::Start($psi)
        $task = $pr.StandardOutput.ReadToEndAsync()
        if (-not $pr.WaitForExit(3000)) { try { $pr.Kill() } catch { } }
        $txt = if ($task.Wait(500)) { $task.Result } else { '' }
        $pr.Dispose()
        $vals = $txt.Trim() -split '\s*,\s*'
        $names = $fields -split ','
        $h = @{}
        for ($i = 0; $i -lt $names.Count; $i++) {
            $v = if ($i -lt $vals.Count) { $vals[$i] } else { $null }
            $d = 0.0
            $h[$names[$i]] = if ($v -and [double]::TryParse($v, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d)) { $d } else { $null }
        }
        return $h
    } catch { Write-Log 'WARN' "nvidia-smi failed: $($_.Exception.Message)"; return $null }
}
$script:GpuPowerLimit = $null
$script:GpuPowerLimitAt = [DateTime]::MinValue
$script:GpuNvName = $null

# ------------------------------------------------------------------ network + drive space
$script:NetPrev = $null
function Get-NetTotals {
    $rx = [long]0; $tx = [long]0
    foreach ($ni in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
        try {
            if ($ni.OperationalStatus -ne 'Up') { continue }
            $t = $ni.NetworkInterfaceType.ToString()
            if ($t -eq 'Loopback' -or $t -eq 'Tunnel') { continue }
            if ($ni.Description -match 'Hyper-V|Virtual|VMware|VirtualBox|TAP-|WireGuard|Loopback|Bluetooth|WAN Miniport' -or $ni.Name -match '^vEthernet') { continue }
            $st = $ni.GetIPStatistics()
            $rx += $st.BytesReceived; $tx += $st.BytesSent
        } catch { }
    }
    return @{ rx = $rx; tx = $tx; t = [Diagnostics.Stopwatch]::GetTimestamp() }
}

$script:SpaceCache = @{}
function Get-Space([string]$letter) {
    try {
        $di = [IO.DriveInfo]::new($letter)
        if (-not $di.IsReady) { return $null }
        return @{ total = $di.TotalSize; free = $di.AvailableFreeSpace }
    } catch { return $null }
}

# ------------------------------------------------------------------ persistent state
$script:State = Read-JsonFile $StatePath
if (-not $script:State) { $script:State = @{} }
$script:Records = Read-JsonFile $RecordsPath
if (-not $script:Records) {
    $script:Records = [ordered]@{
        since            = NowIso
        updated          = NowIso
        maxCpuTemp       = @{ value = $null; date = $null }
        maxGpuTemp       = @{ value = $null; date = $null }
        maxGpuPower      = @{ value = $null; date = $null }
        totalUptimeHours = @{ value = 0.0;   date = NowIso }
        totalGamingHours = @{ value = 0.0;   date = NowIso }
        longestSession   = @{ value = $null; date = $null; game = $null; gameTitle = $null }
        mostPlayedGame   = @{ value = $null; date = $null; hours = $null; gameTitle = $null }
        games            = @{}
    }
}
foreach ($k in 'maxCpuTemp','maxGpuTemp','maxGpuPower','longestSession','mostPlayedGame') { if (-not $script:Records[$k]) { $script:Records[$k] = @{ value = $null; date = $null } } }
foreach ($k in 'totalUptimeHours','totalGamingHours') { if (-not $script:Records[$k]) { $script:Records[$k] = @{ value = 0.0; date = NowIso } } }
if (-not $script:Records['games']) { $script:Records['games'] = @{} }
$script:RecordsDirty = $false
$script:RecordsSavedAt = [DateTime]::UtcNow

function Save-Records {
    $script:Records['updated'] = NowIso
    Write-Atomic $RecordsPath ($script:Records | ConvertTo-Json -Depth 8)
    $script:RecordsDirty = $false
    $script:RecordsSavedAt = [DateTime]::UtcNow
}
function Save-State { Write-Atomic $StatePath ($script:State | ConvertTo-Json -Depth 8 -Compress) }

function Check-Max([string]$key, $val, [double]$lo, [double]$hi) {
    if ($null -eq $val -or $val -lt $lo -or $val -gt $hi) { return }
    $r = $script:Records[$key]
    if ($null -eq $r['value'] -or $val -gt [double]$r['value']) {
        $r['value'] = $val; $r['date'] = NowIso; $script:RecordsDirty = $true
    }
}

# ------------------------------------------------------------------ sessions
$script:Sess = $null   # in-progress candidate/active session (hashtable)

function New-Sess([DateTime]$now) {
    return @{ start = $now; lastAbove = $now; lastTick = $now; n = 0
              cpuSum = 0.0; cpuN = 0; cpuMax = $null; gpuSum = 0.0; gpuN = 0; gpuMax = $null
              pwrSum = 0.0; pwrN = 0; loadSum = 0.0; loadN = 0; fg = @{}; titles = @{} }
}
function Sess-Add($s, $cpuT, $gpuT, $gpuP, $gpuL, $fg) {
    $s.n++
    if ($null -ne $cpuT) { $s.cpuSum += $cpuT; $s.cpuN++; if ($null -eq $s.cpuMax -or $cpuT -gt $s.cpuMax) { $s.cpuMax = $cpuT } }
    if ($null -ne $gpuT) { $s.gpuSum += $gpuT; $s.gpuN++; if ($null -eq $s.gpuMax -or $gpuT -gt $s.gpuMax) { $s.gpuMax = $gpuT } }
    if ($null -ne $gpuP) { $s.pwrSum += $gpuP; $s.pwrN++ }
    if ($null -ne $gpuL) { $s.loadSum += $gpuL; $s.loadN++ }
    if ($fg -and $fg.name -and ($ForegroundIgnore -notcontains $fg.name)) {
        # counted by launcher id only ('steam', 'epic', ... or 'game'); no process name or title is kept
        $lk = if ($fg.launcher) { [string]$fg.launcher } else { 'game' }
        $s.fg[$lk] = 1 + [int]$s.fg[$lk]
    }
}
function Sess-Game($s) {
    # name = launcher id or 'game'/'unknown'; title is always $null (hard rule: no game titles stored)
    if ($s.fg.Count -eq 0) { return @{ name = 'unknown'; title = $null } }
    $best = ($s.fg.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 1).Key
    return @{ name = $best; title = $null }
}
function Sess-Snapshot($s, [DateTime]$end) {
    $g = Sess-Game $s
    $dur = ($end - $s.start).TotalSeconds
    return [ordered]@{
        start       = $s.start.ToString('yyyy-MM-ddTHH:mm:sszzz')
        end         = $end.ToString('yyyy-MM-ddTHH:mm:sszzz')
        durationMin = [math]::Round($dur / 60, 1)
        game        = $g.name
        gameTitle   = $g.title
        cpuTempAvg  = if ($s.cpuN) { [math]::Round($s.cpuSum / $s.cpuN, 1) } else { $null }
        cpuTempMax  = $s.cpuMax
        gpuTempAvg  = if ($s.gpuN) { [math]::Round($s.gpuSum / $s.gpuN, 1) } else { $null }
        gpuTempMax  = $s.gpuMax
        gpuPowerAvg = if ($s.pwrN) { [math]::Round($s.pwrSum / $s.pwrN, 1) } else { $null }
        gpuLoadAvg  = if ($s.loadN) { [math]::Round($s.loadSum / $s.loadN, 1) } else { $null }
    }
}
function Finish-Sess([DateTime]$end) {
    $s = $script:Sess
    $script:Sess = $null
    $script:State.Remove('activeSession')
    if (-not $s) { return }
    $dur = ($end - $s.start).TotalSeconds
    if ($dur -lt $SessionMinSec) { return }
    $rec = Sess-Snapshot $s $end
    Add-SessionRecord $rec
}
function Add-SessionRecord($rec) {
    try {
        $list = [Collections.Generic.List[object]]::new()
        $existing = Read-JsonFile $SessionsPath
        if ($existing) { foreach ($e in @($existing)) { $list.Add($e) } }
        $list.Add($rec)
        while ($list.Count -gt $MaxSessionsKept) { $list.RemoveAt(0) }
        Write-Atomic $SessionsPath (ConvertTo-Json -InputObject @($list) -Depth 6)

        $hrs = [double]$rec.durationMin / 60
        $R = $script:Records
        $R.totalGamingHours.value = [math]::Round([double]$R.totalGamingHours.value + $hrs, 3)
        $R.totalGamingHours.date  = $rec.end
        if ($null -eq $R.longestSession.value -or [double]$rec.durationMin -gt [double]$R.longestSession.value) {
            $R.longestSession = @{ value = $rec.durationMin; date = $rec.start; game = $rec.game; gameTitle = $rec.gameTitle }
        }
        $gk = $rec.game
        if (-not $R.games[$gk]) { $R.games[$gk] = @{ hours = 0.0; sessions = 0; lastPlayed = $null; title = $rec.gameTitle } }
        $R.games[$gk].hours = [math]::Round([double]$R.games[$gk].hours + $hrs, 3)
        $R.games[$gk].sessions = 1 + [int]$R.games[$gk].sessions
        $R.games[$gk].lastPlayed = $rec.end
        $R.games[$gk].title = $null   # never store a game title
        $top = $R.games.GetEnumerator() | Where-Object { $_.Key -ne 'unknown' } | Sort-Object { [double]$_.Value.hours } -Descending | Select-Object -First 1
        if (-not $top) { $top = $R.games.GetEnumerator() | Sort-Object { [double]$_.Value.hours } -Descending | Select-Object -First 1 }
        if ($top) { $R.mostPlayedGame = @{ value = $top.Key; hours = [math]::Round([double]$top.Value.hours, 2); date = $top.Value.lastPlayed; gameTitle = $null } }
        Save-Records
        Write-Log 'INFO' "session recorded: $($rec.game) $($rec.durationMin) min"
    } catch { Write-Log 'ERROR' "session save failed: $($_.Exception.Message)" }
}

# a session that was running when the collector stopped (crash/reboot) is finalised at its last seen time
if ($script:State['activeSession']) {
    try {
        $a = $script:State['activeSession']
        if ([double]$a.durationMin * 60 -ge $SessionMinSec) { Add-SessionRecord $a; Write-Log 'INFO' 'recovered unfinished session from previous run' }
    } catch { }
    $script:State.Remove('activeSession')
}

# ------------------------------------------------------------------ CSV history
$script:CsvCols = $null
$script:Acc = @{}
function Init-CsvCols {
    $hasFans = $script:Map.mbFans.Count -gt 0
    if ($script:State['csvColumns']) {
        $saved = @($script:State['csvColumns'])
        # keep the saved layout, unless it was made without admin rights (no fan columns) and fans are visible now
        if (-not ($hasFans -and -not ($saved -like 'fan_*'))) { $script:CsvCols = $saved; return }
        $todayCsv = Join-Path $HistDir ((Get-Date).ToString('yyyy-MM-dd') + '.csv')
        if ([IO.File]::Exists($todayCsv)) { Move-Item -LiteralPath $todayCsv -Destination ($todayCsv -replace '\.csv$', ('.layout-' + (Get-Date).ToString('HHmmss') + '.csv')) -Force }
    }
    $cols = [Collections.Generic.List[string]]::new()
    foreach ($c in 'cpu_temp','cpu_load','cpu_power','gpu_temp','gpu_load','gpu_power','gpu_vram_used_mb','ram_used_gb','net_up_kbps','net_down_kbps') { $cols.Add($c) }
    $seen = @{}
    foreach ($f in $script:Map.mbFans) { $c = 'fan_' + (Safe-Name $f.s.Name); if (-not $seen[$c]) { $seen[$c] = 1; $cols.Add($c) } }
    foreach ($f in $script:Map.gpuFans) { $c = 'gpu_' + (Safe-Name $f.Name); if (-not $c.EndsWith('_rpm')) { $c += '_rpm' }; if (-not $seen[$c]) { $seen[$c] = 1; $cols.Add($c) } }
    $i = 0
    foreach ($d in $script:Map.drives) {
        $tag = if ($d.letters.Count) { ($d.letters[0] -replace ':', '').ToLowerInvariant() } else { "disk$i" }
        $c = "drive_${tag}_temp"; if (-not $seen[$c]) { $seen[$c] = 1; $cols.Add($c) }
        $i++
    }
    $script:CsvCols = @($cols)
    $script:State['csvColumns'] = $script:CsvCols
    Save-State
}
function Acc-Add([string]$col, $v) {
    if ($null -eq $v) { return }
    $a = $script:Acc[$col]
    if (-not $a) { $a = @(0.0, 0); $script:Acc[$col] = $a }
    $a[0] += [double]$v; $a[1]++
}
function Write-CsvRow([DateTime]$now) {
    $file = Join-Path $HistDir ($now.ToString('yyyy-MM-dd') + '.csv')
    $sb = [Text.StringBuilder]::new()
    if (-not [IO.File]::Exists($file)) { [void]$sb.AppendLine('timestamp,' + ($script:CsvCols -join ',')) }
    [void]$sb.Append($now.ToString('yyyy-MM-ddTHH:mm:ss'))
    $inv = [Globalization.CultureInfo]::InvariantCulture
    foreach ($c in $script:CsvCols) {
        [void]$sb.Append(',')
        $a = $script:Acc[$c]
        if ($a -and $a[1] -gt 0) {
            $digits = if ($c -like 'fan_*' -or $c -like '*_rpm' -or $c -like '*_mb' -or $c -like 'net_*') { 0 } else { 1 }
            [void]$sb.Append(([math]::Round($a[0] / $a[1], $digits)).ToString($inv))
        }
    }
    [void]$sb.AppendLine()
    Assert-Safe $file
    [IO.File]::AppendAllText($file, $sb.ToString())
    $script:Acc = @{}
}

# ------------------------------------------------------------------ maintenance (daily summary, retention, size cap)
function Summarize-Day([string]$file, [string]$date) {
    $lines = [IO.File]::ReadLines($file)
    $hdr = $null; $stats = @{}; $n = 0
    $inv = [Globalization.CultureInfo]::InvariantCulture
    foreach ($ln in $lines) {
        if (-not $hdr) { $hdr = $ln.Split(','); continue }
        $p = $ln.Split(','); $n++
        for ($i = 1; $i -lt $p.Count -and $i -lt $hdr.Count; $i++) {
            $d = 0.0
            if ($p[$i] -and [double]::TryParse($p[$i], [Globalization.NumberStyles]::Float, $inv, [ref]$d)) {
                $s = $stats[$hdr[$i]]
                if (-not $s) { $s = @($d, $d, 0.0, 0); $stats[$hdr[$i]] = $s }
                if ($d -lt $s[0]) { $s[0] = $d }; if ($d -gt $s[1]) { $s[1] = $d }; $s[2] += $d; $s[3]++
            }
        }
    }
    if ($n -eq 0) { return }
    # summary header: fixed from the CSV column layout
    $cols = @($script:CsvCols)
    if (-not [IO.File]::Exists($SummaryPath)) {
        $h = [Collections.Generic.List[string]]::new(); $h.Add('date'); $h.Add('samples')
        foreach ($c in $cols) { $h.Add("${c}_min"); $h.Add("${c}_avg"); $h.Add("${c}_max") }
        [IO.File]::WriteAllText($SummaryPath, ($h -join ',') + [Environment]::NewLine)
    } else {
        $first = ([IO.File]::ReadLines($SummaryPath) | Select-Object -First 1)
        $cols = @(($first.Split(',') | Select-Object -Skip 2 | Where-Object { $_ -like '*_min' }) | ForEach-Object { $_.Substring(0, $_.Length - 4) })
    }
    $row = [Collections.Generic.List[string]]::new(); $row.Add($date); $row.Add("$n")
    foreach ($c in $cols) {
        $s = $stats[$c]
        if ($s -and $s[3] -gt 0) { $row.Add($s[0].ToString($inv)); $row.Add(([math]::Round($s[2] / $s[3], 1)).ToString($inv)); $row.Add($s[1].ToString($inv)) }
        else { $row.Add(''); $row.Add(''); $row.Add('') }
    }
    [IO.File]::AppendAllText($SummaryPath, ($row -join ',') + [Environment]::NewLine)
}

function Count-Lines([IO.Stream]$st) {
    $sr = [IO.StreamReader]::new($st); $n = 0
    try { while ($null -ne $sr.ReadLine()) { $n++ } } finally { $sr.Dispose() }
    return $n
}
function Archive-DayCsv([IO.FileInfo]$f) {
    try {
        Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.ZipFile
        New-Item -ItemType Directory -Force -Path $ArchiveDir | Out-Null
        $zipPath = Join-Path $ArchiveDir ($f.BaseName.Substring(0, 7) + '.zip')
        $srcLines = Count-Lines ([IO.File]::OpenRead($f.FullName))
        $mode = if ([IO.File]::Exists($zipPath)) { [IO.Compression.ZipArchiveMode]::Update } else { [IO.Compression.ZipArchiveMode]::Create }
        $zip = [IO.Compression.ZipFile]::Open($zipPath, $mode)
        try {
            $old = if ($mode -eq [IO.Compression.ZipArchiveMode]::Update) { $zip.GetEntry($f.Name) } else { $null }
            if ($old) { $old.Delete() }
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $f.Name, [IO.Compression.CompressionLevel]::Optimal)
        } finally { $zip.Dispose() }
        # verify: reopen the zip, count rows of the entry
        $zr = [IO.Compression.ZipFile]::OpenRead($zipPath)
        try {
            $e = $zr.GetEntry($f.Name)
            $zipLines = if ($e) { Count-Lines ($e.Open()) } else { -1 }
        } finally { $zr.Dispose() }
        if ($zipLines -eq $srcLines -and $srcLines -gt 0) {
            Remove-Item -LiteralPath $f.FullName -Force
            return $true
        }
        Write-Log 'ERROR' "archive verify failed for $($f.Name) (csv $srcLines rows, zip $zipLines rows) - CSV kept"
    } catch { Write-Log 'ERROR' "archive of $($f.Name) failed: $($_.Exception.Message) - CSV kept" }
    return $false
}

function Run-Maintenance {
    try {
        $today = (Get-Date).Date
        $summarized = @{}
        if ([IO.File]::Exists($SummaryPath)) {
            foreach ($ln in [IO.File]::ReadLines($SummaryPath)) { $d = $ln.Split(',')[0]; if ($d -match '^\d{4}-\d{2}-\d{2}$') { $summarized[$d] = 1 } }
        }
        $raw = @(Get-ChildItem -LiteralPath $HistDir -File -Filter '*.csv' | Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}\.csv$' } | Sort-Object Name)
        foreach ($f in $raw) {
            $ds = $f.BaseName
            $dt = [DateTime]::ParseExact($ds, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
            if ($dt -lt $today -and -not $summarized[$ds]) {
                Summarize-Day $f.FullName $ds; $summarized[$ds] = 1
                Write-Log 'INFO' "summarized $ds into daily-summary.csv"
            }
        }
        # archive (history is NEVER thrown away): day CSVs older than 30 days go into history\archive\YYYY-MM.zip;
        # the CSV is deleted only after the zip entry has been re-opened and its rows counted.
        foreach ($f in $raw) {
            $dt = [DateTime]::ParseExact($f.BaseName, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
            if ($dt -lt $today.AddDays(-$RawKeepDays) -and $summarized[$f.BaseName]) {
                if (Archive-DayCsv $f) { Write-Log 'INFO' "archived $($f.Name) into archive\$($f.BaseName.Substring(0,7)).zip" }
            }
        }
        # retention SETTING (settings.json historyDays; 0 = keep forever). Applies only to raw 10 s rows
        # (day CSVs + archive zips). daily-summary, sessions, records and crashes are always kept.
        $hd = [int]$script:Settings.historyDays
        if ($hd -gt 0) {
            $cut = $today.AddDays(-$hd)
            foreach ($f in @(Get-ChildItem -LiteralPath $HistDir -File -Filter '*.csv' | Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}\.csv$' })) {
                $dt = [DateTime]::ParseExact($f.BaseName, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                if ($dt -lt $cut) {
                    if (-not $summarized[$f.BaseName]) { Summarize-Day $f.FullName $f.BaseName; $summarized[$f.BaseName] = 1 }
                    Remove-Item -LiteralPath $f.FullName -Force
                    Write-Log 'INFO' "retention ($hd days): deleted raw $($f.Name)"
                }
            }
            if (Test-Path -LiteralPath $ArchiveDir) {
                Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.ZipFile
                foreach ($z in @(Get-ChildItem -LiteralPath $ArchiveDir -File -Filter '*.zip' | Where-Object { $_.BaseName -match '^\d{4}-\d{2}$' })) {
                    $monthEnd = [DateTime]::ParseExact($z.BaseName + '-01', 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture).AddMonths(1)
                    if ($monthEnd -le $cut) {
                        Remove-Item -LiteralPath $z.FullName -Force
                        Write-Log 'INFO' "retention ($hd days): deleted archive $($z.Name)"
                        continue
                    }
                    $zip = [IO.Compression.ZipFile]::Open($z.FullName, [IO.Compression.ZipArchiveMode]::Update)
                    $left = 0
                    try {
                        foreach ($e in @($zip.Entries)) {
                            if ($e.Name -match '^(\d{4}-\d{2}-\d{2})\.csv$' -and [DateTime]::ParseExact($matches[1], 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture) -lt $cut) {
                                $e.Delete(); Write-Log 'INFO' "retention ($hd days): removed $($matches[1]) from $($z.Name)"
                            } else { $left++ }
                        }
                    } finally { $zip.Dispose() }
                    if ($left -eq 0) { Remove-Item -LiteralPath $z.FullName -Force }
                }
            }
        }
        # storage: no cap - only a warning in live.json when the folder passes 5 GB
        $total = (Get-ChildItem -LiteralPath $Root -Recurse -File -Force | Measure-Object Length -Sum).Sum
        $script:FolderBytes = $total
        $script:StorageWarning = if ($total -gt $StorageWarnBytes) {
            [ordered]@{ folderGB = [math]::Round($total / 1GB, 2); limitGB = [math]::Round($StorageWarnBytes / 1GB, 0); message = 'Telemetry folder is over 5 GB. Nothing was deleted - consider moving history\archive to another drive.' }
        } else { $null }
        if ($script:StorageWarning) { Write-Log 'WARN' ("telemetry folder is {0:N2} GB (over 5 GB warning level)" -f ($total / 1GB)) }
        # leftover temp files from an interrupted write
        Get-ChildItem -LiteralPath $Root -File -Filter '*.tmp' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddMinutes(-5) } | Remove-Item -Force -ErrorAction SilentlyContinue
    } catch { Write-Log 'ERROR' "maintenance failed: $($_.Exception.Message)" }
}

# ------------------------------------------------------------------ one tick
$script:StartedAt = NowIso
# ------------------------------------------------------------------ modules (black box / crashes, settings / alerts)
. (Join-Path $CodeRoot 'alerts.ps1')
. (Join-Path $CodeRoot 'blackbox.ps1')
$script:StorageWarning = $null
$script:FolderBytes = $null
$script:MaintSoon = $false
Load-Settings

if ($TestAlert) {
    Raise-Alert 'test' 'info' "PC Manager test alert" 'If you can see this, sensor alerts work.' -Force
    exit 0
}
if ($SimulateCrash) {
    if (-not $script:State['csvColumns']) { Write-Host 'run the collector once first (needs state.json)'; exit 1 }
    $script:CsvCols = @($script:State['csvColumns'])
    Init-Blackbox -NoCopy
    $script:DumpSettings = Get-DumpSettings
    $id = Invoke-SimulatedCrash
    Write-Host "simulated crash record: $id"
    exit 0
}

$script:TickN = 0
$script:LastTickWall = [DateTime]::Now
$script:GpuFallback = $false
$script:GpuNullTicks = 0

function Read-Tick([DateTime]$now) {
    $M = $script:Map
    $slow = ($script:TickN % $CsvEveryTicks) -eq 0      # every 10 s

    # ---- update hardware (only what is read; expensive groups less often)
    $every30 = ($script:TickN % 30) -eq 0          # storage + SMART + DIMMs every 60 s
    if ($M.cpu) { try { $M.cpu.Update() } catch { } }
    foreach ($hw in $M.superio) { try { $hw.Update() } catch { } }
    # LHM's GPU update costs ~20 ms CPU (D3D stats); with NVML it is only needed every 10 s (memory junction temp)
    if ($M.gpu -and (-not $script:Nvml -or $slow)) { try { $M.gpu.Update() } catch { } }
    if ($every30) {
        foreach ($d in $M.drives) { try { $d.hw.Update() } catch { } }     # SMART, temps, rates (30 s averages)
        foreach ($hw in $M.dimms) { try { $hw.Update() } catch { } }
    }

    # ---- CPU
    $cpuTemp = SVal $M.cpuPkgTemp; if ($null -ne $cpuTemp -and $cpuTemp -le 0) { $cpuTemp = $null }   # 0 = not read
    $cores = foreach ($c in $M.cores) {
        $ld = $null
        if ($c.loads.Count) { $sum = 0.0; $k = 0; foreach ($l in $c.loads) { $v = SVal $l; if ($null -ne $v) { $sum += $v; $k++ } }; if ($k) { $ld = [math]::Round($sum / $k, 1) } }
        [ordered]@{ core = $c.n; load = $ld; clockMHz = SVal $c.clk 0; effectiveClockMHz = SVal $c.eff 0; vid = SVal $c.vid 3 }
    }
    $cpuVolts = [ordered]@{}
    foreach ($s in $M.cpuVolts) { $cpuVolts[$s.Name] = SVal $s 3 }
    $ccds = @($M.cpuCcdTemps | ForEach-Object { TVal $_ })
    $cpu = [ordered]@{
        name          = if ($M.cpu) { $M.cpu.Name } else { $null }
        packageTemp   = $cpuTemp
        ccdTemp       = if ($ccds.Count) { $ccds[0] } else { $null }
        ccdTemps      = $ccds
        load          = SVal $M.cpuLoad
        packagePower  = SVal $M.cpuPower
        clockAvgMHz   = SVal $M.cpuClockAvg 0
        cores         = @($cores)
        voltages      = $cpuVolts
    }

    # ---- GPU
    $gpu = [ordered]@{
        name = if ($M.gpu) { $M.gpu.Name } else { $script:GpuNvName }
        temp = SVal $M.gpuTemp; hotspot = SVal $M.gpuHot; memJunction = SVal $M.gpuMemJ
        coreClockMHz = SVal $M.gpuCoreClk 0; memClockMHz = SVal $M.gpuMemClk 0; load = SVal $M.gpuLoad
        vramUsedMB = SVal $M.gpuVramUsed 0; vramTotalMB = SVal $M.gpuVramTotal 0
        power = SVal $M.gpuPower; powerLimit = $script:GpuPowerLimit
        fanRpm = $null; fanPct = $null; fans = @(); source = 'lhm'
    }
    $gf = @(); $i = 0
    foreach ($f in $M.gpuFans) {
        $pct = if ($i -lt $M.gpuFanCtl.Count) { SVal $M.gpuFanCtl[$i] 0 } else { $null }
        $gf += [ordered]@{ name = $f.Name; rpm = SVal $f 0; pct = $pct }; $i++
    }
    if ($script:Nvml) {
        try {
            $nv = Read-Nvml
            $gpu.source = 'nvml'
            if (-not $gpu.name) { $gpu.name = $script:Nvml.name }
            if ($null -ne $nv.temp)  { $gpu.temp = $nv.temp }
            if ($null -ne $nv.load)  { $gpu.load = $nv.load }
            if ($null -ne $nv.power) { $gpu.power = $nv.power }
            if ($null -ne $nv.limit) { $gpu.powerLimit = $nv.limit }
            if ($null -ne $nv.core)  { $gpu.coreClockMHz = $nv.core }
            if ($null -ne $nv.mem)   { $gpu.memClockMHz = $nv.mem }
            if ($null -ne $nv.vramUsed) { $gpu.vramUsedMB = $nv.vramUsed; $gpu.vramTotalMB = $nv.vramTotal }
            if ($nv.fans.Count) {
                # NVML gives % per fan; RPM from NVML if the driver supports it, else LHM (refreshed every 10 s)
                for ($i = 0; $i -lt $nv.fans.Count; $i++) {
                    if ($null -eq $nv.fans[$i].rpm -and $i -lt $gf.Count) { $nv.fans[$i].rpm = $gf[$i].rpm }
                }
                if ($gf.Count -gt $nv.fans.Count) { $gf = $gf } else { $gf = $nv.fans }
            }
        } catch { Write-Log 'WARN' "NVML read failed: $($_.Exception.Message)" }
    }
    foreach ($k in 'temp', 'hotspot', 'memJunction', 'power') { if ($null -ne $gpu[$k] -and $gpu[$k] -le 0) { $gpu[$k] = $null } }
    $gpu.fans = $gf
    if ($gf.Count) { $gpu.fanRpm = $gf[0].rpm; $gpu.fanPct = $gf[0].pct }
    if ($null -eq $gpu.fanPct -and $M.gpuFanCtl.Count) { $gpu.fanPct = SVal $M.gpuFanCtl[0] 0 }

    if ($null -eq $gpu.temp -or $null -eq $gpu.load) { $script:GpuNullTicks++ } else { $script:GpuNullTicks = 0; $script:GpuFallback = $false }
    if ($script:GpuNullTicks -ge 3 -and $script:NvSmi) { $script:GpuFallback = $true }
    if ($script:GpuFallback) {
        $nv = Invoke-NvSmi 'name,temperature.gpu,clocks.gr,clocks.mem,utilization.gpu,memory.used,memory.total,power.draw,power.limit,fan.speed'
        if ($nv) {
            $gpu.source = 'nvidia-smi'
            if ($null -eq $gpu.temp)         { $gpu.temp = N $nv['temperature.gpu'] }
            if ($null -eq $gpu.coreClockMHz) { $gpu.coreClockMHz = N $nv['clocks.gr'] 0 }
            if ($null -eq $gpu.memClockMHz)  { $gpu.memClockMHz = N $nv['clocks.mem'] 0 }
            if ($null -eq $gpu.load)         { $gpu.load = N $nv['utilization.gpu'] }
            if ($null -eq $gpu.vramUsedMB)   { $gpu.vramUsedMB = N $nv['memory.used'] 0 }
            if ($null -eq $gpu.vramTotalMB)  { $gpu.vramTotalMB = N $nv['memory.total'] 0 }
            if ($null -eq $gpu.power)        { $gpu.power = N $nv['power.draw'] }
            if ($null -eq $gpu.powerLimit)   { $gpu.powerLimit = N $nv['power.limit'] }
            if ($null -eq $gpu.fanPct)       { $gpu.fanPct = N $nv['fan.speed'] 0 }
        }
    }

    # ---- Motherboard
    $fans = foreach ($f in $M.mbFans) { [ordered]@{ name = $f.s.Name; rpm = SVal $f.s 0; pct = SVal $f.ctl 0 } }
    $mbT = [ordered]@{}; foreach ($s in $M.mbTemps) { $mbT[$s.Name] = TVal $s }
    $mbV = [ordered]@{}; foreach ($s in $M.mbVolts) { $mbV[$s.Name] = SVal $s 3 }
    function PickT($rx) { foreach ($s in $M.mbTemps) { if ($s.Name -match $rx) { $v = SVal $s; if ($null -ne $v -and $v -gt 0 -and $v -lt 120) { return $v } } }; return $null }
    function PickV($rx) { foreach ($s in $M.mbVolts) { if ($s.Name -match $rx) { $v = SVal $s 3; if ($null -ne $v) { return $v } } }; return $null }
    $mb = [ordered]@{
        name        = if ($M.mb) { $M.mb.Name } else { $null }
        chip        = if ($M.superio.Count) { $M.superio[0].Name } else { $null }
        fans        = @($fans)
        systemTemp  = PickT '^System'
        vrmTemp     = PickT 'VRM|MOS'
        chipsetTemp = PickT 'PCH|Chipset'
        temps       = $mbT
        v12         = PickV '\+12'
        v5          = PickV '\+5'
        v3_3        = PickV '\+3\.3|3VCC'
        vcore       = PickV 'Vcore|CPU Core|VCORE'
        voltages    = $mbV
    }

    # ---- RAM
    $rs = Get-RamStatus
    $dimms = foreach ($d in $M.dimms) {
        $t = First-Sensor $d 'Temperature' '.'
        [ordered]@{ name = $d.Name; temp = TVal $t }
    }
    $ram = [ordered]@{
        usedGB      = if ($rs) { [math]::Round(($rs.total - $rs.avail) / 1GB, 2) } else { $null }
        availableGB = if ($rs) { [math]::Round($rs.avail / 1GB, 2) } else { $null }
        totalGB     = if ($rs) { [math]::Round($rs.total / 1GB, 1) } else { $null }
        loadPct     = if ($rs) { $rs.load } else { $null }
        dimms       = @($dimms)
    }

    # ---- Drives
    if ($slow -or -not $script:SpaceCache.Count) {
        foreach ($d in $M.drives) { foreach ($l in $d.letters) { $script:SpaceCache[$l] = Get-Space $l } }
    }
    $drives = foreach ($d in $M.drives) {
        $tot = [long]0; $free = [long]0; $have = $false
        foreach ($l in $d.letters) { $sp = $script:SpaceCache[$l]; if ($sp) { $tot += $sp.total; $free += $sp.free; $have = $true } }
        $life = SVal $d.life 0
        if ($null -eq $life -and $d.used) { $u = SVal $d.used 0; if ($null -ne $u) { $life = [math]::Max(0, 100 - $u) } }
        $dw = SVal $d.dw 0
        [ordered]@{
            name = $d.name; letters = @($d.letters); temp = TVal $d.temp
            totalGB = if ($have) { [math]::Round($tot / 1GB, 1) } else { $null }
            usedGB  = if ($have) { [math]::Round(($tot - $free) / 1GB, 1) } else { $null }
            freeGB  = if ($have) { [math]::Round($free / 1GB, 1) } else { $null }
            lifePct = $life
            availableSparePct = SVal $d.spare 0
            tbw     = if ($null -ne $dw) { [math]::Round($dw / 1000, 2) } else { $null }
            dataReadTB = if ($d.dr) { $r = SVal $d.dr 0; if ($null -ne $r) { [math]::Round($r / 1000, 2) } else { $null } } else { $null }
            readBps  = SVal $d.rrate 0
            writeBps = SVal $d.wrate 0
        }
    }

    # ---- Network
    $cur = Get-NetTotals
    $up = $null; $down = $null
    if ($script:NetPrev) {
        $dt = ($cur.t - $script:NetPrev.t) / [Diagnostics.Stopwatch]::Frequency
        if ($dt -gt 0.2) {
            $dRx = $cur.rx - $script:NetPrev.rx; $dTx = $cur.tx - $script:NetPrev.tx
            if ($dRx -ge 0) { $down = [math]::Round($dRx / $dt, 0) }
            if ($dTx -ge 0) { $up = [math]::Round($dTx / $dt, 0) }
        }
    }
    $script:NetPrev = $cur
    $net = [ordered]@{ upBps = $up; downBps = $down }

    # ---- sessions
    $gl = $gpu.load
    $fg = $null
    if ($null -ne $gl -and $gl -gt $SessionLoadPct) {
        $fg = Get-Foreground
        if (-not $script:Sess) { $script:Sess = New-Sess $now }
        $script:Sess.lastAbove = $now
    }
    if ($script:Sess) {
        if (($now - $script:Sess.lastAbove).TotalSeconds -gt $SessionGraceSec) {
            Finish-Sess $script:Sess.lastAbove
        } else {
            Sess-Add $script:Sess $cpuTemp $gpu.temp $gpu.power $gl $fg
            $script:Sess.lastTick = $now
        }
    }
    $sessOut = $null
    if ($script:Sess) {
        $durS = ($now - $script:Sess.start).TotalSeconds
        $g = Sess-Game $script:Sess
        $sessOut = [ordered]@{
            active = ($durS -ge $SessionMinSec); start = $script:Sess.start.ToString('yyyy-MM-ddTHH:mm:sszzz')
            minutes = [math]::Round($durS / 60, 1); game = $g.name; gameTitle = $g.title
        }
        if ($durS -ge $SessionMinSec -and ($script:TickN % 30) -eq 0) {
            $script:State['activeSession'] = Sess-Snapshot $script:Sess $script:Sess.lastAbove
            Save-State
        }
    }

    # ---- records
    Check-Max 'maxCpuTemp'  $cpuTemp   1 115
    Check-Max 'maxGpuTemp'  $gpu.temp  1 110
    Check-Max 'maxGpuPower' $gpu.power 1 700

    # ---- CSV accumulators
    Acc-Add 'cpu_temp' $cpuTemp; Acc-Add 'cpu_load' $cpu.load; Acc-Add 'cpu_power' $cpu.packagePower
    Acc-Add 'gpu_temp' $gpu.temp; Acc-Add 'gpu_load' $gpu.load; Acc-Add 'gpu_power' $gpu.power; Acc-Add 'gpu_vram_used_mb' $gpu.vramUsedMB
    Acc-Add 'ram_used_gb' $ram.usedGB
    if ($null -ne $up) { Acc-Add 'net_up_kbps' ($up * 8 / 1000) }
    if ($null -ne $down) { Acc-Add 'net_down_kbps' ($down * 8 / 1000) }
    foreach ($f in $M.mbFans) { Acc-Add ('fan_' + (Safe-Name $f.s.Name)) (SVal $f.s 0) }
    foreach ($f in $M.gpuFans) { $c = 'gpu_' + (Safe-Name $f.Name); if (-not $c.EndsWith('_rpm')) { $c += '_rpm' }; Acc-Add $c (SVal $f 0) }
    $i = 0
    foreach ($d in $M.drives) {
        $tag = if ($d.letters.Count) { ($d.letters[0] -replace ':', '').ToLowerInvariant() } else { "disk$i" }
        Acc-Add "drive_${tag}_temp" (TVal $d.temp); $i++
    }

    # ---- black box (every 2 s, in memory; flushed every 30 s by the main loop)
    try {
        # foreground app is no longer read or logged here (privacy); column kept empty for old readers
        $bv = @{
            time = $now.ToString('yyyy-MM-ddTHH:mm:ss'); cpu_temp = $cpuTemp; cpu_load = $cpu.load; cpu_power = $cpu.packagePower
            gpu_temp = $gpu.temp; gpu_hotspot = $gpu.hotspot; gpu_mem_junction = $gpu.memJunction; gpu_power = $gpu.power; gpu_power_limit = $gpu.powerLimit
            gpu_core_clock = $gpu.coreClockMHz; gpu_mem_clock = $gpu.memClockMHz; gpu_load = $gpu.load; vram_used_mb = $gpu.vramUsedMB
            v12 = $mb.v12; vcore = $(if ($null -ne $mb.vcore) { $mb.vcore } else { $null }); ram_used_gb = $ram.usedGB
            foreground = ''
        }
        foreach ($f in $M.mbFans) { $bv['fan_' + (Safe-Name $f.s.Name)] = SVal $f.s 0 }
        foreach ($f in $M.gpuFans) { $c = 'gpu_' + (Safe-Name $f.Name); if (-not $c.EndsWith('_rpm')) { $c += '_rpm' }; $bv[$c] = SVal $f 0 }
        $i = 0
        foreach ($d in $M.drives) { $tag = if ($d.letters.Count) { ($d.letters[0] -replace ':', '').ToLowerInvariant() } else { "disk$i" }; $bv["drive_${tag}_temp"] = TVal $d.temp; $i++ }
        BB-Add $bv
    } catch { Write-Log 'WARN' "black box row failed: $($_.Exception.Message)" }

    # ---- alerts
    try { Check-Alerts $cpu $gpu $mb @($drives) } catch { Write-Log 'WARN' "alert check failed: $($_.Exception.Message)" }

    # ---- live.json
    $live = [ordered]@{
        schema      = 1
        timestamp   = $now.ToString('yyyy-MM-ddTHH:mm:sszzz')
        epochMs     = [DateTimeOffset]::new($now).ToUnixTimeMilliseconds()
        uptimeSec   = [math]::Round([Environment]::TickCount64 / 1000, 0)
        collector   = [ordered]@{
            version = $Version; pid = $PID; startedAt = $script:StartedAt; elevated = $IsAdmin
            lhmVersion = $script:LhmVersion; gpuSource = $gpu.source; intervalSec = $TickSec; tick = $script:TickN
            historyDays = $script:Settings.historyDays; alertsEnabled = $script:Settings.alerts.enabled
            folderMB = $(if ($script:FolderBytes) { [math]::Round($script:FolderBytes / 1MB, 1) } else { $null })
            crashDumps = $script:DumpSettings
            self = $script:MemInfo
        }
        storageWarning = $script:StorageWarning
        cpu         = $cpu
        gpu         = $gpu
        motherboard = $mb
        ram         = $ram
        drives      = @($drives)
        network     = $net
        session     = $sessOut
    }
    Write-Atomic $LivePath ($live | ConvertTo-Json -Depth 6 -Compress)
}

# ------------------------------------------------------------------ main loop
Write-Log 'INFO' "collector $Version starting (pid $PID, admin=$IsAdmin, pwsh $($PSVersionTable.PSVersion))"
$initOk = $false
while (-not $initOk) {
    try {
        Open-Computer
        Build-Map
        Init-CsvCols
        Init-Nvml
        $initOk = $true
        Write-Log 'INFO' ("sensors ready: cpu={0} gpu={1} mb={2} superio={3} fans={4} drives={5} dimms={6}" -f `
            [bool]$script:Map.cpu, [bool]$script:Map.gpu, [bool]$script:Map.mb, $script:Map.superio.Count, $script:Map.mbFans.Count, $script:Map.drives.Count, $script:Map.dimms.Count)
    } catch {
        Write-Log 'ERROR' "init failed: $($_.Exception.Message) - retrying in 30 s"
        Close-Computer
        if (Test-LauncherGone 30000) { Stop-WithLauncher }
    }
}

try {
    Init-Blackbox
    $script:DumpSettings = Get-DumpSettings
    if (-not $script:DumpSettings.ok) { Write-Log 'WARN' "crash dumps are not fully enabled: $($script:DumpSettings | ConvertTo-Json -Compress)" }
    Check-Crashes $true          # after every boot: did the last shutdown go wrong?
} catch { Write-Log 'ERROR' "black box init failed: $($_.Exception.Message)" }

$script:LastDay = (Get-Date).Date
$maintDue = [DateTime]::Now.AddSeconds(60)        # first maintenance 1 min after start (keeps logon light)
$consecErr = 0
$sw = [Diagnostics.Stopwatch]::StartNew()
$nextTickMs = 0

while ($true) {
    try {
        $now = [DateTime]::Now
        $gap = ($now - $script:LastTickWall).TotalSeconds
        if ($gap -gt $SleepGapSec -and $script:TickN -gt 0) {
            # --- resumed from sleep / hibernate (or the box was frozen)
            Write-Log 'INFO' ("resume detected (gap {0:N0} s) - refreshing sensors" -f $gap)
            if ($script:Sess) { Finish-Sess $script:Sess.lastAbove }
            $script:NetPrev = $null; $script:Acc = @{}
            try { Build-Map } catch { Write-Log 'WARN' "rebuild after resume failed: $($_.Exception.Message)" }
        } elseif ($script:TickN -gt 0) {
            $script:Records.totalUptimeHours.value = [math]::Round([double]$script:Records.totalUptimeHours.value + $gap / 3600, 4)
            $script:Records.totalUptimeHours.date = NowIso
            $script:RecordsDirty = $true
        }
        $script:LastTickWall = $now

        # GPU power limit (static, cheap to refresh every 5 min)
        if (-not $script:Nvml -and ($now - $script:GpuPowerLimitAt).TotalMinutes -ge 5) {
            $script:GpuPowerLimitAt = $now
            $nv = Invoke-NvSmi 'power.limit,name'
            if ($nv) { $script:GpuPowerLimit = N $nv['power.limit'] }
        }

        Read-Tick $now
        $script:TickN++
        if (($script:TickN % $CsvEveryTicks) -eq 0) { Write-CsvRow $now }

        if ($script:RecordsDirty -and ([DateTime]::UtcNow - $script:RecordsSavedAt).TotalSeconds -ge 60) { Save-Records }

        if (($script:TickN % $BbFlushTicks) -eq 0) { BB-Flush }                 # 30 s: black box to disk
        if (($script:TickN % 30) -eq 0) { Load-Settings }                       # 60 s: settings.json changes
        if (($script:TickN % 300) -eq 0) { Check-Crashes $false }             # 10 min: new crash/WHEA/TDR/app-crash events
        if ($script:MaintSoon) { $script:MaintSoon = $false; $maintDue = $now }  # historyDays changed in the app
        if ($now.Date -ne $script:LastDay) { $script:LastDay = $now.Date; $maintDue = $now }   # midnight rollover
        if ($now -ge $maintDue) { Run-Maintenance; $maintDue = $now.Date.AddDays(1).AddMinutes(1) }

        if (($script:TickN % 300) -eq 0) {                 # every 10 min: re-resolve sensors (driver updates etc.)
            Build-Map
        }
        if (($script:TickN % 15) -eq 0) { Trim-Memory } elseif (($script:TickN % 5) -eq 0) { [GC]::Collect(0) }   # trim every 30 s, cheap gen0 GC every 10 s
        $consecErr = 0
    } catch {
        $consecErr++
        Write-Log 'ERROR' ("tick failed: {0} @ {1}" -f $_.Exception.Message, (($_.ScriptStackTrace -split "`n")[0..1] -join ' <- '))
        if ($consecErr -ge 30) {
            Write-Log 'WARN' 'too many consecutive errors - reopening LibreHardwareMonitor'
            try { Close-Computer; Open-Computer; Build-Map } catch { Write-Log 'ERROR' "reopen failed: $($_.Exception.Message)" }
            $consecErr = 0
        }
    }

    # sleep to the next 2 s slot (no drift)
    $nextTickMs += $TickSec * 1000
    $wait = $nextTickMs - $sw.ElapsedMilliseconds
    if ($wait -lt 200) { $nextTickMs = $sw.ElapsedMilliseconds + $TickSec * 1000; $wait = $TickSec * 1000 }
    if (Test-LauncherGone ([int]$wait)) { Stop-WithLauncher }
}
