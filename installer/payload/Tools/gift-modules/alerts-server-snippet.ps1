# PC Manager: heat alerts add-on for server.ps1 (user context, Windows PowerShell 5.1). No installs, no network.
#
#  What it does (only when server.ps1 runs in helper mode and lists this file among its add-on modules):
#   - every 10 s reads telemetry\live.json (written by the sensor collector) and app\settings.json
#   - REALLY hot (GPU >= alerts.heat.hotC, default 90 C / 194 F; processor >= alerts.heat.cpuHotC, default 88 C / 190 F,
#     because the processor throttles at 89 C and would never reach 90) for 20 s or more:
#       shows ONE quiet Windows toast, at most once per alerts.heat.cooldownMin (default 30) minutes;
#       while a fullscreen game (or any fullscreen app) is in the foreground and alerts.heat.quietInGames is on,
#       the toast is queued and shown after the game, worded "during your gaming session".
#   - "warm" (alerts.warm.gpuC 84 / alerts.warm.cpuC 86) never interrupts: the Home post-game card mentions it.
#   - every decision is logged to telemetry\heat-alerts.json (newest first, max 100).
#  Never names a game. Master switch: settings.json alerts.enabled AND ui["alerts.heat.enabled"].
#
#  Testing without any popup:  Invoke-HGHeatDryRun   (prints what it would show for a set of sample readings)
#  Route (behind the normal token check):  GET /api/heat-alerts  -> settings in effect, current reading, what it would do now, recent log.
#
#  The functions below have "-HG" in their names so server.ps1 copies them into its worker runspaces too.

$HGHeatCore = @'
function Get-HGHeatConfig {
    $c = [ordered]@{ enabled = $true; hotC = 90; cpuHotC = 88; warmGpuC = 84; warmCpuC = 86; cooldownMin = 30; quietInGames = $true; sustainSec = 20; master = $true }
    try {
        $p = Join-Path $State.AppDir 'settings.json'
        if (-not [IO.File]::Exists($p)) { return $c }
        $s = [IO.File]::ReadAllText($p) | ConvertFrom-Json
        if ($s.alerts -and $null -ne $s.alerts.enabled) { $c.master = [bool]$s.alerts.enabled }
        $ui = $s.ui
        if ($ui) {
            $map = @{ 'alerts.heat.enabled' = 'enabled'; 'alerts.heat.hotC' = 'hotC'; 'alerts.heat.cpuHotC' = 'cpuHotC'; 'alerts.warm.gpuC' = 'warmGpuC'; 'alerts.warm.cpuC' = 'warmCpuC'
                      'alerts.heat.cooldownMin' = 'cooldownMin'; 'alerts.heat.quietInGames' = 'quietInGames' }
            foreach ($k in $map.Keys) {
                foreach ($name in @($k, "ui.$k")) {
                    $pp = $ui.PSObject.Properties[$name]; if (-not $pp -or $null -eq $pp.Value) { continue }
                    $f = $map[$k]
                    if ($c[$f] -is [bool]) { $c[$f] = [bool]$pp.Value }
                    else { $d = 0.0; if ([double]::TryParse("$($pp.Value)", [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d)) { $c[$f] = $d } }
                }
            }
        }
    } catch { }
    # sane bounds: a typo in Settings must not turn this into a popup machine
    $c.hotC = [math]::Min(105, [math]::Max(70, [double]$c.hotC)); $c.cpuHotC = [math]::Min(95, [math]::Max(70, [double]$c.cpuHotC))
    $c.cooldownMin = [math]::Min(1440, [math]::Max(10, [double]$c.cooldownMin))
    $c
}

function Format-HGHeatTemp([double]$c) { $d = [char]0x00B0; '{0:N0} {2}C / {1:N0} {2}F' -f $c, ($c * 9 / 5 + 32), $d }

# Is something fullscreen in the foreground? (a game, a video, a presentation). Read-only Win32 calls.
function Test-HGHeatFullscreen {
    try {
        if (-not ('HGHeatFg' -as [type])) {
            Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class HGHeatFg {
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int s);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cb; public RECT mon, work; public uint flags; }
  public static bool Fullscreen() {
    int s; if (SHQueryUserNotificationState(out s) == 0 && (s == 2 || s == 3 || s == 4)) return true;  // busy fullscreen, D3D fullscreen, presentation
    IntPtr h = GetForegroundWindow(); if (h == IntPtr.Zero) return false;
    var sb = new StringBuilder(64); GetClassName(h, sb, 64); string c = sb.ToString();
    if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd") return false;
    RECT r; if (!GetWindowRect(h, out r)) return false;
    var mi = new MONITORINFO(); mi.cb = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return false;
    return r.L <= mi.mon.L && r.T <= mi.mon.T && r.R >= mi.mon.R && r.B >= mi.mon.B;
  }
}
"@ -ErrorAction Stop
        }
        return [HGHeatFg]::Fullscreen()
    } catch { return $false }
}

# Pure decision step. $st = state hashtable (hotSince, lastToast, queued); $r = @{ cpu; gpu; fullscreen }; returns a list of actions.
function Step-HGHeat($st, $r, $cfg, [DateTime]$now) {
    $out = New-Object System.Collections.ArrayList
    if (-not $cfg.master -or -not $cfg.enabled) { $st.hotSince = $null; $st.queued = $null; return , $out }
    $part = $null; $val = $null
    if ($null -ne $r.gpu -and $r.gpu -ge $cfg.hotC) { $part = 'graphics card'; $val = [double]$r.gpu }
    elseif ($null -ne $r.cpu -and $r.cpu -ge $cfg.cpuHotC) { $part = 'processor'; $val = [double]$r.cpu }
    if ($part) { if (-not $st.hotSince) { $st.hotSince = $now } } else { $st.hotSince = $null }
    $sustained = $part -and ($now - $st.hotSince).TotalSeconds -ge $cfg.sustainSec
    $cool = (-not $st.lastToast) -or ($now - $st.lastToast).TotalMinutes -ge $cfg.cooldownMin
    $quiet = $cfg.quietInGames -and $r.fullscreen
    if ($st.queued -and ($now - $st.queued.time).TotalHours -gt 3) { $st.queued = $null }   # stale: do not nag hours later
    if ($sustained) {
        if ($quiet) {
            if (-not $st.queued) { $st.queued = @{ part = $part; peak = $val; time = $now }; [void]$out.Add(@{ kind = 'queued'; part = $part; tempC = $val; message = "Queued until the fullscreen app closes: the $part is at $(Format-HGHeatTemp $val)." }) }
            elseif ($val -gt $st.queued.peak) { $st.queued.peak = $val; $st.queued.part = $part }
            return , $out
        }
        if ($cool) {
            $st.lastToast = $now; $st.queued = $null
            [void]$out.Add(@{ kind = 'toast'; part = $part; tempC = $val; title = 'Your PC is running really hot'
                message = "The $part is at $(Format-HGHeatTemp $val). Check that the fans are spinning and the vents are clear." })
        }
        return , $out
    }
    if ($st.queued -and -not $quiet -and $cool) {
        $q = $st.queued; $st.queued = $null; $st.lastToast = $now
        [void]$out.Add(@{ kind = 'toast'; part = $q.part; tempC = $q.peak; title = 'It got really hot during your gaming session'
            message = "The $($q.part) reached $(Format-HGHeatTemp $q.peak). Check that the fans are spinning and the vents are clear." })
    }
    , $out
}

# Toast from the user's session through Windows PowerShell 5.1's built-in WinRT API, in a hidden child process (no window).
# AppUserModelID: "PCManager.App" if Hari registered it (HKCU\Software\Classes\AppUserModelId\PCManager.App with DisplayName "PC Manager"),
# otherwise Windows PowerShell's own ID (the same one the sensor collector uses), with "PC Manager" as the attribution line.
function Show-HGHeatToast([string]$title, [string]$msg, [switch]$DryRun) {
    $aumid = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
    if (Test-Path -LiteralPath 'HKCU:\Software\Classes\AppUserModelId\PCManager.App') { $aumid = 'PCManager.App' }
    if ($DryRun) { return "[dry run] toast via $aumid : $title | $msg" }
    try {
        $e = { param($s) [Security.SecurityElement]::Escape($s) }
        $xml = "<toast><visual><binding template='ToastGeneric'><text>$(& $e $title)</text><text>$(& $e $msg)</text><text placement='attribution'>PC Manager</text></binding></visual><audio silent='true'/></toast>"
        $code = "`$ErrorActionPreference='Stop'`n[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > `$null`n" +
                "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > `$null`n" +
                "`$x = New-Object Windows.Data.Xml.Dom.XmlDocument; `$x.LoadXml('$($xml -replace "'", "''")')`n" +
                "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('$aumid').Show([Windows.UI.Notifications.ToastNotification]::new(`$x))"
        $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))
        $psi = New-Object Diagnostics.ProcessStartInfo ("$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"), "-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand $enc"
        $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
        $p = [Diagnostics.Process]::Start($psi); if (-not $p.WaitForExit(5000)) { try { $p.Kill() } catch { } }
        $ok = $p.ExitCode -eq 0; $p.Dispose(); return $ok
    } catch { return $false }
}

function Add-HGHeatLog($entry) {
    try {
        $p = Join-Path $State.Telemetry 'heat-alerts.json'
        $list = New-Object System.Collections.ArrayList; [void]$list.Add($entry)
        if ([IO.File]::Exists($p)) { try { foreach ($o in @([IO.File]::ReadAllText($p) | ConvertFrom-Json)) { if ($o -and $list.Count -lt 100) { [void]$list.Add($o) } } } catch { } }
        $tmp = "$p.tmp"; [IO.File]::WriteAllText($tmp, (ConvertTo-Json -InputObject @($list) -Depth 4), (New-Object Text.UTF8Encoding $false))
        Move-Item -LiteralPath $tmp -Destination $p -Force
    } catch { }
}

function Read-HGHeatReading {
    $r = @{ cpu = $null; gpu = $null; fullscreen = $false; fresh = $false }
    try {
        $p = Join-Path $State.Telemetry 'live.json'; $fi = New-Object IO.FileInfo $p
        if ($fi.Exists -and ([DateTime]::UtcNow - $fi.LastWriteTimeUtc).TotalSeconds -le 15) {
            $j = [IO.File]::ReadAllText($p) | ConvertFrom-Json
            if ($j.cpu -and $null -ne $j.cpu.packageTemp -and $j.cpu.packageTemp -gt 0 -and $j.cpu.packageTemp -lt 130) { $r.cpu = [double]$j.cpu.packageTemp }
            if ($j.gpu -and $null -ne $j.gpu.temp -and $j.gpu.temp -gt 0 -and $j.gpu.temp -lt 130) { $r.gpu = [double]$j.gpu.temp }
            $r.fresh = $true
        }
    } catch { }
    $r.fullscreen = Test-HGHeatFullscreen
    $r
}

# Prints what the logic WOULD do for a scripted series of readings. Never shows anything.
function Invoke-HGHeatDryRun {
    $cfg = Get-HGHeatConfig; $cfg.master = $true; $cfg.enabled = $true
    $st = @{ hotSince = $null; lastToast = $null; queued = $null }
    $t0 = Get-Date '2026-11-30T20:00:00'
    $script = @(
        @(0, 70, 60, $false, 'normal desktop'), @(10, 92, 70, $false, 'GPU spikes to 92'), @(20, 92, 70, $false, 'still 92 (10 s)'), @(30, 93, 70, $false, 'still hot (20 s): toast now'),
        @(40, 94, 70, $false, 'still hot, but inside the cooldown'), @(600, 85, 70, $true, 'warm in a fullscreen game: nothing'),
        @(2400, 91, 70, $true, 'hot in a fullscreen game (40 min later)'), @(2410, 91, 70, $true, 'hot in game'), @(2420, 95, 70, $true, 'sustained hot in game: queue'),
        @(2430, 96, 70, $true, 'hotter in game: queue keeps the peak'), @(3000, 70, 60, $false, 'game closed: show the queued toast'),
        @(3010, 60, 88, $false, 'processor 88 starts'), @(3030, 60, 89, $false, 'processor 89 for 20 s, but cooldown'))
    $lines = foreach ($s in $script) {
        $r = @{ gpu = $s[1]; cpu = $s[2]; fullscreen = $s[3] }
        $acts = Step-HGHeat $st $r $cfg $t0.AddSeconds($s[0])
        $what = if ($acts.Count) { ($acts | ForEach-Object { if ($_.kind -eq 'toast') { Show-HGHeatToast $_.title $_.message -DryRun } else { "[dry run] $($_.kind): $($_.message)" } }) -join ' ; ' } else { 'nothing' }
        '{0,5}s  GPU {1,3}  CPU {2,3}  fullscreen={3,-5}  {4,-45} -> {5}' -f $s[0], $s[1], $s[2], $s[3], $s[4], $what
    }
    $lines
}

function Get-HGHeatStatus {
    $cfg = Get-HGHeatConfig; $r = Read-HGHeatReading
    $probe = @{ hotSince = (Get-Date).AddMinutes(-5); lastToast = $null; queued = $null }
    $would = Step-HGHeat $probe $r $cfg (Get-Date)
    $log = @(); try { $p = Join-Path $State.Telemetry 'heat-alerts.json'; if ([IO.File]::Exists($p)) { $log = @([IO.File]::ReadAllText($p) | ConvertFrom-Json | Select-Object -First 20) } } catch { }
    [ordered]@{ ok = $true; running = [bool]$State.HeatMonitor; config = $cfg; reading = $r
        wouldNow = $(if ($would -and $would.Count) { $would[0].kind + ': ' + $would[0].message } else { 'nothing (not really hot right now)' }); recent = $log }
}

function Invoke-HGExtraRouteHeatAlerts($ctx, $method, $ep, $body) {
    if ($method -eq 'GET' -and $ep -eq 'heat-alerts') { Send-HGJson $ctx (Get-HGHeatStatus); return $true }
    $false
}
'@
. ([scriptblock]::Create($HGHeatCore))

# Background monitor: own runspace, one copy per user session (named mutex), helper mode only.
if ((Get-Variable -Name Helper -ValueOnly -ErrorAction SilentlyContinue) -and -not $State.HeatMonitor) {
    try {
        $hgRs = [runspacefactory]::CreateRunspace(); $hgRs.ApartmentState = 'STA'; $hgRs.Open()
        $hgRs.SessionStateProxy.SetVariable('State', $State)
        $hgPs = [powershell]::Create(); $hgPs.Runspace = $hgRs
        [void]$hgPs.AddScript($HGHeatCore + @'

$mx = New-Object Threading.Mutex($false, 'Local\PCManager-HeatAlerts')
if (-not $mx.WaitOne(0)) { return }
$st = @{ hotSince = $null; lastToast = $null; queued = $null }
while ($true) {
    try {
        $cfg = Get-HGHeatConfig
        if ($cfg.master -and $cfg.enabled) {
            $r = Read-HGHeatReading
            if ($r.fresh) {
                foreach ($a in (Step-HGHeat $st $r $cfg (Get-Date))) {
                    $shown = $null
                    if ($a.kind -eq 'toast') { $shown = Show-HGHeatToast $a.title $a.message }
                    Add-HGHeatLog ([ordered]@{ time = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz'); kind = $a.kind; part = $a.part; tempC = $a.tempC; title = $a.title; message = $a.message; shown = $shown })
                    try { Write-HGLog "heat alert: $($a.kind) $($a.part) $($a.tempC) shown=$shown" } catch { }
                }
            }
        } else { $st.hotSince = $null; $st.queued = $null }
    } catch { }
    Start-Sleep -Seconds 10
}
'@)
        $State.HeatMonitor = @{ PS = $hgPs; Handle = $hgPs.BeginInvoke() }
        Write-HGLog 'heat alerts monitor started'
    } catch { Write-HGLog "heat alerts monitor: $($_.Exception.Message)" }
}
