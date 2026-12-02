# PC Manager - crash "black box" (dot-sourced by collector.ps1; shares its script scope)
#  * keeps the last 10 min of 2 s samples in memory, flushes blackbox\current.csv every 30 s (atomic)
#  * at start-up (= after every boot) and every 60 s: reads new crash-related Windows events
#    (cheap XPath queries, ~10 ms) and writes crashes\<id>.json + crashes\index.json
#  * read-only towards Windows: never changes settings (dump settings are fixed by setup-elevated.ps1)

$BbDir        = Join-Path $Root 'blackbox'
$CrashDir     = Join-Path $Root 'crashes'
$BbCurrent    = Join-Path $BbDir 'current.csv'
$BbPrevious   = Join-Path $BbDir 'previous.csv'
$CrashIndex   = Join-Path $CrashDir 'index.json'
$BbMaxRows    = 300          # 300 x 2 s = 10 min
$BbFlushTicks = 15           # 15 x 2 s = 30 s
$MaxDumpCopies = 5
$FirstRunLookbackDays = 14
New-Item -ItemType Directory -Force -Path $BbDir, $CrashDir | Out-Null

# fixed-size ring buffer (300 slots, never grows) + reused StringBuilders
$script:BbRing = [string[]]::new($BbMaxRows)
$script:BbHead = 0          # next write slot
$script:BbCount = 0
$script:BbSb = [Text.StringBuilder]::new(512)
$script:BbFlushSb = [Text.StringBuilder]::new(80KB)
function BB-Rows {
    # oldest -> newest
    $out = [string[]]::new($script:BbCount)
    $start = ($script:BbHead - $script:BbCount + $BbMaxRows) % $BbMaxRows
    for ($i = 0; $i -lt $script:BbCount; $i++) { $out[$i] = $script:BbRing[($start + $i) % $BbMaxRows] }
    return $out
}
$script:BbCols = $null
$script:PrevBb = $null        # @{ header; rows } from the previous run (survived the crash)
$script:PrevBbUsed = $false

# ------------------------------------------------------------ parsing helpers
function To-Utc($v) {
    if ($v -is [DateTime]) { return $v.ToUniversalTime() }
    return [DateTime]::Parse([string]$v, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
}
function To-Local($v) { try { return (To-Utc $v).ToLocalTime() } catch { return $null } }
function To-U64($v) {
    $s = ([string]$v).Trim(); [uint64]$r = 0
    if ($s -match '^0x([0-9a-fA-F]+)$') { [void][uint64]::TryParse($matches[1], [Globalization.NumberStyles]::HexNumber, [Globalization.CultureInfo]::InvariantCulture, [ref]$r) }
    else { [void][uint64]::TryParse($s, [ref]$r) }
    return $r
}
# ------------------------------------------------------------ bugcheck meanings
$BugcheckTable = @{
    0x0A  = @('IRQL_NOT_LESS_OR_EQUAL', 'A driver touched memory it should not have. Usually a bad/old driver, sometimes unstable RAM.')
    0x1A  = @('MEMORY_MANAGEMENT', 'Memory corruption. Very often unstable RAM (EXPO/XMP overclock) or a faulty RAM stick; sometimes a driver.')
    0x1E  = @('KMODE_EXCEPTION_NOT_HANDLED', 'A kernel driver crashed. Usually a driver problem.')
    0x3B  = @('SYSTEM_SERVICE_EXCEPTION', 'A driver or system service crashed. Commonly graphics/anti-cheat/antivirus drivers, sometimes unstable RAM.')
    0x50  = @('PAGE_FAULT_IN_NONPAGED_AREA', 'Invalid memory access. Bad driver, unstable RAM/EXPO, or a failing drive.')
    0x7E  = @('SYSTEM_THREAD_EXCEPTION_NOT_HANDLED', 'A system thread (usually a driver) crashed. Check the driver named in the dump.')
    0x7F  = @('UNEXPECTED_KERNEL_MODE_TRAP', 'CPU trap in kernel mode. Often hardware instability (overclock, RAM) or a driver.')
    0x9F  = @('DRIVER_POWER_STATE_FAILURE', 'A driver did not handle sleep/wake/power change correctly. Update chipset/GPU/USB/Wi-Fi drivers.')
    0xC2  = @('BAD_POOL_CALLER', 'A driver misused kernel memory. Usually a driver bug.')
    0xD1  = @('DRIVER_IRQL_NOT_LESS_OR_EQUAL', 'A driver accessed bad memory (very common: network/Wi-Fi, GPU, audio or anti-cheat drivers).')
    0xEF  = @('CRITICAL_PROCESS_DIED', 'A critical Windows process died. Often a failing/corrupt drive or Windows files (run sfc/DISM, check SMART).')
    0xF4  = @('CRITICAL_OBJECT_TERMINATION', 'A critical process ended. Often storage problems (drive, cable, NVMe firmware).')
    0x101 = @('CLOCK_WATCHDOG_TIMEOUT', 'A CPU core stopped responding. Usually CPU instability (PBO/Curve Optimizer/overclock) or BIOS.')
    0x116 = @('VIDEO_TDR_FAILURE', 'The GPU driver stopped responding and could not recover. GPU driver, GPU overclock/undervolt or GPU power.')
    0x117 = @('VIDEO_TDR_TIMEOUT_DETECTED', 'The GPU driver timed out. GPU driver, GPU overclock/undervolt or GPU power.')
    0x119 = @('VIDEO_SCHEDULER_INTERNAL_ERROR', 'Graphics scheduler error. Usually the GPU driver.')
    0x124 = @('WHEA_UNCORRECTABLE_ERROR', 'Hardware error reported by the CPU. Most often unstable RAM (EXPO) or CPU settings (PBO/Curve Optimizer), sometimes power delivery or heat.')
    0x133 = @('DPC_WATCHDOG_VIOLATION', 'A driver took too long. Often storage (NVMe/SATA) firmware/drivers or chipset drivers.')
    0x139 = @('KERNEL_SECURITY_CHECK_FAILURE', 'Kernel data corruption detected. Driver bug or unstable RAM.')
    0x13A = @('KERNEL_MODE_HEAP_CORRUPTION', 'Kernel heap corruption. Usually a driver; sometimes RAM.')
    0x154 = @('UNEXPECTED_STORE_EXCEPTION', 'Memory/storage manager error. Often a drive problem or RAM.')
    0x19  = @('BAD_POOL_HEADER', 'Kernel memory corruption. Driver or RAM.')
    0x7A  = @('KERNEL_DATA_INPAGE_ERROR', 'Could not read data from the drive/page file. Check drive health, cables, NVMe firmware.')
    0x24  = @('NTFS_FILE_SYSTEM', 'File system error. Check the drive (chkdsk, SMART).')
}
function Get-BugcheckInfo([long]$code, $params) {
    $params = @(foreach ($p in $params) { if ($null -ne $p -and "$p" -ne '') { '0x{0:X}' -f (To-U64 $p) } })
    $hex = '0x{0:X8}' -f $code
    $e = $BugcheckTable[[int]$code]
    return [ordered]@{
        code     = $hex
        codeShort= ('0x{0:X}' -f $code)
        name     = if ($e) { $e[0] } else { 'UNKNOWN' }
        meaning  = if ($e) { $e[1] } else { 'Not in the common list - look the code up, and open the minidump with WinDbg (!analyze -v).' }
        params   = @($params)
    }
}

# ------------------------------------------------------------ black-box buffer
function Init-Blackbox([switch]$NoCopy) {
    $cols = [Collections.Generic.List[string]]::new()
    foreach ($c in 'time','cpu_temp','cpu_load','cpu_power','gpu_temp','gpu_hotspot','gpu_mem_junction','gpu_power','gpu_power_limit',
                   'gpu_core_clock','gpu_mem_clock','gpu_load','vram_used_mb','v12','vcore','ram_used_gb') { $cols.Add($c) }
    foreach ($c in $script:CsvCols) { if ($c -like 'fan_*' -or $c -like 'gpu_*_rpm' -or $c -like 'drive_*_temp') { $cols.Add($c) } }
    $cols.Add('foreground')
    $script:BbCols = @($cols)

    # keep what the previous run left behind (this is the pre-crash data after a hard reset)
    try {
        if ([IO.File]::Exists($BbCurrent)) {
            $lines = [IO.File]::ReadAllLines($BbCurrent)
            if ($lines.Count -gt 1) {
                $script:PrevBb = @{ header = $lines[0]; rows = @($lines | Select-Object -Skip 1) }
                if (-not $NoCopy) { [IO.File]::Copy($BbCurrent, $BbPrevious, $true) }
            }
        }
    } catch { Write-Log 'WARN' "could not read previous black box: $($_.Exception.Message)" }
}

function BB-Add([hashtable]$v) {
    $inv = [Globalization.CultureInfo]::InvariantCulture
    $sb = $script:BbSb; [void]$sb.Clear()
    $first = $true
    foreach ($c in $script:BbCols) {
        if (-not $first) { [void]$sb.Append(',') }; $first = $false
        $x = $v[$c]
        if ($null -eq $x) { continue }
        if ($x -is [string]) { [void]$sb.Append(($x -replace '[,\r\n"]', ' ')) }
        elseif ($x -is [double] -or $x -is [single] -or $x -is [decimal]) { [void]$sb.Append(([double]$x).ToString($inv)) }
        else { [void]$sb.Append([string]$x) }
    }
    $script:BbRing[$script:BbHead] = $sb.ToString()
    $script:BbHead = ($script:BbHead + 1) % $BbMaxRows
    if ($script:BbCount -lt $BbMaxRows) { $script:BbCount++ }
}

function BB-Flush {
    $sb = $script:BbFlushSb; [void]$sb.Clear()
    [void]$sb.AppendLine(($script:BbCols -join ','))
    foreach ($r in (BB-Rows)) { [void]$sb.AppendLine($r) }
    Write-Atomic $BbCurrent $sb.ToString()
    $script:State['lastAlive'] = NowIso
    Save-State
}

# ------------------------------------------------------------ crash-dump settings (read-only)
function Get-DumpSettings {
    $r = [ordered]@{ crashDumpEnabled = $null; mode = $null; minidumpDir = $null; dumpFile = $null; pageFile = $null; pageFileExists = $null; ok = $false }
    try {
        $k = Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\CrashControl'
        $r.crashDumpEnabled = [int]$k.CrashDumpEnabled
        $r.mode = switch ([int]$k.CrashDumpEnabled) { 0 { 'none' } 1 { 'complete' } 2 { 'kernel' } 3 { 'small (minidump)' } 7 { 'automatic' } default { 'other' } }
        $r.minidumpDir = [Environment]::ExpandEnvironmentVariables([string]$k.MinidumpDir)
        $r.dumpFile = [Environment]::ExpandEnvironmentVariables([string]$k.DumpFile)
        $pf = (Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management').PagingFiles
        $r.pageFile = (@($pf) -join '; ')
        $r.pageFileExists = [bool]((Get-ChildItem -Path 'C:\', 'D:\', '{{GAMES_DRIVE}}\' -Filter 'pagefile.sys' -Force -ErrorAction SilentlyContinue | Select-Object -First 1))
        $r.ok = ($r.crashDumpEnabled -in 1, 2, 3, 7) -and $r.pageFileExists
    } catch { }
    return $r
}
$script:DumpSettings = $null

# ------------------------------------------------------------ event reading
$SysXPathCore = @(
    "(Provider[@Name='Microsoft-Windows-Kernel-Power'] and EventID=41)",
    "(Provider[@Name='EventLog'] and EventID=6008)",
    "(Provider[@Name='Microsoft-Windows-WER-SystemErrorReporting'] and EventID=1001)",
    "(Provider[@Name='Microsoft-Windows-WHEA-Logger'] and (EventID=17 or EventID=18 or EventID=19 or EventID=47))",
    "(Provider[@Name='Display'] and EventID=4101)",
    "(Provider[@Name='nvlddmkm'] and (Level=1 or Level=2))",
    "((Provider[@Name='disk'] or Provider[@Name='stornvme'] or Provider[@Name='storahci'] or Provider[@Name='Ntfs']) and (Level=1 or Level=2 or Level=3))"
) -join ' or '
$AppXPathCore = "((Provider[@Name='Application Error'] and EventID=1000) or (Provider[@Name='Application Hang'] and EventID=1002) or (Provider[@Name='Windows Error Reporting'] and EventID=1001))"

$script:FirstEventScan = $false   # true while Check-Crashes runs its first look-back (history: recorded, never alerted)

function Read-Events([string]$log, [string]$core, [DateTime]$sinceUtc) {
    $list = [Collections.Generic.List[object]]::new()
    $ts = $sinceUtc.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    $xp = "*[System[($core) and TimeCreated[@SystemTime>'$ts']]]"
    $rd = $null
    try {
        $q = [Diagnostics.Eventing.Reader.EventLogQuery]::new($log, [Diagnostics.Eventing.Reader.PathType]::LogName, $xp)
        $rd = [Diagnostics.Eventing.Reader.EventLogReader]::new($q)
        while ($e = $rd.ReadEvent()) {
            try {
                $data = [ordered]@{}
                try {
                    $x = [xml]$e.ToXml(); $i = 0
                    foreach ($d in @($x.Event.EventData.Data)) {
                        if ($null -eq $d) { continue }
                        $nm = if ($d.Name) { $d.Name } else { "p$i" }
                        $data[$nm] = if ($d -is [string]) { $d } else { $d.'#text' }
                        $i++
                    }
                } catch { }
                $msg = $null
                try { $msg = $e.FormatDescription() } catch { }
                if ($msg -and $msg.Length -gt 700) { $msg = $msg.Substring(0, 700) + '...' }
                $list.Add([ordered]@{
                    time     = $e.TimeCreated.ToString('yyyy-MM-ddTHH:mm:sszzz')
                    t        = $e.TimeCreated
                    log      = $log
                    provider = $e.ProviderName
                    id       = $e.Id
                    level    = $e.LevelDisplayName
                    message  = $msg
                    data     = $data
                })
            } finally { $e.Dispose() }
        }
    } catch [Diagnostics.Eventing.Reader.EventLogNotFoundException] { }
    catch { Write-Log 'WARN' "event read ($log) failed: $($_.Exception.Message)" }
    finally { if ($rd) { $rd.Dispose() } }
    return $list
}

function Classify-Event($e) {
    switch ($e.provider) {
        'Microsoft-Windows-Kernel-Power'              { return 'unexpected' }
        'EventLog'                                    { return 'unexpected' }
        'Microsoft-Windows-WER-SystemErrorReporting'  { return 'bugcheck' }
        'Microsoft-Windows-WHEA-Logger'               { return 'whea' }
        'Display'                                     { return 'tdr' }
        'nvlddmkm'                                    { return 'tdr' }
        'Application Error'                           { return 'app' }
        'Application Hang'                            { return 'app' }
        'Windows Error Reporting'                     { return 'app' }
        default                                       { return 'disk' }
    }
}

# ------------------------------------------------------------ black-box rows -> numbers
function Parse-BbRows([string]$header, $rows) {
    $cols = $header.Split(',')
    $inv = [Globalization.CultureInfo]::InvariantCulture
    $out = [Collections.Generic.List[object]]::new()
    foreach ($r in $rows) {
        if (-not $r) { continue }
        $p = $r.Split(',')
        $h = @{}
        for ($i = 0; $i -lt $cols.Count -and $i -lt $p.Count; $i++) {
            $d = 0.0
            if ($cols[$i] -eq 'time' -or $cols[$i] -eq 'foreground') { $h[$cols[$i]] = $p[$i] }
            elseif ($p[$i] -and [double]::TryParse($p[$i], [Globalization.NumberStyles]::Float, $inv, [ref]$d)) { $h[$cols[$i]] = $d }
        }
        try { $h['_t'] = [DateTime]::ParseExact($h['time'], 'yyyy-MM-ddTHH:mm:ss', $inv) } catch { }
        $out.Add($h)
    }
    return @{ cols = $cols; rows = $out }
}
function Stat-Of($rows, [string]$col, [string]$fn) {
    $vals = @(foreach ($r in $rows) { if ($r.ContainsKey($col)) { [double]$r[$col] } })
    if (-not $vals.Count) { return $null }
    switch ($fn) {
        'max'    { return ($vals | Measure-Object -Maximum).Maximum }
        'min'    { return ($vals | Measure-Object -Minimum).Minimum }
        'avg'    { return [math]::Round(($vals | Measure-Object -Average).Average, 2) }
        'median' { $s = $vals | Sort-Object; return $s[[int][math]::Floor($s.Count / 2)] }
        'last'   { return $vals[-1] }
    }
}

# ------------------------------------------------------------ likely cause
function Get-LikelyCause([string]$type, $bug, $groups, $bb, [string]$appName, [int]$appRepeat) {
    $ev = [Collections.Generic.List[string]]::new()
    $causes = [Collections.Generic.List[object]]::new()
    function AddC($cause, $conf, $score) { $causes.Add(@{ cause = $cause; confidence = $conf; score = $score }) }

    $hot = $false; $psu = $false
    if ($bb -and $bb.rows.Count) {
        $last60 = @($bb.rows | Select-Object -Last 30)
        $cpuMax = Stat-Of $last60 'cpu_temp' 'max'; $gpuMax = Stat-Of $last60 'gpu_temp' 'max'
        $hsMax = Stat-Of $last60 'gpu_hotspot' 'max'; $mjMax = Stat-Of $last60 'gpu_mem_junction' 'max'
        $pwrMax = Stat-Of $last60 'gpu_power' 'max'; $lim = Stat-Of $bb.rows 'gpu_power_limit' 'max'
        $v12Med = Stat-Of $bb.rows 'v12' 'median'; $v12Min = Stat-Of $last60 'v12' 'min'; $v12Last = Stat-Of $bb.rows 'v12' 'last'
        $ev.Add(("last 60 s before the event: CPU max {0} C, GPU max {1} C, GPU hotspot max {2}, GPU memory max {3}, GPU power max {4} W (limit {5} W), +12V median {6} / min {7}" -f `
            $cpuMax, $gpuMax, ($(if ($null -ne $hsMax) { "$hsMax C" } else { 'n/a' })), ($(if ($null -ne $mjMax) { "$mjMax C" } else { 'n/a' })), $pwrMax, $lim, $v12Med, $v12Min))
        if (($null -ne $cpuMax -and $cpuMax -ge 86) -or ($null -ne $hsMax -and $hsMax -ge 100) -or ($null -ne $gpuMax -and $gpuMax -ge 84) -or ($null -ne $mjMax -and $mjMax -ge 105)) {
            $hot = $true; AddC 'Overheating (CPU or GPU was very hot right before)' 'medium' 60
        }
        if ($null -ne $v12Med -and $null -ne $v12Min -and ($v12Min -lt 11.4 -or ($v12Med - $v12Min) -gt 0.35)) {
            $psu = $true; AddC 'Power supply (+12V rail dropped right before)' 'medium' 65
            $ev.Add("+12V dropped from ~$v12Med V to $v12Min V")
        }
        if ($type -eq 'hard reset/power loss' -and $null -ne $pwrMax -and $null -ne $lim -and $lim -gt 0 -and $pwrMax -ge 0.92 * $lim) {
            $psu = $true; AddC 'Power supply (GPU was at its power limit when the PC switched off - PSU transient/OCP trip)' 'medium' 62
            $ev.Add("GPU power $pwrMax W was >= 92% of its $lim W limit at the moment of the reset")
        }
    } else {
        $ev.Add('no black-box data from before this event (the collector was not running yet)')
    }

    if ($bug) {
        $c = [int]([Convert]::ToInt64($bug.code, 16))
        $ev.Add("bugcheck $($bug.codeShort) $($bug.name)")
        switch ($c) {
            0x124 { AddC 'Hardware instability (WHEA 0x124): unstable RAM/EXPO or CPU (PBO/Curve Optimizer), less often heat or power' 'high' 90 }
            { $_ -in 0x116, 0x117, 0x119 } { AddC 'GPU driver / GPU instability (video TDR)' 'high' 88 }
            { $_ -in 0x1A, 0x50, 0x139, 0x13A, 0x19 } { AddC 'Memory problem: unstable RAM/EXPO or a faulty stick (or a buggy driver)' 'medium' 75 }
            { $_ -in 0x0A, 0xD1, 0x3B, 0x7E, 0x1E, 0xC2, 0x9F } { AddC 'A driver crashed (see the minidump for the driver name)' 'medium' 72 }
            { $_ -in 0xEF, 0xF4, 0x7A, 0x133, 0x154, 0x24 } { AddC 'Storage or system-file problem (drive, NVMe firmware, storage driver)' 'medium' 70 }
            0x101 { AddC 'CPU instability (CLOCK_WATCHDOG_TIMEOUT)' 'high' 85 }
            default { AddC "Blue screen $($bug.codeShort) - open the minidump to see the driver" 'low' 50 }
        }
    }
    if ($groups['whea'].Count) {
        $ev.Add("$($groups['whea'].Count) WHEA hardware error event(s)")
        AddC 'Hardware error reported by the CPU (WHEA): unstable RAM/EXPO, CPU settings, or PCIe device' 'high' 86
    }
    if ($groups['tdr'].Count) {
        $ev.Add("$($groups['tdr'].Count) GPU driver timeout/error event(s) (nvlddmkm / Display 4101)")
        AddC 'GPU driver crash (TDR): driver version, GPU overclock/undervolt, or GPU power' 'high' 84
    }
    if ($groups['disk'].Count) {
        $ev.Add("$($groups['disk'].Count) disk/storage error event(s): " + (($groups['disk'] | ForEach-Object { "$($_.provider) $($_.id)" } | Select-Object -Unique) -join ', '))
        AddC 'Storage problem (disk / NVMe / NTFS errors)' 'medium' 68
    }
    if ($type -eq 'app crash') {
        if ($appRepeat -ge 3) { AddC "The app '$appName' (it has crashed $appRepeat times in 30 days)" 'high' 80 }
        else { AddC "One-off crash of '$appName' (not a system problem)" 'low' 40 }
    }
    if ($type -eq 'hard reset/power loss' -and -not $bug -and -not $groups['whea'].Count -and -not $hot -and -not $psu) {
        AddC 'Power interruption: PSU, wall outlet/power strip, loose power cable, or the power button was held' 'low' 45
        $ev.Add('no blue screen, no hardware-error events and normal temperatures before the reset')
    }
    $best = $causes | Sort-Object { $_.score } -Descending | Select-Object -First 1
    if (-not $best) { $best = @{ cause = 'Unclear from the available data'; confidence = 'low' } }
    return [ordered]@{
        cause = $best.cause; confidence = $best.confidence
        alternatives = @($causes | Sort-Object { $_.score } -Descending | Select-Object -Skip 1 | ForEach-Object { $_.cause })
        evidence = @($ev)
    }
}

function Get-NextSteps([string]$cause, [string]$type) {
    $s = [Collections.Generic.List[string]]::new()
    switch -Regex ($cause) {
        'RAM|EXPO|Memory problem' {
            $s.Add('Test with EXPO off (BIOS: Tweaker > Extreme Memory Profile = Disabled). If crashes stop, EXPO/RAM is unstable at 6000.')
            $s.Add('Update the BIOS (Gigabyte site), then try EXPO again; or set DDR5-5600 / slightly more VSOC (max 1.25 V).')
            $s.Add('Run a memory test (Windows Memory Diagnostic, or MemTest86 from USB) overnight.') }
        'CPU' { $s.Add('Reset any PBO / Curve Optimizer / overclock to BIOS defaults (Load Optimized Defaults).'); $s.Add('Update BIOS and AMD chipset drivers.') }
        'GPU driver' {
            $s.Add('Clean-install the latest NVIDIA Game Ready/Studio driver (or roll back one version if crashes started after an update).')
            $s.Add('Remove any GPU overclock/undervolt (MSI Afterburner etc.).'); $s.Add('Check both ends of the GPU power cable (12V-2x6) are fully seated.') }
        'Overheating' { $s.Add('Check fans spin (FanControl curves), clean dust filters, and confirm the CPU cooler is seated.'); $s.Add('Look at the pre-crash graph: did temperatures climb for minutes or spike instantly?') }
        'Power supply|Power interruption' {
            $s.Add('Plug the PC straight into a wall outlet (no power strip / extension), and check the PSU cable is firm at both ends.')
            $s.Add('Check the GPU power connector (12V-2x6) is fully seated - no gap.')
            $s.Add('If it repeats under gaming load, the PSU may be weak/faulty - test with another PSU or contact the PC maker for support.') }
        'driver crashed' { $s.Add('Open the minidump (WinDbg: !analyze -v) or BlueScreenView to see which .sys driver; update that driver.'); $s.Add('Update chipset, Wi-Fi/LAN, audio and GPU drivers.') }
        'Storage' { $s.Add('Check drive health (CrystalDiskInfo / SMART life in PC Manager).'); $s.Add('Update NVMe firmware (with the tool from the SSD maker) and reseat SATA cables.'); $s.Add('Run: chkdsk /scan and sfc /scannow.') }
        'app' { $s.Add('Update or reinstall that app/game; verify game files in Steam/launcher.'); $s.Add('If it keeps happening, check its forums for known crashes.') }
    }
    if ($s.Count -eq 0) { $s.Add('Keep the PC running normally; if it happens again, compare the reports.') }
    $s.Add('Use "Export report for Hari" to send this crash file.')
    return @($s)
}

# ------------------------------------------------------------ minidumps
function Get-NewestMinidump([DateTime]$notBefore) {
    try {
        $dir = if ($script:DumpSettings -and $script:DumpSettings.minidumpDir) { $script:DumpSettings.minidumpDir } else { "$env:WINDIR\Minidump" }
        $f = Get-ChildItem -LiteralPath $dir -Filter '*.dmp' -File -ErrorAction Stop | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if (-not $f) { return $null }
        $info = [ordered]@{ file = $f.Name; path = $f.FullName; time = $f.LastWriteTime.ToString('yyyy-MM-ddTHH:mm:sszzz'); sizeBytes = $f.Length; copiedTo = $null; adminOnly = $true; matchesThisCrash = ($f.LastWriteTime -ge $notBefore) }
        if ($info.matchesThisCrash) {
            $dest = Join-Path $CrashDir $f.Name
            if (-not (Test-Path -LiteralPath $dest)) {
                # kernel memory: the copy is created EMPTY, locked to Administrators/SYSTEM, and only then filled (the data folder itself is readable by Users)
                New-Item -ItemType File -Path $dest | Out-Null
                & "$([Environment]::GetFolderPath('System'))\icacls.exe" $dest /inheritance:r /grant:r '*S-1-5-32-544:F' '*S-1-5-18:F' /C /Q | Out-Null
                Copy-Item -LiteralPath $f.FullName -Destination $dest -Force
            }
            $info.copiedTo = "crashes/$($f.Name)"
            $dumps = @(Get-ChildItem -LiteralPath $CrashDir -Filter '*.dmp' -File | Sort-Object LastWriteTime -Descending)
            if ($dumps.Count -gt $MaxDumpCopies) { Add-Type -AssemblyName Microsoft.VisualBasic; $dumps | Select-Object -Skip $MaxDumpCopies | ForEach-Object { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($_.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin') } }
        }
        return $info
    } catch { return [ordered]@{ file = $null; error = $_.Exception.Message } }
}

# ------------------------------------------------------------ crash record writer
function Write-CrashRecord($events, [bool]$boot, [switch]$Simulated) {
    $groups = @{ unexpected = @(); bugcheck = @(); whea = @(); tdr = @(); disk = @(); app = @() }
    foreach ($e in $events) { $groups[(Classify-Event $e)] += $e }

    # --- bugcheck (WER 1001 text, or Kernel-Power 41 data)
    $bug = $null
    foreach ($e in $groups['bugcheck']) {
        if ($e.message -match 'bugcheck was:\s*(0x[0-9a-fA-F]+)\s*\(([^)]*)\)') {
            $bug = Get-BugcheckInfo ([Convert]::ToInt64($matches[1], 16)) (($matches[2] -split ',') | ForEach-Object { $_.Trim() })
        } elseif ($e.data['param1']) {
            $bug = Get-BugcheckInfo ([long](To-U64 $e.data['param1'])) @($e.data['param2'], $e.data['param3'], $e.data['param4'], $e.data['param5'])
        }
    }
    if (-not $bug) {
        foreach ($e in $groups['unexpected']) {
            $bc = $e.data['BugcheckCode']
            if ($bc -and (To-U64 $bc) -ne 0) {
                $bug = Get-BugcheckInfo ([long](To-U64 $bc)) @(foreach ($i in 1..4) { '0x{0:X}' -f (To-U64 $e.data["BugcheckParameter$i"]) })
            }
        }
    }

    # disk / NTFS / storage-driver events alone are NOT a crash (a USB stick pulled, a card reader with no card, a retried read): no shutdown
    # (Kernel-Power 41 / EventLog 6008) and no bugcheck (1001) means the PC kept running. Logged only; the app shows nothing for them.
    if (-not $Simulated -and $groups['disk'].Count -and -not ($groups['unexpected'].Count -or $groups['bugcheck'].Count -or $groups['whea'].Count -or $groups['tdr'].Count -or $groups['app'].Count)) {
        Write-Log 'INFO' ("disk warning (not a crash): {0} storage event(s), no unexpected shutdown" -f $groups['disk'].Count)
        return
    }

    $type = if ($bug) { 'BSOD' }
            elseif ($groups['unexpected'].Count) { 'hard reset/power loss' }
            elseif ($groups['whea'].Count) { 'WHEA hardware error' }
            elseif ($groups['tdr'].Count) { 'GPU driver crash' }
            else { 'app crash' }

    # --- app details
    $apps = foreach ($e in $groups['app']) {
        $d = $e.data
        $exe = if ($d['AppName']) { $d['AppName'] } elseif ($d['p0']) { $d['p0'] } else { $null }
        $mod = if ($d['ModuleName']) { $d['ModuleName'] } elseif ($d['p3'] -and $e.provider -eq 'Application Error') { $d['p3'] } else { $null }
        $exc = if ($d['ExceptionCode']) { $d['ExceptionCode'] } elseif ($d['p6'] -and $e.provider -eq 'Application Error') { $d['p6'] } else { $null }
        if ($e.provider -eq 'Windows Error Reporting') {
            if ($e.message -notmatch 'APPCRASH|AppHang|BEX|MoAppCrash|MoAppHang') { continue }
            if ($e.message -match 'P1:\s*(\S+)') { $exe = $matches[1] }
            if ($e.message -match 'P4:\s*(\S+)') { $mod = $matches[1] }
        }
        [ordered]@{ time = $e.time; kind = $(if ($e.provider -eq 'Application Hang' -or $e.message -match 'AppHang') { 'hang' } else { 'crash' }); exe = $exe; faultingModule = $mod; exceptionCode = $exc }
    }
    $apps = @($apps)
    if ($type -eq 'app crash' -and -not $apps.Count) { return }   # only WER noise
    $appName = if ($apps.Count) { ($apps | Group-Object { $_.exe } | Sort-Object Count -Descending | Select-Object -First 1).Name } else { $null }

    # --- timing
    $evTimes = @($events | ForEach-Object { $_.t } | Sort-Object)
    $crashTime = $evTimes[0]
    $lastAlive = $null
    if ($script:State['lastAlive']) { $lastAlive = To-Local $script:State['lastAlive'] }
    foreach ($e in $groups['unexpected']) {
        if ($e.provider -eq 'EventLog' -and $e.data['p0'] -and $e.data['p1']) {
            try { $crashTime = [DateTime]::Parse(($e.data['p1'] -replace '[\u200e\u200f]', '') + ' ' + ($e.data['p0'] -replace '[\u200e\u200f]', '')) } catch { }
        }
    }

    # --- black box snapshot
    $bb = $null; $bbHeader = $null; $bbRaw = @()
    $isBootCrash = $boot -and ($type -in 'BSOD', 'hard reset/power loss')
    if ($Simulated) {
        $bbHeader = $script:BbCols -join ','; $bbRaw = @((BB-Rows))
        if (-not $bbRaw.Count -and $script:PrevBb) { $bbHeader = $script:PrevBb.header; $bbRaw = $script:PrevBb.rows }
    } elseif ($isBootCrash) {
        if ($script:PrevBb -and -not $script:PrevBbUsed) {
            $bbHeader = $script:PrevBb.header; $bbRaw = $script:PrevBb.rows; $script:PrevBbUsed = $true
            if (-not $groups['unexpected'].Where({ $_.provider -eq 'EventLog' }).Count -and $lastAlive) { $crashTime = $lastAlive }
        }
    } else {
        $bbHeader = $script:BbCols -join ','
        $cut = $crashTime.AddSeconds(5).ToString('yyyy-MM-ddTHH:mm:ss')
        $bbRaw = @((BB-Rows) | Where-Object { $_.Substring(0, 19) -le $cut })
    }
    if ($type -eq 'app crash' -and -not $Simulated) { $bbRaw = @() }    # plain app crashes: no black box
    if ($bbRaw.Count -and $bbHeader) {
        # privacy: blank the foreground column (rows from an older collector may still hold app names); column count kept
        $fgIx = [array]::IndexOf(@($bbHeader.Split(',')), 'foreground')
        if ($fgIx -ge 0) {
            $bbRaw = @(foreach ($r in $bbRaw) { if (-not $r) { $r; continue }; $p = $r.Split(','); if ($fgIx -lt $p.Count) { $p[$fgIx] = '' }; $p -join ',' })
        }
    }
    if ($bbRaw.Count) { $bb = Parse-BbRows $bbHeader $bbRaw }

    $id = $crashTime.ToString('yyyy-MM-dd_HHmmss')
    if ($Simulated) { $id += '_SIMULATED' }
    $n = 1; $baseId = $id
    while (Test-Path -LiteralPath (Join-Path $CrashDir "$id.json")) { $n++; $id = "$baseId-$n" }

    # --- repeated app crashes (index, last 30 days)
    $index = @()
    $ix = Read-JsonFile $CrashIndex
    if ($ix) { $index = @($ix) }
    $appRepeat = 1
    if ($appName) {
        $cutoff = (Get-Date).AddDays(-30)
        foreach ($c in $index) { try { if ($c.app -eq $appName -and [DateTime]::Parse($c.time) -ge $cutoff) { $appRepeat++ } } catch { } }
    }

    $dump = $null
    if ($type -eq 'BSOD' -or $Simulated) {
        $nb = if ($lastAlive) { $lastAlive.AddMinutes(-15) } else { $crashTime.AddHours(-1) }
        $dump = Get-NewestMinidump $nb
    }

    $likely = Get-LikelyCause $type $bug $groups $bb $appName $appRepeat
    $bbFile = $null
    if ($bbRaw.Count) {
        $bbFile = "${id}_blackbox.csv"
        [IO.File]::WriteAllText((Join-Path $CrashDir $bbFile), ($bbHeader + [Environment]::NewLine + ($bbRaw -join [Environment]::NewLine) + [Environment]::NewLine))
    }

    $rec = [ordered]@{
        schema      = 1
        id          = $id
        simulated   = [bool]$Simulated
        type        = $type
        time        = $crashTime.ToString('yyyy-MM-ddTHH:mm:sszzz')
        timeSource  = $(if ($Simulated) { 'simulated' } elseif ($isBootCrash -and $groups['unexpected'].Where({ $_.provider -eq 'EventLog' }).Count) { 'event 6008' } elseif ($isBootCrash -and $lastAlive -and $script:PrevBbUsed) { 'last black-box flush' } else { 'first event' })
        detectedAt  = NowIso
        lastAlive   = $script:State['lastAlive']
        bootTime    = (Get-Date).AddMilliseconds(-[Environment]::TickCount64).ToString('yyyy-MM-ddTHH:mm:sszzz')
        likelyCause = $likely
        nextSteps   = Get-NextSteps $likely.cause $type
        bugcheck    = $bug
        apps        = $apps
        counts      = [ordered]@{ unexpectedShutdown = $groups['unexpected'].Count; bugcheck = $groups['bugcheck'].Count; whea = $groups['whea'].Count; gpuTdr = $groups['tdr'].Count; disk = $groups['disk'].Count; app = $apps.Count }
        events      = @($events | Sort-Object { $_.t } | ForEach-Object { $o = [ordered]@{}; foreach ($k in $_.Keys) { if ($k -ne 't') { $o[$k] = $_[$k] } }; $o })
        minidump    = $dump
        dumpSettings= $script:DumpSettings
        blackbox    = if ($bb) { [ordered]@{
                          file = "crashes/$bbFile"; rows = $bb.rows.Count
                          from = $bb.rows[0]['time']; to = $bb.rows[-1]['time']
                          summary = [ordered]@{
                              cpuTempMax = Stat-Of $bb.rows 'cpu_temp' 'max'; gpuTempMax = Stat-Of $bb.rows 'gpu_temp' 'max'
                              gpuHotspotMax = Stat-Of $bb.rows 'gpu_hotspot' 'max'; gpuMemJunctionMax = Stat-Of $bb.rows 'gpu_mem_junction' 'max'
                              gpuPowerMax = Stat-Of $bb.rows 'gpu_power' 'max'; gpuPowerLimit = Stat-Of $bb.rows 'gpu_power_limit' 'max'
                              cpuPowerMax = Stat-Of $bb.rows 'cpu_power' 'max'; v12Min = Stat-Of $bb.rows 'v12' 'min'; v12Max = Stat-Of $bb.rows 'v12' 'max'
                              vcoreMax = Stat-Of $bb.rows 'vcore' 'max'; ramUsedMaxGB = Stat-Of $bb.rows 'ram_used_gb' 'max'
                              lastForeground = $null   # no longer recorded (privacy); key kept for old readers
                          }
                          columns = @($bb.cols)
                          data = @($bbRaw | ForEach-Object { , @($_.Split(',')) })
                      } } else { $null }
    }
    Write-Atomic (Join-Path $CrashDir "$id.json") ($rec | ConvertTo-Json -Depth 8)

    $summary = [ordered]@{
        id = $id; file = "crashes/$id.json"; time = $rec.time; type = $type; simulated = [bool]$Simulated
        likelyCause = $likely.cause; confidence = $likely.confidence
        bugcheck = if ($bug) { "$($bug.codeShort) $($bug.name)" } else { $null }
        app = $appName; hasBlackbox = [bool]$bb; hasMinidump = [bool]($dump -and $dump.copiedTo)
    }
    $newIndex = @(@($summary) + @($index) | Select-Object -First 300)
    Write-Atomic $CrashIndex (ConvertTo-Json -InputObject $newIndex -Depth 4)
    Write-Log 'WARN' "crash recorded: $id $type - $($likely.cause)"
    # recorded as an alert only for a real crash found AFTER the first scan (the first scan's look-back is history, not news). Record only: no toast.
    if ($boot -and -not $Simulated -and -not $script:FirstEventScan -and $type -in 'BSOD', 'hard reset/power loss' -and (Get-Command Raise-Alert -ErrorAction SilentlyContinue)) {
        Raise-Alert "crash-$id" 'critical' "Your PC had a crash ($type)" ("{0}. Likely cause: {1}. Open PC Manager > Crash history." -f $rec.time, $likely.cause)
    }
    return $id
}

# ------------------------------------------------------------ scan
function Check-Crashes([bool]$boot) {
    try {
        $nowUtc = [DateTime]::UtcNow
        $first = -not $script:State['lastEventScanUtc']
        $script:FirstEventScan = $first
        $since =if ($first) { $nowUtc.AddDays(-$FirstRunLookbackDays) } else { To-Utc $script:State['lastEventScanUtc'] }
        $events = [Collections.Generic.List[object]]::new()
        foreach ($e in (Read-Events 'System' $SysXPathCore $since)) { $events.Add($e) }
        if (-not $first) { foreach ($e in (Read-Events 'Application' $AppXPathCore $since)) { $events.Add($e) } }   # first run: skip old app noise
        if (-not $events.Count) { $script:State['lastEventScanUtc'] = $nowUtc.ToString('o'); Save-State; return }

        # cluster: events closer than 10 min belong to the same incident
        $sorted = @($events | Sort-Object { $_.t })
        $cluster = [Collections.Generic.List[object]]::new()
        $prevT = $null; $failT = $null
        foreach ($e in $sorted) {
            if ($prevT -and ($e.t - $prevT).TotalMinutes -gt 10 -and $cluster.Count) {
                try { [void](Write-CrashRecord @($cluster) $boot) } catch { Write-Log 'ERROR' "crash record failed: $($_.Exception.Message)"; if (-not $failT) { $failT = $cluster[0].t } }; $cluster = [Collections.Generic.List[object]]::new()
            }
            $cluster.Add($e); $prevT = $e.t
        }
        if ($cluster.Count) { try { [void](Write-CrashRecord @($cluster) $boot) } catch { Write-Log 'ERROR' "crash record failed: $($_.Exception.Message)"; if (-not $failT) { $failT = $cluster[0].t } } }
        # advance only past events whose record was written; a failed incident is retried next scan
        $script:State['lastEventScanUtc'] = if ($failT) { $failT.ToUniversalTime().AddSeconds(-1).ToString('o') } else { $nowUtc.ToString('o') }
        Save-State
    } catch { Write-Log 'ERROR' ("crash check failed: {0} @ {1}" -f $_.Exception.Message, (($_.ScriptStackTrace -split "`n")[0])) }
}

# ------------------------------------------------------------ simulation (test only)
function Invoke-SimulatedCrash {
    $t = Get-Date
    $fake = @(
        [ordered]@{ time = $t.ToString('yyyy-MM-ddTHH:mm:sszzz'); t = $t; log = 'System'; provider = 'Microsoft-Windows-Kernel-Power'; id = 41; level = 'Critical'
                    message = 'SIMULATED: The system has rebooted without cleanly shutting down first.'
                    data = [ordered]@{ BugcheckCode = '292'; BugcheckParameter1 = '0'; BugcheckParameter2 = '18446708889337462824'; BugcheckParameter3 = '0'; BugcheckParameter4 = '0' } },
        [ordered]@{ time = $t.ToString('yyyy-MM-ddTHH:mm:sszzz'); t = $t; log = 'System'; provider = 'Microsoft-Windows-WHEA-Logger'; id = 18; level = 'Error'
                    message = 'SIMULATED: A fatal hardware error has occurred. Component: Processor Core. Error Source: Machine Check Exception.'; data = [ordered]@{} }
    )
    return (Write-CrashRecord $fake $true -Simulated)
}
