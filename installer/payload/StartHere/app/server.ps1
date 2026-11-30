# PC Manager - local backend (Windows PowerShell 5.1)
# Desktop listener: http://127.0.0.1:48777/ only (no admin / urlacl needed). Started hidden by Start-PCManager.vbs.
# The phone companion is a separate program (app\phone\). This server never binds port 48778.
# On demand only: started by Start-PCManager.vbs, exits after 90 s with no request/heartbeat. No logon task starts it any more
# (the PCManager-Helper task was retired in 0.2; -Helper stays only for manual use and keeps it running without the idle exit).
# Errors -> app\server.log (kept < 1 MB). Nothing from a request body is ever executed: ids are looked up in fixed whitelists.
param(
    [switch]$Helper                  # manual use only (the logon task is retired): stays running, no idle exit
)
$ErrorActionPreference = 'Stop'

# ---------------- single instance (before anything else: no add-on, monitor or listener starts in a 2nd copy) ----------------
# A second start (task fired twice, VBS + task, manual run) exits here at once, so two servers never fight over port 48777.
$mutex = New-Object System.Threading.Mutex($false, 'Local\PCManagerServer48777')
$haveMutex = $false
try { $haveMutex = $mutex.WaitOne(3000) } catch [System.Threading.AbandonedMutexException] { $haveMutex = $true }   # previous copy was killed: we own it now
if (-not $haveMutex) {
    try { Add-Content -Path (Join-Path $PSScriptRoot 'server.log') -Value ("{0:yyyy-MM-dd HH:mm:ss}  another server instance is running (pid {1} exits)" -f (Get-Date), $PID) -Encoding UTF8 } catch { }
    exit 0
}$Port   = 48777
$Prefix = "http://127.0.0.1:$Port/"
$AppDir = $PSScriptRoot
$Root   = Split-Path $AppDir -Parent

# ---------------- shared state ----------------
$State = [hashtable]::Synchronized(@{})
# Stable token: generated once, stored in app\token.dat, reused on restart so open windows keep working.
# Protection: the file inherits the Developer folder ACL (this user, SYSTEM and Administrators only; other local accounts have no access).
$tokFile = Join-Path $AppDir 'token.dat'; $tok = $null
try { if (Test-Path -LiteralPath $tokFile) { $tok = ([IO.File]::ReadAllText($tokFile)).Trim(); if ($tok -notmatch '\A[0-9a-f]{32}\z') { $tok = $null } } } catch { $tok = $null }
if (-not $tok) {
    $bytes = New-Object byte[] 16
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $tok = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    # atomic: write a temp file, then swap it in (a crash never leaves a half-written token.dat).
    # icacls also tries to narrow the file to this user + SYSTEM; errors are ignored, so the Developer folder ACL is what protects it.
    try {
        $tokTmp = "$tokFile.tmp-$PID"
        [IO.File]::WriteAllText($tokTmp, $tok)
        & icacls.exe $tokTmp /inheritance:r /grant:r "$($env:USERDOMAIN)\$($env:USERNAME):F" '*S-1-5-18:F' | Out-Null
        if ([IO.File]::Exists($tokFile)) { [IO.File]::Replace($tokTmp, $tokFile, [NullString]::Value) } else { [IO.File]::Move($tokTmp, $tokFile) }
    } catch { try { [IO.File]::WriteAllText($tokFile, $tok); & icacls.exe $tokFile /inheritance:r /grant:r "$($env:USERDOMAIN)\$($env:USERNAME):F" '*S-1-5-18:F' | Out-Null } catch { } }   # fallback write; still covered by the Developer folder ACL
}
$State.Token    = $tok
$State.Root     = $Root
$State.AppDir   = $AppDir
$State.Origin   = "http://127.0.0.1:$Port"
$State.HostHdr  = "127.0.0.1:$Port"
$State.LogPath  = Join-Path $AppDir 'server.log'
$State.LastSeen = Get-Date
$State.Cache    = [hashtable]::Synchronized(@{})
$State.Started  = Get-Date
$State.Profile  = [Environment]::GetFolderPath('UserProfile')
$State.Desktop  = [Environment]::GetFolderPath('Desktop')
$State.DevDir   = Split-Path $Root -Parent   # ...\Developer on the second drive (Start Here sits in it)
$State.Launchers= Join-Path $State.DevDir 'AI\Launchers'
$State.GameModeVbs = Join-Path $State.DevDir 'Game Mode\Game Mode.vbs'
$State.GameModePs1 = Join-Path $State.DevDir 'Game Mode\GameMode.ps1'
$State.GameModeHold = Join-Path $State.DevDir 'Game Mode\ai-hold.flag'   # written by GameMode.ps1 on engage, removed on Restore
$State.FitWallpaper = Join-Path $State.DevDir 'Developer - Hari\Tools\fit-wallpaper-to-screen.ps1'
$State.Recenter = Join-Path $State.DevDir 'Developer - Hari\Tools\recenter-gift.ps1'
$State.Telemetry = Join-Path $AppDir 'telemetry'
$State.Helper = [bool]$Helper
$State.Version = '1.0'
$ol = Join-Path $State.DevDir 'AI\Ollama\Program\ollama.exe'
if (-not (Test-Path $ol)) { $c = Get-Command ollama.exe -ErrorAction SilentlyContinue; if ($c) { $ol = $c.Source } else { $ol = $null } }
$State.Ollama = $ol
$smi = Join-Path $env:WINDIR 'System32\nvidia-smi.exe'
if (-not (Test-Path $smi)) { $smi = $null }
$State.Smi = $smi

# ---------------- library (also loaded into every worker runspace) ----------------
$Lib = @'
function Write-HGLog([string]$msg) {
    try {
        $p = $State.LogPath
        if ((Test-Path $p) -and ((Get-Item $p).Length -gt 900KB)) {
            $keep = Get-Content $p -Tail 200
            Set-Content -Path $p -Value $keep -Encoding UTF8
        }
        Add-Content -Path $p -Value ("{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $msg) -Encoding UTF8
    } catch { }
}

function ConvertTo-HGJson($obj) { ConvertTo-Json -InputObject $obj -Depth 8 -Compress }

function Send-HGBytes($ctx, [int]$code, [string]$type, [byte[]]$body, [hashtable]$extraHeaders = $null) {
    try {
        $r = $ctx.Response
        $r.StatusCode = $code
        $r.ContentType = $type
        $r.Headers['Cache-Control'] = 'no-store'
        $r.Headers['X-Content-Type-Options'] = 'nosniff'
        $r.Headers['X-Frame-Options'] = 'DENY'
        $r.Headers['Referrer-Policy'] = 'same-origin'
        if ($type -like 'text/html*') { $r.Headers['Content-Security-Policy'] = "default-src 'self'; connect-src 'self' http://127.0.0.1:48779; img-src 'self' data: blob:; media-src 'self' blob: data:; manifest-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" }
        if ($extraHeaders) { foreach ($k in $extraHeaders.Keys) { $r.Headers[$k] = $extraHeaders[$k] } }
        $r.ContentLength64 = $body.Length
        if ($ctx.Request.HttpMethod -ne 'HEAD') { $r.OutputStream.Write($body, 0, $body.Length) }
        $r.OutputStream.Close()
    } catch {
        # the page/tab went away before the reply was written (reload, closed window): normal, not worth a log line
        $m = "$($_.Exception.Message)"
        if ($m -notmatch 'network name is no longer available|nonexistent network connection|connection was forcibly closed|connection was aborted|An existing connection') { Write-HGLog "send failed: $m" }
        try { $ctx.Response.Abort() } catch { }
    }
}

# Atomic text write: temp file in the same folder, then [IO.File]::Replace (or Move when the target is new).
function Save-HGFileAtomic([string]$path, [string]$text) {
    $tmp = "$path.tmp-$PID-$([Threading.Thread]::CurrentThread.ManagedThreadId)"
    [IO.File]::WriteAllText($tmp, $text, (New-Object Text.UTF8Encoding($false)))
    try {
        if ([IO.File]::Exists($path)) { [IO.File]::Replace($tmp, $path, [NullString]::Value) } else { [IO.File]::Move($tmp, $path) }
    } catch {
        # Replace can be refused (e.g. another reader holds the file without delete sharing): fall back to an overwrite
        try { [IO.File]::Copy($tmp, $path, $true) } finally { try { [IO.File]::Delete($tmp) } catch { } }
    }
}

function Send-HGJson($ctx, $obj, [int]$code = 200) {
    Send-HGBytes $ctx $code 'application/json; charset=utf-8' ([Text.Encoding]::UTF8.GetBytes((ConvertTo-HGJson $obj)))
}

function Get-HGCached([string]$key, [double]$ttl, [scriptblock]$make) {
    $e = $State.Cache[$key]
    if ($e -and ([DateTime]::UtcNow - $e.T).TotalSeconds -lt $ttl) { return $e.V }
    $bk = "busy|$key"
    if ($State.Cache[$bk]) {
        if ($e) { return $e.V }   # someone else is refreshing: serve the stale value
        for ($i = 0; $i -lt 300 -and $State.Cache[$bk]; $i++) { Start-Sleep -Milliseconds 100 }
        $e = $State.Cache[$key]; if ($e) { return $e.V }
    }
    $State.Cache[$bk] = $true
    try { $v = & $make; $State.Cache[$key] = @{ T = [DateTime]::UtcNow; V = $v } } finally { $State.Cache.Remove($bk) }
    return $v
}

function Get-HGListenPorts {
    # local TCP listener table (no connection attempt; a closed localhost port otherwise costs the whole timeout)
    $e = $State.Cache['listen']
    if ($e -and ([DateTime]::UtcNow - $e.T).TotalMilliseconds -lt 1500) { return $e.V }
    $set = New-Object 'System.Collections.Generic.HashSet[int]'
    try { foreach ($ep in [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()) { [void]$set.Add($ep.Port) } } catch { return $null }
    $State.Cache['listen'] = @{ T = [DateTime]::UtcNow; V = $set }
    , $set
}
function Test-HGPort([int]$port, [int]$ms = 200) {
    $ls = Get-HGListenPorts
    if ($null -ne $ls -and -not $ls.Contains($port)) { return $false }
    Add-HGNet "127.0.0.1:$port" 'port check'
    $c = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $c.BeginConnect('127.0.0.1', $port, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne($ms) -and $c.Connected) { $c.EndConnect($iar); return $true }
        return $false
    } catch { return $false } finally { $c.Close() }
}

function Get-HGGpu {
    Get-HGCached 'gpu' 10 {
        if (-not $State.Smi) { return $null }
        try {
            $cap = Invoke-HGCapture $State.Smi '--query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total,driver_version --format=csv,noheader,nounits' 3000
            $line = @($cap.out -split "`r?`n" | Where-Object { $_.Trim() })[0]
            if (-not $line) { return $null }
            $f = $line -split ',\s*'
            $num = { param($s) $d = 0.0; if ([double]::TryParse("$s".Trim(), [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d)) { [long][math]::Round($d) } else { $null } }
            [ordered]@{ name = $f[0].Trim(); tempC = (& $num $f[1]); utilPct = (& $num $f[2]); vramUsedMB = (& $num $f[3]); vramTotalMB = (& $num $f[4]); driver = "$($f[5])".Trim() }
        } catch { Write-HGLog "nvidia-smi: $($_.Exception.Message)"; $null }
    }
}

function Get-HGCpuLoad {
    Get-HGCached 'cpu' 2 {
        try {
            if (-not $State.Cache['pc']) { $State.Cache['pc'] = New-Object System.Diagnostics.PerformanceCounter('Processor Information', '% Processor Utility', '_Total'); [void]$State.Cache['pc'].NextValue(); Start-Sleep -Milliseconds 250 }
            $v = [Math]::Max(0, [Math]::Min(100, [Math]::Round($State.Cache['pc'].NextValue(), 0)))
            [int]$v
        } catch {
            try { [int](Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average } catch { $null }
        }
    }
}

function Get-HGCpuTemp {
    # from the telemetry collector (LibreHardwareMonitor); <= 0 or missing = unknown. No WMI thermal-zone read.
    try { $l = Read-HGJsonFile (Join-Path $State.Telemetry 'live.json'); if ($l -and [double]$l.cpu.packageTemp -gt 0) { return [math]::Round([double]$l.cpu.packageTemp, 0) } } catch { }
    $null
}
function Get-HGRam {
    Get-HGCached 'ram' 2 {
        $os = Get-CimInstance Win32_OperatingSystem
        $tot = $os.TotalVisibleMemorySize / 1MB; $free = $os.FreePhysicalMemory / 1MB
        [ordered]@{ usedGB = [Math]::Round($tot - $free, 1); totalGB = [Math]::Round($tot, 1) }
    }
}

function Get-HGDrives {
    $out = @()
    foreach ($l in 'C', 'G') {
        try {
            $d = New-Object System.IO.DriveInfo("$l`:\")
            if ($d.IsReady) { $out += [ordered]@{ letter = $l; label = $d.VolumeLabel; freeGB = [Math]::Round($d.AvailableFreeSpace / 1GB, 1); totalGB = [Math]::Round($d.TotalSize / 1GB, 1) } }
        } catch { }
    }
    , $out
}

function Get-HGBoot {
    Get-HGCached 'boot' 86400 { (Get-CimInstance Win32_OperatingSystem).LastBootUpTime }
}

function Format-HGSpan($ts) {
    if ($ts.TotalDays -ge 1) { '{0}d {1}h {2}m' -f [int][Math]::Floor($ts.TotalDays), $ts.Hours, $ts.Minutes } else { '{0}h {1}m' -f $ts.Hours, $ts.Minutes }
}

function Get-HGStatus {
    $up = (Get-Date) - (Get-HGBoot)
    $svc = Get-HGCached 'svc' 3 { [ordered]@{ ollama = (Test-HGPort 11434); comfyui = (Test-HGPort 8188); voice = (Test-HGPort 7861) } }
    $build = Get-HGCached 'build' 60 { $bt = $null; try { $bt = [IO.File]::GetLastWriteTime((Join-Path $State.Root 'index.html')) } catch { }; [ordered]@{ date = $(if ($bt) { $bt.ToString('yyyy-MM-dd') } else { $null }); time = $(if ($bt) { $bt.ToString('s') } else { $null }) } }
    $live = Get-HGLiveFresh
    if ($live) {
        $cpu = [ordered]@{ loadPct = $(if ($live.cpu.load -ne $null -and [double]$live.cpu.load -ge 0 -and [double]$live.cpu.load -le 100) { [int][math]::Round($live.cpu.load) } else { Get-HGCpuLoad }); tempC = $(if ($live.cpu.packageTemp -gt 0) { [math]::Round($live.cpu.packageTemp, 0) } else { $null }) }
        $ram = [ordered]@{ usedGB = [math]::Round([double]$live.ram.usedGB, 1); totalGB = [math]::Round([double]$live.ram.totalGB, 1) }
        $gpu = $null
        if ($live.gpu -and $live.gpu.name) { $gpu = [ordered]@{ name = $live.gpu.name; tempC = $(if ($live.gpu.temp -ne $null) { [int][math]::Round([double]$live.gpu.temp) } else { $null }); utilPct = $(if ($live.gpu.load -ne $null -and [double]$live.gpu.load -ge 0 -and [double]$live.gpu.load -le 100) { [int][math]::Round([double]$live.gpu.load) } else { $gg = Get-HGGpu; if ($gg) { $gg.utilPct } else { $null } }); vramUsedMB = [long]$live.gpu.vramUsedMB; vramTotalMB = [long]$live.gpu.vramTotalMB; driver = (Get-HGCached 'gpudrv' 21600 { $g = Get-HGGpu; if ($g) { $g.driver } else { $null } }) } }
        $source = 'telemetry'
    } else {
        $cpu = [ordered]@{ loadPct = (Get-HGCpuLoad); tempC = (Get-HGCpuTemp) }; $ram = (Get-HGRam); $gpu = (Get-HGGpu); $source = 'direct'
    }
    [ordered]@{
        version  = $State.Version
        buildDate = $build.date
        buildTime = $build.time
        source   = $source
        cpu      = $cpu
        ram      = $ram
        gpu      = $gpu
        ai       = (Get-HGAiStatus)
        drives   = (Get-HGDrives)
        services = $svc
        display  = (Get-HGDisplay)
        uptime   = (Format-HGSpan $up)
        uptimeSec = [int]$up.TotalSeconds
    }
}

# Primary display: current mode and the best refresh rate this monitor offers (EnumDisplaySettings over all modes).
function Get-HGDisplay {
    Get-HGCached 'display' 15 {
        try {
            if (-not ('HGDisplay' -as [type])) { return $null }
            $d = [HGDisplay]::Get()
            if (-not $d) { return $null }
            # some monitors/drivers report 0 for the best rate at this mode: fall back to the native-mode best, never below the current rate, else null
            $mx = [int]$d[3]; if ($mx -le 0) { $mx = [int]$d[6] }; if ($mx -gt 0 -and $mx -lt [int]$d[2]) { $mx = [int]$d[2] }; if ($mx -le 0) { $mx = $null }
            [ordered]@{ width = $d[0]; height = $d[1]; hz = $d[2]; maxHz = $mx; nativeWidth = $d[4]; nativeHeight = $d[5]; maxHzNative = $(if ([int]$d[6] -gt 0) { $d[6] } else { $null }) }
        } catch { Write-HGLog "display: $($_.Exception.Message)"; $null }
    }
}

# Recent crash-type events (last 7 days), newest first.
function Get-HGCrashes {
    Get-HGCached 'crashes' 30 {
        $since = (Get-Date).AddDays(-7); $items = New-Object System.Collections.ArrayList
        $defs = @(
            @('unexpected-shutdown', @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 41; StartTime = $since }),
            @('hardware-error', @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; StartTime = $since }),
            @('gpu-driver-reset', @{ LogName = 'System'; ProviderName = 'Display'; Id = 4101; StartTime = $since }),
            @('gpu-driver-reset', @{ LogName = 'System'; ProviderName = 'nvlddmkm'; StartTime = $since }),
            @('app-crash', @{ LogName = 'Application'; ProviderName = 'Application Error'; Id = 1000; StartTime = $since })
        )
        foreach ($d in $defs) {
            foreach ($e in @(Get-WinEvent -FilterHashtable $d[1] -MaxEvents 50 -ErrorAction SilentlyContinue)) {
                $msg = ''
                if ($d[0] -eq 'app-crash') { try { $msg = 'App closed unexpectedly: ' + $e.Properties[0].Value } catch { } }
                if (-not $msg) { try { $msg = (($e.Message -split "`r?`n")[0]).Trim() } catch { } }
                if ($msg.Length -gt 160) { $msg = $msg.Substring(0, 160) + '...' }
                [void]$items.Add([ordered]@{ time = $e.TimeCreated.ToString('s'); kind = $d[0]; source = $e.ProviderName; id = $e.Id; message = $msg })
            }
        }
        $sorted = @($items | Sort-Object { $_.time } -Descending | Select-Object -First 50)
        $counts = [ordered]@{}; foreach ($k in 'unexpected-shutdown', 'hardware-error', 'gpu-driver-reset', 'app-crash') { $counts[$k] = @($items | Where-Object { $_.kind -eq $k }).Count }
        [ordered]@{ generated = (Get-Date).ToString('s'); days = 7; counts = $counts; items = $sorted }
    }
}

# Telemetry collector output (app\telemetry). live.json is written every ~2 s by collector.ps1.
function Get-HGSensors {
    $f = Join-Path $State.Telemetry 'live.json'
    if (-not (Test-Path -LiteralPath $f)) { return @{ available = $false; message = 'Sensor collector is not running yet.' } }
    try { $o = [IO.File]::ReadAllText($f) | ConvertFrom-Json; Repair-HGPct $o; $age = ((Get-Date) - (Get-Item -LiteralPath $f).LastWriteTime).TotalSeconds; $o | Add-Member -NotePropertyName ageSec -NotePropertyValue ([int]$age) -Force; $o | Add-Member -NotePropertyName available -NotePropertyValue $true -Force; $o }
    catch { @{ available = $false; message = 'Sensor data is being written, try again.' } }
}
# Clamp every percentage in the collector output to 0-100; invalid values (e.g. 60129542147) become null.
function Repair-HGPct($o) {
    $fix = { param($obj, [string[]]$props) if (-not $obj) { return }; foreach ($p in $props) { if ($obj.PSObject.Properties[$p]) { $v = $obj.$p; $d = 0.0; if ($v -eq $null -or -not [double]::TryParse("$v", [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d) -or $d -lt 0 -or $d -gt 100) { $obj.$p = $null } } } }
    & $fix $o.cpu @('load'); & $fix $o.gpu @('load', 'fanPct'); & $fix $o.ram @('loadPct')
    if ($o.cpu -and $o.cpu.cores) { foreach ($c in @($o.cpu.cores)) { & $fix $c @('load') } }
    if ($o.gpu -and $o.gpu.fans) { foreach ($c in @($o.gpu.fans)) { & $fix $c @('pct') } }
    foreach ($tp in @(@($o.cpu, 'packageTemp'), @($o.gpu, 'temp'), @($o.gpu, 'hotspot'), @($o.gpu, 'memJunction'))) { if ($tp[0] -and $tp[0].PSObject.Properties[$tp[1]]) { $d = 0.0; if (-not [double]::TryParse("$($tp[0].($tp[1]))", [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d) -or $d -le 0 -or $d -gt 150) { $tp[0].($tp[1]) = $null } } }
}
function Get-HGHistory { @{ available = $false; message = 'History endpoint is waiting for the telemetry schema.' } }

# Runs Game Mode non-interactively with {{OWNER_PLAIN}}'s saved keep list.
function Invoke-HGGameModeEngage {
    if (-not (Test-Path -LiteralPath $State.GameModePs1)) { return @{ ok = $false; message = 'Game Mode is not installed.' } }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $State.GameModePs1 + '" -Engage'
    $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $p = [System.Diagnostics.Process]::Start($psi)
    try {
        $errTask = $p.StandardError.ReadToEndAsync(); $outTask = $p.StandardOutput.ReadToEndAsync()
        # 90 s cap (engage needs about 60 s at worst), so a stuck run frees this worker sooner
        if (-not $p.WaitForExit(90000)) { try { $p.Kill() } catch { }; return @{ ok = $false; message = 'Game Mode took too long.' } }
        $exitCode = $p.ExitCode
    } finally { try { $p.Dispose() } catch { } }
    $out = $outTask.Result
    $line = @($out -split "`r?`n" | Where-Object { $_.Trim().StartsWith('{') }) | Select-Object -Last 1
    $j = $null; try { $j = $line | ConvertFrom-Json } catch { }
    if ($exitCode -eq 2 -or ($j -and $j.needsSetup)) { return @{ ok = $false; needsSetup = $true; message = 'Open Game Mode on the PC once to choose which apps to keep.' } }
    if (-not $j) { Write-HGLog "game-mode-engage: exit $exitCode no JSON. $($errTask.Result)"; return @{ ok = $false; message = 'Game Mode did not report back.' } }
    $r = [ordered]@{ ok = [bool]$j.ok; message = 'Game Mode on.'; result = $j }
    $bits = @()
    if ($j.closed) { $bits += "closed $(@($j.closed).Count) app(s)" }
    if ($j.vramFreedMB) { $bits += "freed $($j.vramFreedMB) MB graphics memory" }
    if ($j.ramFreedMB) { $bits += "freed $($j.ramFreedMB) MB RAM" }
    if ($bits.Count) { $r.message = 'Game Mode on: ' + ($bits -join ', ') + '.' }
    if (Test-HGGameModeHold) { $r.aiHold = $true; $r.message += ' AI stays off until you press Restore in Game Mode.' }
    $r
}

function Invoke-HGStartAi([string]$appId) {
    if (Test-HGGameModeHold) { return (Get-HGGameModeHoldReply) }
    Update-HGApps
    $app = $State.Apps | Where-Object { $_.id -eq $appId } | Select-Object -First 1
    if (-not $app -or -not $app.available) { return @{ ok = $false; message = 'That AI app is not installed.' } }
    Start-HGTarget $app; @{ ok = $true; message = "Starting $($app.name) on the PC..." }
}

# Action availability for the UI (/api/actions).
function Get-HGActionList {
    $ids = 'game-mode', 'game-mode-engage', 'stop-ai', 'start-ai-chat', 'start-ai-studio', 'start-voice-studio', 'recenter-gift', 'fit-wallpaper', 'flush-dns', 'restart-explorer', 'open-reliability', 'open-eventviewer', 'open-devmgr', 'open-storage', 'open-update', 'open-display', 'open-sound', 'open-background', 'open-diskcleanup', 'test-internet', 'benchmark', 'widget-on', 'widget-off', 'repair', 'rename-app', 'rename-shortcut', 'set-icon', 'fan-profile', 'launch-game', 'open-clip', 'reveal-clip', 'pair-phone', 'forget-phones'
    @($ids | ForEach-Object {
        $av = switch ($_) { 'fit-wallpaper' { Test-Path -LiteralPath $State.FitWallpaper } 'recenter-gift' { Test-Path -LiteralPath $State.Recenter } 'game-mode-engage' { Test-Path -LiteralPath $State.GameModePs1 } 'benchmark' { Test-Path -LiteralPath (Get-HGBenchScript) } { $_ -in 'widget-on', 'widget-off' } { Test-Path -LiteralPath (Join-Path $State.AppDir 'widget\Widget.vbs') } default { $true } }
        [ordered]@{ id = $_; available = [bool]$av }
    })
}

# ---------- launch / actions ----------
function Start-HGTarget($app) {
    switch ($app.Kind) {
        'dir' { Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('"' + $app.Target + '"') }
        'uri' { Start-Process -FilePath $app.Target }
        'cmd' { Start-Process -FilePath $app.Target -WindowStyle Hidden }
        'aumid' { Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('shell:AppsFolder\' + $app.Target) }
        'vbs' { Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList ('"' + $app.Target + '"') }
        'mole' {
            # Visible terminal that stays open, so Mole's own preview and confirm prompts are seen. Target is clean|analyze|uninstall.
            if ($app.Target -notin 'clean', 'analyze', 'uninstall') { throw "bad mole command" }
            $runner = Join-Path $State.AppDir 'mole-run.ps1'
            $ps = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
            $psArgs = '-NoExit -NoProfile -ExecutionPolicy Bypass -File "' + $runner + '" -Command ' + $app.Target + ' -MoleDir "' + (Join-Path $env:LOCALAPPDATA 'Programs\mole-cli') + '"'
            $wt = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\wt.exe'
            $ok = $false
            if (Test-Path -LiteralPath $wt) { try { Start-Process -FilePath $wt -ArgumentList ('-w new --title "Mole: ' + $app.Target + '" "' + $ps + '" ' + $psArgs) -ErrorAction Stop; $ok = $true } catch { Write-HGLog "mole wt: $($_.Exception.Message)" } }
            if (-not $ok) { Start-Process -FilePath $ps -ArgumentList $psArgs -WindowStyle Normal }
        }
        'codedir' { Start-Process -FilePath $app.Exe -ArgumentList @('--new-window', ('"' + $app.Target + '"')) }
        default { Start-Process -FilePath $app.Target }
    }
}

# The second SSD (label "Data", was "Gaming" on {{GAMES_DRIVE}}). Found by label so code works before and after the {{GAMES_DRIVE}} to D: move.
# Returns 'G:' or 'D:' style. Fallback: a drive holding \AI or \Riot Games, else {{GAMES_DRIVE}}. Cached 5 min.
function Get-HGDataDrive {
    Get-HGCached 'datadrive' 300 {
        $l = $null
        try { $l = Get-Volume -ErrorAction Stop | Where-Object { $_.DriveType -eq 'Fixed' -and $_.DriveLetter -and $_.FileSystemLabel -in 'Data', 'Gaming' } | Select-Object -First 1 -ExpandProperty DriveLetter } catch { }
        if (-not $l) { foreach ($c in 'G', 'D') { if ((Test-Path -LiteralPath "$($c):\AI") -or (Test-Path -LiteralPath "$($c):\Riot Games")) { $l = $c; break } } }
        if (-not $l) { $l = 'G' }
        "$($l):".ToUpper()
    }
}

# Drive letters where each launcher keeps its installed games, read from app\games.json (scan-games.ps1). Launcher ids
# in games.json match the /api/apps ids (steam, epic, battlenet, riot, ea, ubisoft, rockstar, minecraft). Cached 60 s.
function Get-HGLauncherDrives {
    Get-HGCached 'launcherdrives' 60 {
        $m = @{}
        try {
            $j = Read-HGJsonFile (Join-Path $State.AppDir 'games.json')
            foreach ($g in @($(if ($j -and $j.games) { $j.games } else { @() }))) {
                $id = "$($g.launcher)"; $d = "$($g.drive)"; if (-not $id -or $d -notmatch '^[A-Z]:$') { continue }
                if ($d -eq 'G:' -and -not (Test-Path -LiteralPath '{{GAMES_DRIVE}}\')) { $d = Get-HGDataDrive }   # games.json written before {{GAMES_DRIVE}} became D:
                if (-not $m.ContainsKey($id)) { $m[$id] = New-Object System.Collections.ArrayList }
                if (-not $m[$id].Contains($d)) { [void]$m[$id].Add($d) }
            }
        } catch { }
        $o = @{}; foreach ($k in $m.Keys) { $o[$k] = @($m[$k] | Sort-Object) }; $o
    }
}
function Update-HGApps {
    if (-not $State.AppsAt -or ((Get-Date) - $State.AppsAt).TotalSeconds -gt 30) {
        try { $State.Apps = Resolve-HGApps; $State.AppsAt = Get-Date } catch { Write-HGLog "resolve apps: $($_.Exception.Message)" }
    }
}

function Invoke-HGLaunch([string]$id) {
    Update-HGApps
    $app = $State.Apps | Where-Object { $_.id -eq $id } | Select-Object -First 1
    if (-not $app) { return @{ ok = $false; message = 'Unknown app.'; code = 400 } }
    $shown = Get-HGAppPublicName $app
    if (-not $app.available) { return @{ ok = $false; message = "$shown isn't installed on this PC." } }
    try { Start-HGTarget $app; @{ ok = $true; message = "Opening $shown..." } }
    catch { Write-HGLog "launch $id : $($_.Exception.Message)"; @{ ok = $false; message = "Couldn't open $shown." } }
}

function Invoke-HGWaitProc([string]$file, [string]$argsLine, [int]$ms) {
    # hard cap of 30 s per call so one stuck launcher cannot hold a request worker for long
    if ($ms -le 0 -or $ms -gt 30000) { $ms = 30000 }
    $p = Start-Process -FilePath $file -ArgumentList $argsLine -WindowStyle Hidden -PassThru
    try { if (-not $p.WaitForExit($ms)) { try { $p.Kill(); [void]$p.WaitForExit(2000) } catch { } } } finally { try { $p.Dispose() } catch { } }
}
# ollama.exe ps/stop with a timeout (a hung ollama.exe used to block the worker forever). Returns stdout lines.
function Invoke-HGOllamaCli([string]$argsLine, [int]$ms = 8000) {
    if (-not $State.Ollama) { return @() }
    $r = Invoke-HGCapture $State.Ollama $argsLine $ms
    if ($r.timedOut) { Write-HGLog "ollama $argsLine : timed out after $ms ms"; return @() }
    @("$($r.out)" -split "`r?`n" | Where-Object { $_.Trim() })
}

function Stop-HGAi {
    $before = Get-HGVramUsed
    $done = @()
    foreach ($n in 'Stop AI Studio (ComfyUI).cmd', 'Stop Voice Studio.cmd') {
        $f = Join-Path $State.Launchers $n
        if (Test-Path $f) { try { Invoke-HGWaitProc (Join-Path $env:WINDIR 'System32\cmd.exe') ('/c "' + $f + '"') 20000; $done += $n } catch { Write-HGLog "stop launcher $n : $($_.Exception.Message)" } }
    }
    $models = @()
    if ($State.Ollama -and (Get-Process ollama -ErrorAction SilentlyContinue)) {
        try {
            $ps = Invoke-HGOllamaCli 'ps'
            $models = @($ps | Select-Object -Skip 1 | Where-Object { $_.Trim() } | ForEach-Object { ($_ -split '\s+')[0] } | Where-Object { $_ -match '\A[A-Za-z0-9._:/-]+\z' })
            foreach ($m in $models) { try { [void](Invoke-HGOllamaCli ('stop "' + $m + '"')) } catch { } }
            Start-Sleep -Milliseconds 800
            $still = @(Invoke-HGOllamaCli 'ps' | Select-Object -Skip 1 | Where-Object { $_.Trim() })
            if ($models.Count -gt 0 -and $still.Count -gt 0) { Get-Process ollama -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue }
        } catch { Write-HGLog "ollama stop: $($_.Exception.Message)" }
    }
    Start-Sleep -Milliseconds 1500
    $State.Cache.Remove('gpu'); $State.Cache.Remove('svc')
    $after = Get-HGVramUsed
    $freed = 0; if ($before -ne $null -and $after -ne $null) { $freed = [Math]::Max(0, $before - $after) }
    @{ freed = $freed; models = $models }
}

function Get-HGVramUsed { $g = $null; $State.Cache.Remove('gpu'); $g = Get-HGGpu; if ($g) { $g.vramUsedMB } else { $null } }

function Invoke-HGAction([string]$id, $body = $null) {
    $win = $env:WINDIR
    switch ($id) {
        'game-mode' {
            if (Test-Path $State.GameModeVbs) {
                Start-Process -FilePath (Join-Path $win 'System32\wscript.exe') -ArgumentList ('"' + $State.GameModeVbs + '"')
                return @{ ok = $true; message = 'Opening Game Mode...' }
            }
            $r = Stop-HGAi
            $m = "Game mode on: AI apps stopped"
            if ($r.models.Count) { $m += " (unloaded $($r.models -join ', '))" }
            return @{ ok = $true; message = "$m. Freed about $($r.freed) MB of graphics memory - have fun!"; vramFreedMB = $r.freed }
        }
        'stop-ai' { $r = Stop-HGAi; return @{ ok = $true; message = "AI apps stopped. Freed about $($r.freed) MB of graphics memory."; vramFreedMB = $r.freed } }
        'game-mode-engage'   { return (Invoke-HGGameModeEngage) }
        'start-ai-chat'      { return (Invoke-HGStartAi 'ai-chat') }
        'start-ai-studio'    { return (Invoke-HGStartAi 'ai-studio') }
        'start-voice-studio' { return (Invoke-HGStartAi 'voice-studio') }
        'recenter-gift' {
            $f = $State.Recenter
            if (-not (Test-Path $f)) { return @{ ok = $false; message = 'Recenter tool not found.' } }
            Invoke-HGWaitProc (Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe') ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $f + '"') 30000
            return @{ ok = $true; message = "PC Manager icon re-centred on the desktop." }
        }
        'fit-wallpaper' {
            $f = $State.FitWallpaper
            if (-not (Test-Path -LiteralPath $f)) { return @{ ok = $false; message = 'The wallpaper tool is not installed yet.' } }
            Invoke-HGWaitProc (Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe') ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $f + '"') 60000
            $State.Cache.Remove('display')
            return @{ ok = $true; message = 'Wallpaper fitted to this screen.' }
        }
        'flush-dns' { & (Join-Path $win 'System32\ipconfig.exe') /flushdns | Out-Null; return @{ ok = $true; message = 'DNS cache cleared. Websites will look up fresh addresses.' } }
        'restart-explorer' {
            Get-Process explorer -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq (Get-Process -Id $PID).SessionId } | Stop-Process -Force
            Start-Sleep -Seconds 3
            if (-not (Get-Process explorer -ErrorAction SilentlyContinue)) { Start-Process (Join-Path $win 'explorer.exe') }
            return @{ ok = $true; message = 'Taskbar and desktop restarted.' }
        }
        'open-reliability' { Start-Process (Join-Path $win 'System32\perfmon.exe') -ArgumentList '/rel'; return @{ ok = $true; message = 'Opening Reliability Monitor...' } }
        'open-eventviewer' { Start-Process (Join-Path $win 'System32\eventvwr.msc'); return @{ ok = $true; message = 'Opening Event Viewer...' } }
        'open-devmgr'      { Start-Process (Join-Path $win 'System32\devmgmt.msc'); return @{ ok = $true; message = 'Opening Device Manager...' } }
        'open-storage'     { Start-Process 'ms-settings:storagesense'; return @{ ok = $true; message = 'Opening Storage settings...' } }
        'open-update'      { Start-Process 'ms-settings:windowsupdate'; return @{ ok = $true; message = 'Opening Windows Update...' } }
        'open-display'     { Start-Process 'ms-settings:display'; return @{ ok = $true; message = 'Opening Display settings...' } }
        'open-sound'       { Start-Process 'ms-settings:sound'; return @{ ok = $true; message = 'Opening Sound settings...' } }
        'open-background'  { Start-Process 'ms-settings:personalization-background'; return @{ ok = $true; message = 'Opening Background settings...' } }
        'open-diskcleanup' { Start-Process (Join-Path $win 'System32\cleanmgr.exe'); return @{ ok = $true; message = 'Opening Disk Cleanup...' } }
        'test-internet'    { return (Invoke-HGInternetTest) }
        'benchmark'        { return (Start-HGBenchmark) }
        'widget-on'        { return (Invoke-HGWidget 'on') }
        'widget-off'       { return (Invoke-HGWidget 'off') }
        'repair'           { return (Invoke-HGRepair) }
        'rename-app'       { return (Invoke-HGRenameApp $body) }
        'rename-shortcut'  { return (Invoke-HGRenameShortcut $body) }
        'set-icon'         { return (Invoke-HGSetIcon $body) }
        'fan-profile'      { return (Invoke-HGFanProfile $body) }
        'pair-phone'       { return (Invoke-HGPhoneScript 'Pair-Phone') }
        'forget-phones'    { return (Invoke-HGPhoneScript 'Forget-Phones') }
        default { return @{ ok = $false; message = 'Unknown action.'; code = 400 } }
    }
}

# ---------- health ----------
function New-HGCheck($id, $group, $name, $status, $value, $meaning, $fix = '', $fixAction = $null) {
    [ordered]@{ id = $id; group = $group; name = $name; status = $status; value = "$value"; meaning = $meaning; fix = $fix; fixAction = $fixAction }
}
function New-HGFix($type, $id) { [ordered]@{ type = $type; id = $id } }

function Get-HGEventSummary($filter) {
    try {
        $ev = @(Get-WinEvent -FilterHashtable $filter -MaxEvents 500 -ErrorAction SilentlyContinue)
        if ($ev.Count) { return @{ count = $ev.Count; latest = $ev[0].TimeCreated.ToString('yyyy-MM-dd HH:mm') } }
    } catch { }
    @{ count = 0; latest = $null }
}

function Get-HGHealth {
    $c = New-Object System.Collections.ArrayList
    $add = { param($x) [void]$c.Add($x) }

    # GPU
    $State.Cache.Remove('gpu')
    $g = Get-HGGpu
    if (-not $g) {
        & $add (New-HGCheck 'gpu-smi' 'gpu' 'Graphics card tool' 'fail' 'nvidia-smi not responding' 'The NVIDIA status tool did not answer, which usually means the graphics driver is missing or broken.' 'Open the NVIDIA app and reinstall the latest Game Ready driver.' (New-HGFix 'launch' 'nvidia-app'))
    } else {
        $st = 'ok'; $mn = 'Your graphics card is at a comfortable temperature.'
        if ($g.tempC -ge 84) { $st = 'fail'; $mn = 'Your graphics card is very hot. It will slow itself down to protect itself.' } elseif ($g.tempC -ge 78) { $st = 'warn'; $mn = 'Your graphics card is running warm. Fine in a heavy game, worrying at the desktop.' }
        & $add (New-HGCheck 'gpu-temp' 'gpu' 'Graphics card temperature' $st "$($g.tempC)$([char]0x00B0)C / $([math]::Round($g.tempC*9/5+32))$([char]0x00B0)F ($($g.utilPct)% busy)" $mn $(if ($st -ne 'ok') { 'Make sure the case fans are spinning and nothing blocks the vents. FanControl can raise fan speeds.' } else { '' }) $(if ($st -ne 'ok') { New-HGFix 'launch' 'fancontrol' } else { $null }))
        & $add (New-HGCheck 'gpu-driver' 'gpu' 'Graphics driver' 'ok' "$($g.name), driver $($g.driver)" 'The NVIDIA driver is installed and answering. Update it from the NVIDIA app every month or two for new games.' 'Check for driver updates in the NVIDIA app.' (New-HGFix 'launch' 'nvidia-app'))
        & $add (New-HGCheck 'gpu-vram' 'gpu' 'Graphics memory' 'info' "$($g.vramUsedMB) / $($g.vramTotalMB) MB used" 'How much of the graphics card''s own memory is in use. AI apps can hold a lot of it; Game Mode frees it.' '' $null)
    }

    # CPU
    $cl = Get-HGCpuLoad
    $st = if ($cl -ge 90) { 'warn' } else { 'ok' }
    & $add (New-HGCheck 'cpu-load' 'cpu' 'Processor load' $st "$cl%" $(if ($st -eq 'ok') { 'The processor has plenty of headroom.' } else { 'The processor is almost fully busy. Something heavy is running; check the top processes below.' }) $(if ($st -ne 'ok') { 'Open Task Manager and look at the CPU column.' } else { '' }) $(if ($st -ne 'ok') { New-HGFix 'launch' 'taskmgr' } else { $null }))
    $ct = Get-HGCpuTemp
    if ($ct -eq $null) { & $add (New-HGCheck 'cpu-temp' 'cpu' 'Processor temperature' 'info' 'not available' 'The sensor collector is not reporting the processor temperature right now. Gigabyte Control Center or HWMonitor can show it.' '' (New-HGFix 'launch' 'gigabyte')) }
    else { & $add (New-HGCheck 'cpu-temp' 'cpu' 'Processor temperature' $(if ($ct -ge 86) { 'fail' } elseif ($ct -ge 80) { 'warn' } else { 'ok' }) "$ct$([char]0x00B0)C / $([math]::Round($ct*9/5+32))$([char]0x00B0)F" $(if ($ct -ge 80) { 'The processor is running hot. Check that the cooler fans spin and the case has airflow.' } else { 'Processor temperature (from the sensor collector).' }) '' $(if ($ct -ge 80) { New-HGFix 'launch' 'fancontrol' } else { $null })) }

    # RAM
    $r = Get-HGRam; $pct = [Math]::Round(100 * $r.usedGB / $r.totalGB, 0)
    $st = if ($pct -ge 90) { 'fail' } elseif ($pct -ge 80) { 'warn' } else { 'ok' }
    & $add (New-HGCheck 'ram' 'memory' 'Memory (RAM) in use' $st "$($r.usedGB) / $($r.totalGB) GB ($pct%)" $(if ($st -eq 'ok') { 'Plenty of free memory for games.' } else { 'Memory is filling up, which can cause stutter. Close apps you are not using.' }) $(if ($st -ne 'ok') { 'Close unused apps or turn on Game Mode.' } else { '' }) $(if ($st -ne 'ok') { New-HGFix 'action' 'game-mode' } else { $null }))

    # Drives
    foreach ($d in (Get-HGDrives)) {
        $p = if ($d.totalGB) { 100 * $d.freeGB / $d.totalGB } else { 0 }
        $st = if ($p -lt 5) { 'fail' } elseif ($p -lt 15) { 'warn' } else { 'ok' }
        $nm = if ($d.letter -eq 'C') { 'Main drive (C:) free space' } else { 'Gaming drive ({{GAMES_DRIVE}}) free space' }
        & $add (New-HGCheck "disk-$($d.letter.ToLower())" 'storage' $nm $st ("{0} GB free of {1} GB ({2:N0}%)" -f $d.freeGB, $d.totalGB, $p) $(if ($st -eq 'ok') { 'Enough free space.' } elseif ($st -eq 'warn') { 'Getting full. Windows and games need room for updates.' } else { 'Almost full! Updates and game patches can fail.' }) $(if ($st -ne 'ok') { 'Use WizTree to see what is big, or open Storage settings to clean up.' } else { '' }) $(if ($st -ne 'ok') { New-HGFix 'action' 'open-storage' } else { $null }))
    }

    # AI services
    foreach ($s in @(@('ollama', 11434, 'AI Chat (Ollama)'), @('comfyui', 8188, 'AI Studio (ComfyUI)'), @('voice', 7861, 'Voice Studio'))) {
        $on = Test-HGPort $s[1] 300
        & $add (New-HGCheck "svc-$($s[0])" 'ai' $s[2] 'info' $(if ($on) { "running (port $($s[1]))" } else { 'not running' }) $(if ($on) { 'This AI app is running and using some memory. Stop it before gaming for the best performance.' } else { 'Not running, so it is not using any memory. Start it from the AI section when you want it.' }) '' $(if ($on) { New-HGFix 'action' 'stop-ai' } else { $null }))
    }

    # Internet: never tested automatically (the app makes no internet traffic on its own). Click-to-test action.
    $inet = $null; try { $nlm = [Activator]::CreateInstance([Type]::GetTypeFromCLSID([Guid]'DCB00C01-570F-4A9B-8D69-199FDBA5723B')); $inet = [bool]$nlm.IsConnectedToInternet } catch { }
    & $add (New-HGCheck 'internet' 'network' 'Internet connection' $(if ($inet -eq $false) { 'warn' } else { 'info' }) $(if ($inet -eq $true) { 'Windows says: connected (click to test)' } elseif ($inet -eq $false) { 'Windows says: no internet (click to test)' } else { 'click to test' }) 'PC Manager never goes online by itself. Click to test the connection once (it contacts 1.1.1.1 and looks up www.microsoft.com).' 'Click "Test my internet".' (New-HGFix 'action' 'test-internet'))
    # Pending reboot
    $rb = @()
    if (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired') { $rb += 'Windows Update' }
    if (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') { $rb += 'system components' }
    try { if ((Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction Stop).PendingFileRenameOperations) { $rb += 'file updates' } } catch { }
    & $add (New-HGCheck 'reboot' 'windows' 'Restart needed?' $(if ($rb.Count) { 'warn' } else { 'ok' }) $(if ($rb.Count) { 'yes (' + ($rb -join ', ') + ')' } else { 'no' }) $(if ($rb.Count) { 'Some updates are waiting for a restart to finish installing.' } else { 'No updates are waiting for a restart.' }) $(if ($rb.Count) { 'Restart the PC when you are done playing.' } else { '' }) $null)

    # Defender
    try {
        $mp = Get-MpComputerStatus -ErrorAction Stop
        $age = [int]$mp.AntivirusSignatureAge
        $st = if (-not $mp.RealTimeProtectionEnabled) { 'fail' } elseif ($age -gt 7) { 'warn' } else { 'ok' }
        & $add (New-HGCheck 'defender' 'security' 'Virus protection (Defender)' $st ("real-time {0}, definitions {1} day(s) old" -f $(if ($mp.RealTimeProtectionEnabled) { 'on' } else { 'OFF' }), $age) $(if ($st -eq 'ok') { 'Windows Security is on and up to date.' } elseif ($st -eq 'warn') { 'Virus definitions are out of date.' } else { 'Real-time virus protection is OFF.' }) $(if ($st -ne 'ok') { 'Open Windows Update / Windows Security and update.' } else { '' }) $(if ($st -ne 'ok') { New-HGFix 'action' 'open-update' } else { $null }))
    } catch { & $add (New-HGCheck 'defender' 'security' 'Virus protection (Defender)' 'info' 'could not read' 'Windows Security status was not readable (another antivirus such as Malwarebytes may be in charge).' '' $null) }

    # Uptime
    $up = (Get-Date) - (Get-HGBoot)
    & $add (New-HGCheck 'uptime' 'windows' 'Time since last restart' $(if ($up.TotalDays -gt 7) { 'warn' } else { 'ok' }) (Format-HGSpan $up) $(if ($up.TotalDays -gt 7) { 'The PC has not restarted in over a week. A restart clears out memory and finishes updates.' } else { 'Recently restarted. Good.' }) $(if ($up.TotalDays -gt 7) { 'Restart the PC (Start > Power > Restart).' } else { '' }) $null)

    # Event log (7 days)
    $since = (Get-Date).AddDays(-7)
    $kp = Get-HGEventSummary @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 41; StartTime = $since }
    & $add (New-HGCheck 'ev-kernelpower' 'stability' 'Unexpected shutdowns (7 days)' $(if ($kp.count -ge 2) { 'fail' } elseif ($kp.count) { 'warn' } else { 'ok' }) $(if ($kp.count) { "$($kp.count), latest $($kp.latest)" } else { 'none' }) 'Counts times the PC lost power or crashed without shutting down properly. One after a power cut is fine; repeats can mean a power supply or overheating problem.' $(if ($kp.count) { 'Look in Reliability Monitor around that time.' } else { '' }) $(if ($kp.count) { New-HGFix 'action' 'open-reliability' } else { $null }))
    $wh = Get-HGEventSummary @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; StartTime = $since }
    & $add (New-HGCheck 'ev-whea' 'stability' 'Hardware error reports (7 days)' $(if ($wh.count -ge 5) { 'fail' } elseif ($wh.count) { 'warn' } else { 'ok' }) $(if ($wh.count) { "$($wh.count), latest $($wh.latest)" } else { 'none' }) 'WHEA errors are the hardware itself (processor, memory, PCIe) reporting a problem. A few corrected ones are harmless; many can mean unstable memory (EXPO) settings.' $(if ($wh.count) { 'Send Hari the health report.' } else { '' }) $(if ($wh.count) { New-HGFix 'action' 'open-eventviewer' } else { $null }))
    $d1 = Get-HGEventSummary @{ LogName = 'System'; ProviderName = 'Display'; Id = 4101; StartTime = $since }
    $d2 = Get-HGEventSummary @{ LogName = 'System'; ProviderName = 'nvlddmkm'; StartTime = $since }
    $dc = $d1.count + $d2.count; $dl = @($d1.latest, $d2.latest | Where-Object { $_ } | Sort-Object -Descending)[0]
    & $add (New-HGCheck 'ev-display' 'stability' 'Graphics driver resets (7 days)' $(if ($dc -ge 3) { 'fail' } elseif ($dc) { 'warn' } else { 'ok' }) $(if ($dc) { "$dc, latest $dl" } else { 'none' }) 'Counts times the graphics driver stopped responding and recovered (screen goes black for a second). Repeats point to a driver or overclock problem.' $(if ($dc) { 'Update or clean-reinstall the driver from the NVIDIA app.' } else { '' }) $(if ($dc) { New-HGFix 'launch' 'nvidia-app' } else { $null }))
    $a0 = Get-HGEventSummary @{ LogName = 'Application'; ProviderName = 'Application Error'; Id = 1000; StartTime = $since }
    $a1 = Get-HGEventSummary @{ LogName = 'Application'; Id = 1001; StartTime = $since }
    & $add (New-HGCheck 'ev-appcrash' 'stability' 'App crashes (7 days)' $(if ($a0.count -ge 10) { 'warn' } else { 'info' }) $(if ($a0.count -or $a1.count) { $s = "$($a0.count) crashes"; if ($a0.latest) { $s += " (latest $($a0.latest))" }; $s += ", $($a1.count) error reports"; if ($a1.latest) { $s += " (latest $($a1.latest))" }; $s } else { 'none' }) 'Programs that closed unexpectedly. A few are normal; the same app crashing over and over is worth a reinstall.' $(if ($a0.count -ge 10) { 'Open Reliability Monitor to see which app.' } else { '' }) $(if ($a0.count -ge 10) { New-HGFix 'action' 'open-reliability' } else { $null }))

    # Top processes. Names are shown only for Windows parts and well-known apps, never for games: everything else is "Other apps".
    $gameRoots = @(); try { $gj = Read-HGJsonFile (Join-Path $State.AppDir 'games.json'); foreach ($g in @($(if ($gj -and $gj.games) { $gj.games } else { @() }))) { $ip = "$($g.installPath)"; if ($ip.Length -gt 3) { $gameRoots += $ip.TrimEnd('\') + '\' } } } catch { }
    $known = @{}; foreach ($k in @('idle', 'system', 'registry', 'memory compression', 'secure system', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'svchost', 'dwm', 'explorer', 'sihost', 'taskhostw', 'ctfmon', 'audiodg', 'runtimebroker', 'searchhost', 'searchindexer', 'startmenuexperiencehost', 'shellexperiencehost', 'textinputhost', 'widgets', 'msmpeng', 'mpdefendercoreservice', 'nissrv', 'securityhealthservice', 'spoolsv', 'wmiprvse', 'chrome', 'msedge', 'msedgewebview2', 'firefox', 'brave', 'opera', 'discord', 'spotify', 'code', 'windowsterminal', 'powershell', 'pwsh', 'onedrive', 'ms-teams', 'steam', 'steamwebhelper', 'epicgameslauncher', 'epicwebhelper', 'battle.net', 'agent', 'riotclientservices', 'riotclientux', 'eadesktop', 'eabackgroundservice', 'upc', 'ubisoftconnect', 'rockstarservice', 'socialclubhelper', 'nvcontainer', 'nvidia app', 'nvdisplay.container', 'fancontrol', 'lghub', 'lghub_agent', 'lghub_system_tray', 'obs64', 'ollama', 'python', 'node')) { $known[$k] = $true }
    $winDir = "$env:windir".TrimEnd('\') + '\'
    $plabel = { param($pr) $n = "$($pr.ProcessName)"; $p = $null; try { $p = $pr.Path } catch { }
        if ($p) { foreach ($r in $gameRoots) { if ($p.StartsWith($r, [StringComparison]::OrdinalIgnoreCase)) { return 'Other apps' } }; if ($p -match '\\(steamapps|Epic Games|Riot Games|Rockstar Games|XboxGames|EA Games|GOG Games)\\') { return 'Other apps' }; if ($p.StartsWith($winDir, [StringComparison]::OrdinalIgnoreCase)) { return $n } }
        if ($known.ContainsKey($n.ToLowerInvariant())) { return $n }; 'Other apps' }
    try {
        $cores = [Environment]::ProcessorCount
        $s1 = @{}; Get-Process | ForEach-Object { try { $s1[$_.Id] = $_.TotalProcessorTime.TotalMilliseconds } catch { } }
        $t0 = Get-Date; Start-Sleep -Milliseconds 1000
        $el = ((Get-Date) - $t0).TotalMilliseconds
        $topc = Get-Process | ForEach-Object { try { if ($s1.ContainsKey($_.Id)) { [pscustomobject]@{ N = (& $plabel $_); D = $_.TotalProcessorTime.TotalMilliseconds - $s1[$_.Id] } } } catch { } } |
            Where-Object { $_.N -ne 'Idle' } | Group-Object N | ForEach-Object { [pscustomobject]@{ N = $_.Name; P = 100 * ($_.Group | Measure-Object D -Sum).Sum / $el / $cores } } |
            Sort-Object P -Descending | Select-Object -First 5 | ForEach-Object { '{0} {1:N1}%' -f $_.N, $_.P }
        & $add (New-HGCheck 'top-cpu' 'processes' 'Busiest apps (processor)' 'info' ($topc -join ', ') 'The five programs using the most processor right now.' '' (New-HGFix 'launch' 'taskmgr'))
    } catch { }
    $topm = Get-Process | ForEach-Object { [pscustomobject]@{ N = (& $plabel $_); W = $_.WorkingSet64 } } | Group-Object N | ForEach-Object { [pscustomobject]@{ N = $_.Name; M = ($_.Group | Measure-Object W -Sum).Sum } } | Sort-Object M -Descending | Select-Object -First 5 | ForEach-Object { '{0} {1:N0} MB' -f $_.N, ($_.M / 1MB) }
    & $add (New-HGCheck 'top-ram' 'processes' 'Biggest apps (memory)' 'info' ($topm -join ', ') 'The five programs using the most memory right now (all their windows added together).' '' (New-HGFix 'launch' 'taskmgr'))

    # Startup apps
    try {
        $sc = @(Get-CimInstance Win32_StartupCommand -ErrorAction Stop).Count
        & $add (New-HGCheck 'startup' 'windows' 'Apps that start with Windows' $(if ($sc -gt 15) { 'warn' } else { 'ok' }) $sc $(if ($sc -gt 15) { 'Lots of apps start automatically, which slows down boot.' } else { 'A reasonable number of apps start with Windows.' }) 'Turn off ones you do not need: Task Manager > Startup apps.' (New-HGFix 'launch' 'taskmgr'))
    } catch { }

    # Secure Boot
    $sb = $null
    try { $sb = Confirm-SecureBootUEFI -ErrorAction Stop } catch { try { $sb = [bool](Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\SecureBoot\State' -ErrorAction Stop).UEFISecureBootEnabled } catch { $sb = $null } }
    if ($sb -eq $null) { & $add (New-HGCheck 'secureboot' 'security' 'Secure Boot' 'info' 'needs admin to check' 'Secure Boot stops malware loading before Windows. Checking it needs administrator rights, so it is skipped here.' '' $null) }
    else { & $add (New-HGCheck 'secureboot' 'security' 'Secure Boot' $(if ($sb) { 'ok' } else { 'warn' }) $(if ($sb) { 'on' } else { 'off' }) $(if ($sb) { 'Secure Boot is on. Some games'' anti-cheat requires it.' } else { 'Secure Boot is off. Some games with anti-cheat will refuse to run.' }) $(if (-not $sb) { 'Ask Hari to turn it on in the BIOS.' } else { '' }) $null) }

    # TPM
    try {
        $tpm = Get-CimInstance -Namespace 'root\cimv2\security\microsofttpm' -ClassName Win32_Tpm -ErrorAction Stop
        if ($tpm) { & $add (New-HGCheck 'tpm' 'security' 'TPM security chip' $(if ($tpm.IsEnabled_InitialValue) { 'ok' } else { 'warn' }) ("version {0}" -f ($tpm.SpecVersion -split ',')[0]) 'The TPM chip is required by Windows 11 and by some anti-cheat.' '' $null) }
        else { & $add (New-HGCheck 'tpm' 'security' 'TPM security chip' 'warn' 'not found' 'No TPM found. Windows 11 and some anti-cheat need it.' 'Ask Hari to enable fTPM in the BIOS.' $null) }
    } catch {
        $tv = $null; try { $o = & (Join-Path $env:WINDIR 'System32\tpmtool.exe') getdeviceinformation 2>$null; $tv = ($o | Where-Object { $_ -match 'TPM Version' }) -replace '.*:\s*', '' } catch { }
        & $add (New-HGCheck 'tpm' 'security' 'TPM security chip' 'info' $(if ($tv) { "present, version $tv" } else { 'needs admin to check' }) 'The TPM chip is required by Windows 11 and some anti-cheat. Full details need administrator rights, so this is informational only.' '' $null)
    }

    # Refresh rate
    # Generic: compare the current refresh rate with the best one this monitor offers (works for any monitor).
    $State.Cache.Remove('display'); $dp = Get-HGDisplay
    if ($dp) {
        $st = if ($dp.maxHz -and $dp.hz -lt $dp.maxHz) { 'warn' } else { 'ok' }
        $val = "$($dp.hz) Hz at $($dp.width)x$($dp.height)" + $(if ($dp.maxHz) { " (best available: $($dp.maxHz) Hz)" } else { '' })
        $mn = if ($st -eq 'warn') { "Your monitor can run at $($dp.maxHz) Hz but Windows is using $($dp.hz) Hz, so games and the mouse feel less smooth than they could." } else { 'Windows is using the fastest refresh rate this monitor offers at this resolution.' }
        $fx = if ($st -eq 'warn') { "Settings > Display > Advanced display > Choose a refresh rate > $($dp.maxHz) Hz." } else { '' }
        if ($dp.nativeWidth -and ($dp.width -ne $dp.nativeWidth -or $dp.height -ne $dp.nativeHeight)) {
            $mn += " The screen is also below its full resolution ($($dp.nativeWidth)x$($dp.nativeHeight))."
            if ($st -eq 'ok') { $st = 'info' }
        }
        & $add (New-HGCheck 'refresh' 'display' 'Monitor refresh rate' $st $val $mn $fx $(if ($st -ne 'ok') { New-HGFix 'action' 'open-display' } else { $null }))
    } else {
        & $add (New-HGCheck 'refresh' 'display' 'Monitor refresh rate' 'info' 'not available' 'Could not read the display mode.' '' (New-HGFix 'action' 'open-display'))
    }

    # Power plan
    try {
        $pc = (& (Join-Path $env:WINDIR 'System32\powercfg.exe') /getactivescheme) -join ' '
        $pn = if ($pc -match '\((.+)\)') { $Matches[1] } else { $pc }
        & $add (New-HGCheck 'powerplan' 'windows' 'Power plan' $(if ($pn -match 'saver') { 'warn' } else { 'ok' }) $pn $(if ($pn -match 'saver') { 'Power saver slows the PC down. Use Balanced or High performance.' } else { 'The power plan is fine for gaming.' }) '' $null)
    } catch { }

    [ordered]@{ generated = (Get-Date).ToString('s'); checks = @($c) }
}

function Test-HGNet {
    $c = New-Object System.Net.Sockets.TcpClient
    try { $iar = $c.BeginConnect('1.1.1.1', 443, $null, $null); ($iar.AsyncWaitHandle.WaitOne(3000) -and $c.Connected) } catch { $false } finally { $c.Close() }
}

# ---------- report ----------
function New-HGReport([switch]$NoOpen) {
    $h = Get-HGHealth
    $L = New-Object System.Collections.Generic.List[string]
    $L.Add("PC HEALTH REPORT - PC Manager"); $L.Add("Generated: $(Get-Date -Format 'yyyy-MM-dd HH:mm')   PC: $env:COMPUTERNAME"); $L.Add('')
    $L.Add('== SPECS ==')
    try {
        $os = Get-CimInstance Win32_OperatingSystem; $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
        $bb = Get-CimInstance Win32_BaseBoard; $bios = Get-CimInstance Win32_BIOS
        $L.Add("Windows: $($os.Caption) $($os.Version) (build $($os.BuildNumber))")
        $L.Add("CPU: $($cpu.Name.Trim()) ($($cpu.NumberOfCores) cores / $($cpu.NumberOfLogicalProcessors) threads)")
        $L.Add(("RAM: {0:N1} GB" -f ($os.TotalVisibleMemorySize / 1MB)))
        $g = Get-HGGpu; if ($g) { $L.Add("GPU: $($g.name), $($g.vramTotalMB) MB, driver $($g.driver)") }
        $L.Add("Motherboard: $($bb.Manufacturer) $($bb.Product)   BIOS: $($bios.SMBIOSBIOSVersion)")
        foreach ($d in (Get-HGDrives)) { $L.Add("Drive $($d.letter): '$($d.label)' $($d.freeGB) GB free of $($d.totalGB) GB") }
        Get-CimInstance Win32_DiskDrive | ForEach-Object { $L.Add("Disk: $($_.Model) ($([Math]::Round($_.Size / 1GB)) GB)") }
    } catch { $L.Add("(specs partly unavailable: $($_.Exception.Message))") }
    $L.Add(''); $L.Add('== HEALTH CHECKS ==')
    foreach ($k in $h.checks) { $L.Add(('[{0}] {1}: {2}' -f $k.status.ToUpper(), $k.name, $k.value)); if ($k.status -in 'warn', 'fail' -and $k.fix) { $L.Add("       fix: $($k.fix)") } }
    $L.Add(''); $L.Add('== LAST 20 CRITICAL/ERROR SYSTEM EVENTS ==')
    try {
        $ev = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Level = 1, 2 } -MaxEvents 20 -ErrorAction SilentlyContinue)
        foreach ($e in $ev) {
            $msg = ''; try { $msg = (($e.Message -split "`r?`n")[0]).Trim() } catch { }
            if ($msg.Length -gt 160) { $msg = $msg.Substring(0, 160) + '...' }
            $msg = $msg -replace [regex]::Escape($env:USERNAME), '<user>'
            $L.Add(('{0:yyyy-MM-dd HH:mm}  {1} #{2}  {3}' -f $e.TimeCreated, $e.ProviderName, $e.Id, $msg))
        }
        if (-not $ev.Count) { $L.Add('none') }
    } catch { $L.Add('(could not read)') }
    $path = Join-Path $State.Desktop ("PC-Health-Report-{0:yyyy-MM-dd_HHmm}.txt" -f (Get-Date))
    [IO.File]::WriteAllLines($path, $L, (New-Object Text.UTF8Encoding($false)))
    if (-not $NoOpen) { try { Start-Process (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('/select,"' + $path + '"') } catch { } }
    @{ ok = $true; path = $path }
}

# ---------- request handling ----------
function Read-HGBody($ctx) {
    if (-not $ctx.Request.HasEntityBody) { return $null }
    # 4 KB for every route, except the one that carries a screen picture (the token was already checked): about 6 MB of base64 = a 4 MB image
    # the Inbox upload route reads its own body: streamed to disk in pieces by inbox-server-snippet.ps1, never loaded here
    if ($ctx.Request.Url.AbsolutePath -ceq '/api/inbox/upload') { return $null }
    $max = 4096; if ($ctx.Request.Url.AbsolutePath -ceq '/api/vision/ask') { $max = 6000000 }
    if ($ctx.Request.ContentLength64 -gt $max) { throw 'body too large' }
    $sr = New-Object IO.StreamReader($ctx.Request.InputStream, [Text.Encoding]::UTF8)
    $buf = New-Object char[] ($max + 1); $n = 0
    while ($n -lt ($max + 1)) { $k = $sr.Read($buf, $n, ($max + 1) - $n); if ($k -le 0) { break }; $n += $k }
    $sr.Close()
    if ($n -gt $max) { throw 'body too large' }
    $t = New-Object string($buf, 0, $n)
    if (-not $t) { return $null }
    $t | ConvertFrom-Json
}

# static files: allow-list only. index.html is served above; the page is one self-contained file (images, fonts, scripts are inline)
# and its only fetches are /api/* and the voice service, so nothing else is served. Add exact relative paths here ONLY if the page starts to fetch them.
function Get-HGStaticAllow { @() }

function Get-HGId($body) {
    if ($body -and $body.id -is [string] -and $body.id -match '\A[a-z0-9-]{1,40}\z') { return $body.id }
    return $null
}

$HGMime = @{ '.html' = 'text/html; charset=utf-8'; '.htm' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'; '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json; charset=utf-8'; '.png' = 'image/png'; '.jpg' = 'image/jpeg'; '.jpeg' = 'image/jpeg'; '.gif' = 'image/gif'; '.svg' = 'image/svg+xml'; '.ico' = 'image/x-icon'; '.webp' = 'image/webp'; '.woff2' = 'font/woff2'; '.woff' = 'font/woff'; '.ttf' = 'font/ttf'; '.mp3' = 'audio/mpeg'; '.mp4' = 'video/mp4'; '.txt' = 'text/plain; charset=utf-8' }

function Invoke-HGRequest($ctx) {
    $req = $ctx.Request
    $authed = $false
    try {
        $path = $req.Url.AbsolutePath
        $method = $req.HttpMethod
        # Host check (DNS-rebinding guard)
        if ($req.Headers['Host'] -ne $State.HostHdr) { Send-HGJson $ctx @{ ok = $false; message = 'Forbidden' } 403; return }
        $origin = $req.Headers['Origin']; $ref = $req.Headers['Referer']; $sfs = $req.Headers['Sec-Fetch-Site']
        $originBad = ($origin -and $origin -ne $State.Origin) -or ($ref -and -not ($ref -eq $State.Origin -or $ref.StartsWith($State.Origin + '/'))) -or ($sfs -and $sfs -notin 'same-origin', 'none')

        if ($path.StartsWith('/api/')) {
            if ($originBad -or $req.Headers['X-HG-Token'] -ne $State.Token) { Send-HGJson $ctx @{ ok = $false; message = 'Forbidden' } 403; return }
            $authed = $true; $State.LastSeen = Get-Date
            $ep = $path.Substring(5)
            if ($method -eq 'GET') {
                # core routes first (hot path: status/ping are polled every few seconds); none of these names exist in the ext routes
                switch ($ep) {
                    'netlog' { Send-HGJson $ctx (Get-HGNetLog); return }
                    'apps'   { Update-HGApps; $gd = Get-HGLauncherDrives; Send-HGJson $ctx @($State.Apps | ForEach-Object { $o = [ordered]@{ id = $_.id; name = (Get-HGAppPublicName $_); group = $_.group; available = [bool]$_.available }; if ($_.group -eq 'games') { $o.installDrive = $(if ($_.Target -match '^([A-Za-z]):\\') { $Matches[1].ToUpper() + ':' } else { $null }); $o.gameDrives = @($gd[$_.id] | Where-Object { $_ }) }; $o }); return }
                    'status' { try { Send-HGJson $ctx (Get-HGStatus) } catch { Write-HGLog "status: $($_.Exception.Message)"; if (((Get-Date) - $State.Started).TotalSeconds -lt 30) { Send-HGJson $ctx @{ ok = $false; starting = $true; message = 'Starting up. Try again in a moment.' } 503 } else { Send-HGJson $ctx @{ ok = $false; message = 'Something went wrong. Details are in server.log.' } 500 } }; return }
                    'health' { Send-HGJson $ctx (Get-HGChildSWR 'health' 60 90000); return }
                    'ping'   { Send-HGJson $ctx @{ ok = $true }; return }
                    'actions' { Send-HGJson $ctx @(Get-HGActionList); return }
                    'sensors' { Send-HGJson $ctx (Get-HGSensors); return }
                }
                if (Invoke-HGExtRoute $ctx 'GET' $ep $null) { return }
            } elseif ($method -eq 'POST') {
                $body = $null
                try { $body = Read-HGBody $ctx } catch { Send-HGJson $ctx @{ ok = $false; message = 'Bad request' } 400; return }
                if ($ep -eq 'heartbeat') { Send-HGJson $ctx @{ ok = $true }; return }
                # Game Mode hold: no Ollama, voice or ComfyUI start (core, ext or module route) until Restore in Game Mode
                if (Test-HGAiStartBlocked $ep $body) { Write-HGLog "blocked by Game Mode hold: $ep"; Send-HGJson $ctx (Get-HGGameModeHoldReply); return }
                if (Invoke-HGExtRoute $ctx 'POST' $ep $body) { return }
                switch ($ep) {
                    'heartbeat' { Send-HGJson $ctx @{ ok = $true }; return }
                    'launch' { $id = Get-HGId $body; if (-not $id) { Send-HGJson $ctx @{ ok = $false; message = 'Bad id' } 400; return }; $r = Invoke-HGLaunch $id; $code = 200; if ($r.code) { $code = $r.code; $r.Remove('code') }; Send-HGJson $ctx $r $code; return }
                    'action' { $id = Get-HGId $body; if (-not $id) { Send-HGJson $ctx @{ ok = $false; message = 'Bad id' } 400; return }; $r = Invoke-HGAction $id $body; $code = 200; if ($r.code) { $code = $r.code; $r.Remove('code') }; Send-HGJson $ctx $r $code; return }
                    'report' { Send-HGJson $ctx (New-HGReportBundle); return }
                }
            }
            Send-HGJson $ctx @{ ok = $false; message = 'Not found' } 404; return
        }

        if ($method -ne 'GET' -and $method -ne 'HEAD') { Send-HGJson $ctx @{ ok = $false; message = 'Method not allowed' } 405; return }
        if ($originBad) { Send-HGJson $ctx @{ ok = $false; message = 'Forbidden' } 403; return }
        $rel = [Uri]::UnescapeDataString($path).TrimStart('/')
        if ($rel -eq '' -or $rel -eq 'index.html') {
            $authed = $true; $State.LastSeen = Get-Date
            # page bytes (token already replaced; the token is constant for this helper run) cached keyed on the file's mtime, with ETag + gzip
            $ip = Join-Path $State.Root 'index.html'
            $mt = ([IO.FileInfo]$ip).LastWriteTimeUtc.Ticks
            $ic = $State.Cache['indexpage']
            if (-not $ic -or $ic.Ticks -ne $mt) {
                $devHtml = [Net.WebUtility]::HtmlEncode($State.DevDir); $devUrl = [Net.WebUtility]::HtmlEncode('file:///' + $State.DevDir.Replace('\', '/').Replace(' ', '%20'))
                $html = [IO.File]::ReadAllText($ip, [Text.Encoding]::UTF8).Replace('__HG_TOKEN__', $State.Token).Replace('__HG_DEVURL__', $devUrl).Replace('__HG_DEVDIR__', $devHtml)
                $raw = [Text.Encoding]::UTF8.GetBytes($html)
                $ms = New-Object IO.MemoryStream; $gz = New-Object IO.Compression.GZipStream($ms, [IO.Compression.CompressionLevel]::Optimal, $true); $gz.Write($raw, 0, $raw.Length); $gz.Dispose()
                $sha = [Security.Cryptography.SHA256]::Create(); $et = '"' + ((($sha.ComputeHash($raw))[0..11] | ForEach-Object { $_.ToString('x2') }) -join '') + '"'
                $ic = @{ Ticks = $mt; Raw = $raw; Gz = $ms.ToArray(); ETag = $et }; $State.Cache['indexpage'] = $ic
            }
            $hdr = @{ 'ETag' = $ic.ETag; 'Cache-Control' = 'no-cache'; 'Vary' = 'Accept-Encoding' }
            if ("$($req.Headers['If-None-Match'])" -eq $ic.ETag) { Send-HGBytes $ctx 304 'text/html; charset=utf-8' ([byte[]]@()) $hdr; return }
            $aeh = "$($req.Headers['Accept-Encoding'])"; if ($aeh.Contains('gzip')) { $hdr['Content-Encoding'] = 'gzip'; Send-HGBytes $ctx 200 'text/html; charset=utf-8' $ic.Gz $hdr; return }
            Send-HGBytes $ctx 200 'text/html; charset=utf-8' $ic.Raw $hdr; return
        }
        # static files next to index.html: allow-list only (Get-HGStaticAllow), plus the traversal guard below as a second layer
        $isAsset = ($rel -cmatch '\Aassets/([A-Za-z0-9_-][A-Za-z0-9_.-]*/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(js|css|png|jpg|webp|svg)\z') -and -not $rel.Contains('..')
        if (-not $isAsset -and @(Get-HGStaticAllow) -notcontains $rel) { Send-HGJson $ctx @{ ok = $false; message = 'Not found' } 404; return }
        $rootFull = [IO.Path]::GetFullPath($State.Root).TrimEnd('\') + '\'
        $full = $null
        try { $full = [IO.Path]::GetFullPath((Join-Path $State.Root ($rel -replace '/', '\'))) } catch { }
        $ext = if ($full) { [IO.Path]::GetExtension($full).ToLower() } else { '' }
        if (-not $full -or -not $full.StartsWith($rootFull, [StringComparison]::OrdinalIgnoreCase) -or $full.StartsWith($rootFull + 'app\', [StringComparison]::OrdinalIgnoreCase) -or $rel -match '(^|/)\.' -or $rel -match '[:*?"<>|]' -or -not $HGMime.ContainsKey($ext) -or -not (Test-Path -LiteralPath $full -PathType Leaf)) {
            Send-HGJson $ctx @{ ok = $false; message = 'Not found' } 404; return
        }
        $sh = $null
        if ($isAsset) { $sh = @{ 'Cache-Control' = $(if ([IO.Path]::GetFileName($full) -match '[.-][0-9a-fA-F]{8,}\.[a-z]+\z') { 'public, max-age=31536000, immutable' } else { 'no-cache' }) } }
        Send-HGBytes $ctx 200 $HGMime[$ext] ([IO.File]::ReadAllBytes($full)) $sh
    } catch {
        Write-HGLog "request $($req.HttpMethod) $($req.Url.AbsolutePath): $($_.Exception.Message)"
        Send-HGJson $ctx @{ ok = $false; message = 'Something went wrong. Details are in server.log.' } 500
    } finally { if ($authed) { $State.LastSeen = Get-Date } }   # only real page/API use keeps the server alive
}
'@
$Lib += "`n" + [IO.File]::ReadAllText((Join-Path $AppDir 'server-ext.ps1'))
# optional add-on modules: appended only if they parse; their routes run after the token/origin checks (see Invoke-HGExtRoute)
foreach ($mn in 'server-routes-extra.ps1', 'energy-server-snippet.ps1', 'codestats-server-snippet.ps1', 'storage-server-snippet.ps1', 'netstats-server-snippet.ps1', 'alerts-server-snippet.ps1', 'askai-server-snippet.ps1', 'specs-server-snippet.ps1', 'voice-server-snippet.ps1', 'life-server-snippet.ps1', 'aichat-server-snippet.ps1', 'ready-server-snippet.ps1', 'brain-server-snippet.ps1', 'vision-server-snippet.ps1', 'inbox-server-snippet.ps1') {
    $mp = Join-Path $State.DevDir "Developer - Hari\Tools\gift-modules\$mn"
    if (-not (Test-Path -LiteralPath $mp)) { continue }
    try {
        $mt = [IO.File]::ReadAllText($mp); $pe = $null; $tk2 = $null
        [void][System.Management.Automation.Language.Parser]::ParseInput($mt, [ref]$tk2, [ref]$pe)
        if ($pe.Count) { Write-HGLog "module $mn skipped: does not parse ($($pe[0].Message))"; continue }
        [void][scriptblock]::Create($mt)
        $Lib += "`n# ---- module $mn`ntry {`n" + $mt + "`n} catch { Write-HGLog ('module $mn load error: ' + `$_.Exception.Message) }`n"
    } catch { Write-HGLog "module $mn skipped: $($_.Exception.Message)" }
}
. ([scriptblock]::Create($Lib))

# ---------------- app whitelist (fixed; resolved once at startup) ----------------
function Resolve-HGApps {
    $lnk = @{}
    $dirs = @($State.Desktop, (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'), (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'))
    foreach ($d in $dirs) {
        if (-not (Test-Path $d)) { continue }
        $items = if ($d -eq $State.Desktop) { Get-ChildItem $d -Filter *.lnk -ErrorAction SilentlyContinue } else { Get-ChildItem $d -Filter *.lnk -Recurse -ErrorAction SilentlyContinue }
        foreach ($f in $items) { $k = $f.BaseName.ToLower(); if (-not $lnk.ContainsKey($k)) { $lnk[$k] = $f.FullName } }
    }
    $pf = $env:ProgramFiles; $pf86 = ${env:ProgramFiles(x86)}; $la = $env:LOCALAPPDATA; $ad = $env:APPDATA; $win = $env:WINDIR
    $L = $State.Launchers; $P = $State.Profile
    $DD = 'G:'; try { $DD = Get-HGDataDrive } catch { }   # data drive letter ({{GAMES_DRIVE}} before the move, D: after)
    $defs = @(
        @('ai-chat', 'AI Chat (Ollama)', 'ai', @("file:$L\AI Chat (Ollama).cmd")),
        @('ai-studio', 'AI Studio (ComfyUI)', 'ai', @("file:$L\AI Studio (ComfyUI).vbs")),
        @('voice-studio', 'Voice Studio', 'ai', @("file:$L\Voice Studio.cmd")),
        @('stop-ai-studio', 'Stop AI Studio', 'ai', @("file:$L\Stop AI Studio (ComfyUI).cmd")),
        @('stop-voice-studio', 'Stop Voice Studio', 'ai', @("file:$L\Stop Voice Studio.cmd")),
        @('steam', 'Steam', 'games', @('lnk:Steam', "exe:$pf86\Steam\steam.exe")),
        @('epic', 'Epic Games', 'games', @('lnk:Epic Games Launcher', "exe:$pf\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe", "exe:$pf86\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe", "exe:$pf86\Epic Games\Launcher\Portal\Binaries\Win32\EpicGamesLauncher.exe")),
        @('battlenet', 'Battle.net', 'games', @('lnk:Battle.net', "exe:$pf86\Battle.net\Battle.net Launcher.exe")),
        @('riot', 'Riot Client', 'games', @('lnk:Riot Client', 'exe:C:\Riot Games\Riot Client\RiotClientServices.exe')),
        @('rockstar', 'Rockstar', 'games', @('lnk:Rockstar Games Launcher', "exe:$pf\Rockstar Games\Launcher\LauncherPatcher.exe")),
        @('ubisoft', 'Ubisoft Connect', 'games', @('lnk:Ubisoft Connect', "exe:$pf86\Ubisoft\Ubisoft Game Launcher\UbisoftConnect.exe")),
        @('ea', 'EA app', 'games', @('lnk:EA', 'lnk:EA app', "exe:$pf\Electronic Arts\EA Desktop\EA Desktop\EALauncher.exe", "exe:$pf\Electronic Arts\EA Desktop\EA Desktop\EADesktop.exe")),
        @('minecraft', 'Minecraft Launcher', 'games', @('lnk:Minecraft Launcher', "exe:$pf86\Minecraft Launcher\MinecraftLauncher.exe")),
        @('xbox', 'Xbox app', 'games', @('aumid:Microsoft.GamingApp_8wekyb3d8bbwe!Microsoft.Xbox.App')),
        @('discord', 'Discord', 'media', @('lnk:Discord', "exe:$la\Discord\Update.exe")),
        @('spotify', 'Spotify', 'media', @('lnk:Spotify', "exe:$ad\Spotify\Spotify.exe")),
        @('segra', 'Segra', 'media', @('lnk:Segra')),
        @('medal', 'Medal', 'media', @('lnk:Medal')),
        @('obs', 'OBS', 'media', @('lnk:OBS Studio', "exe:$pf\obs-studio\bin\64bit\obs64.exe")),
        @('nvidia-app', 'NVIDIA app', 'media', @('lnk:NVIDIA App', "exe:$pf\NVIDIA Corporation\NVIDIA app\CEF\NVIDIA app.exe")),
        @('game-mode-app', 'Game Mode', 'tools', @("vbs:$($State.GameModeVbs)")),
        @('fancontrol', 'FanControl', 'tools', @('lnk:FanControl')),
        @('vscode', 'VS Code', 'tools', @('lnk:Visual Studio Code', "exe:$pf\Microsoft VS Code\Code.exe", "exe:$la\Programs\Microsoft VS Code\Code.exe")),
        @('tor', 'Tor Browser', 'tools', @('lnk:Tor Browser')),
        @('signal', 'Signal', 'tools', @('lnk:Signal', "exe:$la\Programs\signal-desktop\Signal.exe")),
        @('obsidian', 'Obsidian', 'tools', @('lnk:Obsidian', "exe:$la\Programs\Obsidian\Obsidian.exe")),
        @('everything', 'Everything', 'tools', @('lnk:Everything', "exe:$pf\Everything\Everything.exe")),
        @('wiztree', 'WizTree', 'tools', @('lnk:WizTree', "exe:$pf\WizTree\WizTree64.exe")),
        @('taskmgr', 'Task Manager', 'tools', @("exe:$win\System32\Taskmgr.exe")),
        @('malwarebytes', 'Malwarebytes', 'tools', @('lnk:Malwarebytes', "exe:$pf\Malwarebytes\Anti-Malware\mbam.exe")),
        @('razer', 'Razer Synapse', 'tools', @('lnk:Razer Synapse', 'lnk:Razer Synapse 3', 'lnk:Razer Synapse 4', "exe:$pf\Razer\RazerAppEngine\RazerAppEngine.exe", "exe:$pf86\Razer\Synapse3\WPFUI\Framework\Razer Synapse 3 Host\Razer Synapse 3.exe")),
        @('gigabyte', 'Gigabyte Control Center', 'tools', @('lnk:GIGABYTE Control Center')),
        @('folder-developer', 'Developer', 'folders', @("dir:$P\Developer")),
        @('my-ai', '{{AI_NAME}} (second brain)', 'ai', @("file:$P\Developer\{{AI_NAME}}\00 Start Here.md")),
        @('my-ai-start', 'Start {{AI_NAME}}', 'ai', @("file:$L\Start AI.vbs")),
        @('folder-my-ai', '{{AI_NAME}} folder', 'folders', @("dir:$P\Developer\{{AI_NAME}}")),
        @('my-ai-vscode', 'Open {{AI_NAME}} in VS Code', 'ai', @("codedir:$P\Developer\{{AI_NAME}}")),
        @('folder-videos', "Videos ($DD)", 'folders', @("dir:$DD\Videos")),
        @('folder-g-videos', "Clips folder ($DD\Videos)", 'folders', @("dir:$DD\Videos")),
        @('folder-games', 'Games ({{FAST_DRIVE}})', 'folders', @('dir:{{FAST_DRIVE}}\Games')),
        @('folder-downloads', 'Downloads', 'folders', @("dir:$P\Downloads")),
        @('folder-wallpapers', 'Wallpapers', 'folders', @("dir:$P\Pictures\Wallpapers")),
        @('settings-display', 'Display', 'settings', @('uri:ms-settings:display')),
        @('settings-sound', 'Sound', 'settings', @('uri:ms-settings:sound')),
        @('settings-update', 'Windows Update', 'settings', @('uri:ms-settings:windowsupdate')),
        @('settings-storage', 'Storage', 'settings', @('uri:ms-settings:storagesense')),
        @('settings-background', 'Background', 'settings', @('uri:ms-settings:personalization-background')),
        @('settings-bluetooth', 'Bluetooth', 'settings', @('uri:ms-settings:bluetooth')),
        @('settings-gaming', 'Gaming', 'settings', @('uri:ms-settings:gaming-gamemode')),
        @('settings-network', 'Network (Private/Public)', 'settings', @('uri:ms-settings:network-status')),
        @('settings-hdr', 'HDR', 'settings', @('uri:ms-settings:display-hdr')),
        @('active-hours', 'Active hours', 'settings', @('uri:ms-settings:windowsupdate-options')),
        @('startup-apps', 'Startup apps', 'settings', @('uri:ms-settings:startupapps')),
        @('hdr-calibration', 'HDR Calibration (Store)', 'settings', @('uri:ms-windows-store://pdp/?productid=9N7F2SM5D1LR')),
        @('hwmonitor', 'HWMonitor', 'tools', @('lnk:HWMonitor')),
        @('cpuz', 'CPU-Z', 'tools', @('lnk:CPU-Z MSI', 'lnk:CPU-Z')),
        @('nvidia-control-panel', 'NVIDIA Control Panel', 'tools', @('aumid:NVIDIACorp.NVIDIAControlPanel_56jybvy8sckqj!NVIDIACorp.NVIDIAControlPanel', 'aumid*:NVIDIACorp.NVIDIAControlPanel_')),
        @('windows-security', 'Windows Security', 'tools', @('uri:windowsdefender:')),
        @('terminal', 'Terminal', 'tools', @("exe:$la\Microsoft\WindowsApps\wt.exe", 'aumid:Microsoft.WindowsTerminal_8wekyb3d8bbwe!App')),
        @('visual-studio', 'Visual Studio', 'tools', @('lnk:Visual Studio 2026', 'lnk:Visual Studio 2022', "glob:$pf\Microsoft Visual Studio\*\*\Common7\IDE\devenv.exe")),
        @('rstudio', 'RStudio', 'tools', @('lnk:RStudio')),
        @('wireshark', 'Wireshark', 'tools', @('lnk:Wireshark')),
        @('vlc', 'VLC', 'media', @('lnk:VLC media player', "exe:$pf\VideoLAN\VLC\vlc.exe")),
        @('qbittorrent', 'qBittorrent', 'tools', @('lnk:qBittorrent')),
        @('ghub', 'Logitech G HUB', 'tools', @('lnk:Logitech G HUB', 'lnk:LGHUB')),
        @('brave', 'Brave', 'tools', @('lnk:Brave')),
        @('folder-g-root', "Data drive ($DD)", 'folders', @("dir:$DD\")),
        @('folder-ai-outputs', 'AI outputs', 'folders', @("dir:$P\Developer\AI\ComfyUI\ComfyUI\output")),
        @('folder-ai-launchers', 'AI launchers', 'folders', @("dir:$L")),
        @('folder-changelog', 'Changelog', 'folders', @("dir:$P\Developer\Developer - Hari\Changelog")),
        @('folder-playground', 'Playground', 'folders', @("dir:$P\Developer\Playground")),
        @('mole-clean', 'Mole: Clean', 'tools', @('mole:clean')),
        @('mole-analyze', 'Mole: Analyze disk', 'tools', @('mole:analyze')),
        @('mole-uninstall', 'Mole: Uninstall apps', 'tools', @('mole:uninstall'))
    )
    $optional = 'xbox', 'razer', 'hwmonitor', 'cpuz', 'rstudio', 'wireshark', 'vlc', 'qbittorrent', 'ghub', 'brave', 'mole-clean', 'mole-analyze', 'mole-uninstall'
    $aumids = $null
    $out = @()
    foreach ($d in $defs) {
        $a = @{ id = $d[0]; name = $d[1]; group = $d[2]; available = $false; Target = $null; Kind = $null }
        foreach ($cand in $d[3]) {
            $kind, $val = $cand -split ':', 2
            switch ($kind) {
                'lnk'  { if ($lnk.ContainsKey($val.ToLower())) { $a.Target = $lnk[$val.ToLower()]; $a.Kind = 'lnk' } }
                'exe'  { if (Test-Path -LiteralPath $val -PathType Leaf) { $a.Target = $val; $a.Kind = 'exe' } }
                'vbs'  { if (Test-Path -LiteralPath $val -PathType Leaf) { $a.Target = $val; $a.Kind = 'vbs' } }
                'file' { if (Test-Path -LiteralPath $val -PathType Leaf) { $a.Target = $val; $a.Kind = $(switch ([IO.Path]::GetExtension($val).ToLower()) { '.vbs' { 'vbs' } '.cmd' { 'cmd' } default { 'exe' } }) } }
                'dir'  { if (Test-Path -LiteralPath $val -PathType Container) { $a.Target = $val; $a.Kind = 'dir' } }
                'uri'  { $a.Target = $val; $a.Kind = 'uri' }
                'mole' { if (Test-Path -LiteralPath (Join-Path $la 'Programs\mole-cli\mo.cmd') -PathType Leaf) { $a.Target = $val; $a.Kind = 'mole' } }   # Mole CLI, per-user install dir only (not PATH)
                'codedir' {   # a fixed folder opened in VS Code (Code.exe from its install folders only, never PATH)
                    $ce = @("$pf\Microsoft VS Code\Code.exe", "$la\Programs\Microsoft VS Code\Code.exe") | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
                    if ($ce -and (Test-Path -LiteralPath $val -PathType Container)) { $a.Target = $val; $a.Kind = 'codedir'; $a.Exe = $ce }
                }
                'glob' { $g = @(Resolve-Path -Path $val -ErrorAction SilentlyContinue | Sort-Object Path -Descending); if ($g.Count) { $a.Target = $g[0].Path; $a.Kind = 'exe' } }
                { $_ -in 'aumid', 'aumid*' } {
                    if ($aumids -eq $null) { try { $aumids = @(Get-StartApps | ForEach-Object AppID) } catch { $aumids = @() } }
                    $hit = if ($kind -eq 'aumid') { $aumids | Where-Object { $_ -eq $val } | Select-Object -First 1 } else { $aumids | Where-Object { $_.StartsWith($val) } | Select-Object -First 1 }
                    if ($hit) { $a.Target = $hit; $a.Kind = 'aumid' }
                }
            }
            if ($a.Target) { $a.available = $true; break }
        }
        if ($a.id -in $optional -and -not $a.available) { continue }   # "if present" apps are only listed when installed
        $out += $a
    }
    , $out
}

$State.Apps = @(); $State.AppsAt = $null   # resolved lazily on first /api/apps or /api/launch


# ---------------- listener + worker pool ----------------
# single-instance guard: taken at the very top of this script (see $mutex above)

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($Prefix)
try { $listener.Start() } catch { Write-HGLog "listener start failed: $($_.Exception.Message)"; exit 1 }
Write-HGLog "server started pid $PID on $Prefix (mode: $(if ($Helper) { 'helper' } else { 'window' }))"

$iss = [System.Management.Automation.Runspaces.InitialSessionState]::CreateDefault()
$iss.Variables.Add((New-Object System.Management.Automation.Runspaces.SessionStateVariableEntry('State', $State, '')))
$iss.Variables.Add((New-Object System.Management.Automation.Runspaces.SessionStateVariableEntry('HGMime', $HGMime, '')))
# module-level variables (e.g. clips module settings) must exist in every worker runspace too
foreach ($mv in @(Get-Variable -Scope Script | Where-Object { $_.Name -like 'HGClip*' })) { $iss.Variables.Add((New-Object System.Management.Automation.Runspaces.SessionStateVariableEntry($mv.Name, $mv.Value, ''))) }
foreach ($f in (Get-ChildItem function: | Where-Object { $_.Name -match '-HG' })) {
    $iss.Commands.Add((New-Object System.Management.Automation.Runspaces.SessionStateFunctionEntry($f.Name, $f.Definition)))
}
$pool = [runspacefactory]::CreateRunspacePool(1, 4, $iss, $Host)
$pool.ApartmentState = 'STA'
$pool.Open()

# Native helpers (display modes + offline QR encoder). Compiled after the desktop listener is up; requests queue meanwhile.
try {
    $cs = Join-Path $AppDir 'HGNative.cs'; $dll = Join-Path $AppDir 'HGNative.dll'
    if (-not (Test-Path -LiteralPath $dll) -or (Get-Item -LiteralPath $dll).LastWriteTimeUtc -lt (Get-Item -LiteralPath $cs).LastWriteTimeUtc) {
        $tmpDll = Join-Path $env:TEMP "HGNative-$PID.dll"
        Add-Type -Path $cs -ReferencedAssemblies System.Drawing -OutputAssembly $tmpDll -OutputType Library -ErrorAction Stop
        try { Copy-Item -LiteralPath $tmpDll -Destination $dll -Force } catch { }
        Add-Type -Path $tmpDll
    } else { Add-Type -Path $dll }
} catch { Write-HGLog "HGNative load: $($_.Exception.Message)" }

# First open (once, on {{OWNER_PLAIN}}'s first sign-in): only in helper mode, only if app\arm-first-open exists AND was created
# before this boot (so it never fires on the boot where Hari armed it), and only if settings.json lacks firstOpenDone.
$firstOpenAt = $null
try {
    $arm = Join-Path $AppDir 'arm-first-open'
    if ($Helper -and (Test-Path -LiteralPath $arm)) {
        $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
        $st0 = Get-HGSettings
        if (-not $st0.firstOpenDone -and (Get-Item -LiteralPath $arm).CreationTime -lt $boot) { $firstOpenAt = (Get-Date).AddSeconds(20); Write-HGLog 'first open armed: opening the window in 20 s' }
        elseif ($st0.firstOpenDone) { Remove-Item -LiteralPath $arm -Force -ErrorAction SilentlyContinue }
    }
} catch { Write-HGLog "first open: $($_.Exception.Message)" }
function Invoke-HGFirstOpen {
    try {
        $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        if ($edge) { Start-Process -FilePath $edge -ArgumentList '--app=http://127.0.0.1:48777/ --window-size=1500,950' } else { Start-Process 'http://127.0.0.1:48777/' }
        # own taskbar identity + icon for the app window (hidden helper, exits by itself)
        $aid = Join-Path $AppDir 'PCManager-AppId.ps1'
        if ($edge -and (Test-Path -LiteralPath $aid)) { try { Start-Process -FilePath (Get-HGPsExe) -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $aid + '" -Mode Window') -WindowStyle Hidden } catch { Write-HGLog "first open appid: $($_.Exception.Message)" } }
        $st = Get-HGSettings; $st['firstOpenDone'] = $true; Save-HGSettings $st
        Remove-Item -LiteralPath (Join-Path $AppDir 'arm-first-open') -Force -ErrorAction SilentlyContinue
        Write-HGLog 'first open done (window opened once; will not open by itself again)'
    } catch { Write-HGLog "first open failed: $($_.Exception.Message)" }
}

$jobs = New-Object System.Collections.ArrayList
$IdleSec = 90
$tLocal = $null; $needTrim = $true; $lastAct = Get-Date; $poolDirty = $false; $trimAt = [DateTime]::UtcNow; $poolAt = [DateTime]::UtcNow
$recover = 0
:outer while ($true) {
try {
    while ($true) {
        if (-not $listener.IsListening) { throw 'listener stopped' }
        if (-not $tLocal) { $tLocal = $listener.GetContextAsync() }
        $waitOn = @($tLocal)
        $idx = [System.Threading.Tasks.Task]::WaitAny([System.Threading.Tasks.Task[]]$waitOn, 1000)
        if ($idx -ge 0) {
            $done = $waitOn[$idx]; $tLocal = $null
            if ($done.Status -eq 'RanToCompletion') {
                $ps = [powershell]::Create(); $ps.RunspacePool = $pool
                [void]$ps.AddCommand('Invoke-HGRequest').AddArgument($done.Result)
                [void]$jobs.Add(@{ P = $ps; H = $ps.BeginInvoke() })
            }
        }
        if ($firstOpenAt -and (Get-Date) -ge $firstOpenAt) { $firstOpenAt = $null; Invoke-HGFirstOpen }
        foreach ($j in @($jobs)) { if ($j.H.IsCompleted) { try { [void]$j.P.EndInvoke($j.H) } catch { Write-HGLog "worker: $($_.Exception.Message)" }; $j.P.Dispose(); [void]$jobs.Remove($j) } }
        if ($idx -ge 0) { $needTrim = $true; $poolDirty = $true; $lastAct = Get-Date }
        if ($jobs.Count -eq 0) {
            $quiet = ((Get-Date) - $lastAct).TotalSeconds
            if ($poolDirty -and ($quiet -ge 120 -or ([DateTime]::UtcNow - $poolAt).TotalMinutes -ge 10)) { $poolAt = [DateTime]::UtcNow;
                try { $pool.Close(); $pool.Dispose() } catch { }
                $pool = [runspacefactory]::CreateRunspacePool(1, 4, $iss, $Host); $pool.ApartmentState = 'STA'; $pool.Open()
                $poolDirty = $false; $needTrim = $true
            }
            # while a window polls: trim every 5 min, not every minute (each trim re-faults the heap)
            if ($needTrim -and ($quiet -ge 8 -or ([DateTime]::UtcNow - $trimAt).TotalSeconds -ge 300)) { $needTrim = $false; $trimAt = [DateTime]::UtcNow; try { [GC]::Collect(); [GC]::WaitForPendingFinalizers(); [GC]::Collect(); [HGMem]::Trim() } catch { } }
        }
        # Idle exit only in window mode; the helper (logon task) keeps running.
        if (-not $Helper -and $jobs.Count -eq 0 -and ((Get-Date) - $State.LastSeen).TotalSeconds -gt $IdleSec) { Write-HGLog "idle ${IdleSec}s, exiting"; throw 'IDLE_EXIT' }
    }
} catch {
    if ("$_" -eq 'IDLE_EXIT') { break outer }
    Write-HGLog "main loop: $($_.Exception.Message) - recovering"
    $recover++; if ($recover -gt 50) { Write-HGLog 'too many listener failures, exiting (task restarts the helper)'; exit 3 }
    Start-Sleep -Seconds 2
    try { $listener.Close() } catch { }
    try { $listener = New-Object System.Net.HttpListener; $listener.Prefixes.Add($Prefix); $listener.Start(); $tLocal = $null; Write-HGLog 'listener re-created' } catch { Write-HGLog "listener re-create failed: $($_.Exception.Message)" }
    continue outer
}
}
try {
} finally {
    try { $listener.Stop(); $listener.Close() } catch { }
    try { $pool.Close() } catch { }
    try { $mutex.ReleaseMutex() } catch { }
}