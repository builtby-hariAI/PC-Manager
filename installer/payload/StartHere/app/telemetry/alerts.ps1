# PC Manager - settings + alerts (dot-sourced by collector.ps1; shares its script scope)
#  settings.json  : { "historyDays": 90, "alerts": { "enabled": true } }   re-read every 60 s
#  alerts.json    : newest-first list of alerts (max 200); the app can show them
#  Windows toasts : shown through Windows PowerShell 5.1's built-in WinRT toast API (no installs),
#                   started only when an alert fires; rate-limited to one per issue per hour.

$SettingsPath = Join-Path $Root 'settings.json'
$AlertsPath   = Join-Path $Root 'alerts.json'
$AlertRepeatMin = 60
$AlertHotSec    = 30
$ToastAppId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'

$script:Settings = @{ historyDays = 90; alerts = @{ enabled = $true } }
$script:SettingsStamp = $null
function Load-Settings {
    try {
        if (-not [IO.File]::Exists($SettingsPath)) {
            Write-Atomic $SettingsPath ((@{ historyDays = 90; alerts = @{ enabled = $true } }) | ConvertTo-Json -Depth 4)
        }
        $stamp = [IO.File]::GetLastWriteTimeUtc($SettingsPath)
        if ($stamp -eq $script:SettingsStamp) { return }
        $s = Read-JsonFile $SettingsPath
        if (-not $s) { return }
        $hd = 90
        if ($null -ne $s['historyDays']) { $hd = [int]$s['historyDays'] }
        if ($hd -lt 0) { $hd = 90 }
        if ($hd -gt 0 -and $hd -lt 30) { $hd = 30 }       # raw rows are always kept at least 30 days
        $en = $true
        if ($s['alerts'] -and $null -ne $s['alerts']['enabled']) { $en = [bool]$s['alerts']['enabled'] }
        $changed = $script:SettingsStamp -and ($hd -ne [int]$script:Settings.historyDays)
        $script:Settings = @{ historyDays = $hd; alerts = @{ enabled = $en } }
        $script:SettingsStamp = $stamp
        Write-Log 'INFO' "settings loaded: historyDays=$hd alerts.enabled=$en"
        if ($changed) { $script:MaintSoon = $true }
    } catch { Write-Log 'WARN' "settings read failed: $($_.Exception.Message)" }
}

function Esc-Xml([string]$s) { [Security.SecurityElement]::Escape($s) }

function Show-Toast([string]$title, [string]$msg) {
    try {
        $ps = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
        $xml = "<toast><visual><binding template='ToastGeneric'><text>$(Esc-Xml $title)</text><text>$(Esc-Xml $msg)</text><text placement='attribution'>PC Manager</text></binding></visual></toast>"
        $code = @"
`$ErrorActionPreference='Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > `$null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > `$null
`$x = New-Object Windows.Data.Xml.Dom.XmlDocument
`$x.LoadXml('$($xml -replace "'", "''")')
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('$ToastAppId').Show([Windows.UI.Notifications.ToastNotification]::new(`$x))
"@
        $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))
        $psi = [Diagnostics.ProcessStartInfo]::new($ps, "-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand $enc")
        $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.RedirectStandardError = $true
        $p = [Diagnostics.Process]::Start($psi)
        $err = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit(3000)) { try { $p.Kill() } catch { } }; $err = if ($err.IsCompleted) { $err.Result } else { 'timeout' }
        $ok = ($p.ExitCode -eq 0 -and -not $err.Trim())
        $p.Dispose()
        if (-not $ok) { Write-Log 'WARN' "toast failed: $($err.Trim())" }
        return $ok
    } catch { Write-Log 'WARN' "toast failed: $($_.Exception.Message)"; return $false }
}

$script:AlertLast = @{}
function Raise-Alert([string]$key, [string]$severity, [string]$title, [string]$msg, [switch]$Force) {
    if (-not $Force -and -not $script:Settings.alerts.enabled) { return }
    $now = [DateTime]::Now
    if (-not $Force -and $script:AlertLast.ContainsKey($key) -and ($now - $script:AlertLast[$key]).TotalMinutes -lt $AlertRepeatMin) { return }
    $script:AlertLast[$key] = $now
    $shown = Show-Toast $title $msg
    $a = [ordered]@{ id = $now.ToString('yyyyMMddHHmmss') + '-' + $key; time = $now.ToString('yyyy-MM-ddTHH:mm:sszzz'); key = $key
                     severity = $severity; title = $title; message = $msg; toastShown = $shown }
    try {
        $list = [Collections.Generic.List[object]]::new(); $list.Add($a)
        $old = Read-JsonFile $AlertsPath
        if ($old) { foreach ($o in @($old)) { if ($list.Count -lt 200) { $list.Add($o) } } }
        Write-Atomic $AlertsPath (ConvertTo-Json -InputObject @($list) -Depth 4)
    } catch { }
    Write-Log 'WARN' "ALERT [$key] $title - $msg (toast=$shown)"
}

# --- per-tick checks (cheap: just numbers already read)
$script:HotSince = @{}
$script:FanSeenSpinning = @{}
function Check-Alerts($cpu, $gpu, $mb, $drives) {
    $now = [DateTime]::Now
    # 1) sustained heat (>= 30 s). typical CPU Tjmax is about 89 to 100 C: warn 80, critical 86. GPU core: warn 78, critical 84
    #    (GPU hotspot, when a card exposes it: critical above 100 C)
    $checks = @(
        @('cpu-crit', $cpu.packageTemp, 86, 'CPU', 'critical'), @('cpu-warn', $cpu.packageTemp, 80, 'CPU', 'warning'),
        @('gpu-crit', $gpu.temp, 84, 'GPU', 'critical'),        @('gpu-warn', $gpu.temp, 78, 'GPU', 'warning'),
        @('gpu-hotspot', $gpu.hotspot, 100, 'GPU hotspot', 'critical'))
    foreach ($c in $checks) {
        $k = $c[0]; $v = $c[1]
        if ($null -ne $v -and $v -gt $c[2]) {
            if (-not $script:HotSince[$k]) { $script:HotSince[$k] = $now }
            if (($now - $script:HotSince[$k]).TotalSeconds -ge $AlertHotSec) {
                $crit = $c[4] -eq 'critical'
                if (-not $crit -and $script:HotSince[$k -replace 'warn', 'crit']) { continue }   # critical already covers it
                Raise-Alert $k $c[4] ("{0} is {1}" -f $c[3], $(if ($crit) { 'overheating' } else { 'running hot' })) ("{0} has been above {1} °C / {2} °F for 30 s (now {3} °C / {4} °F). Check fans and airflow." -f $c[3], $c[2], [math]::Round($c[2] * 9 / 5 + 32), $v, [math]::Round($v * 9 / 5 + 32))
            }
        } else { $script:HotSince.Remove($k) }
    }
    # 2) drive under 10 % free
    foreach ($d in $drives) {
        if ($null -ne $d.totalGB -and $d.totalGB -gt 0 -and $null -ne $d.freeGB) {
            $pct = 100 * $d.freeGB / $d.totalGB
            if ($pct -lt 10) {
                $lt = ($d.letters -join ' ')
                Raise-Alert "drive-full-$lt" 'warning' "Drive $lt is almost full" ("Only {0:N0} GB free ({1:N0} %). Free some space." -f $d.freeGB, $pct)
            }
        }
    }
    # 3) fan at 0 RPM while hot (only headers that have been seen spinning; GPU zero-RPM mode is normal when cool)
    foreach ($f in $mb.fans) {
        if ($null -eq $f.rpm) { continue }
        if ($f.rpm -gt 200) { $script:FanSeenSpinning[$f.name] = $true; continue }
        if ($f.rpm -eq 0 -and $script:FanSeenSpinning[$f.name] -and $null -ne $cpu.packageTemp -and $cpu.packageTemp -ge 80) {
            Raise-Alert "fan-stopped-$($f.name)" 'critical' "$($f.name) stopped" ("{0} reads 0 RPM while the CPU is {1} °C / {2} °F. Check the fan and FanControl." -f $f.name, $cpu.packageTemp, [math]::Round($cpu.packageTemp * 9 / 5 + 32))
        }
    }
    if ($null -ne $gpu.fanRpm -and $gpu.fanRpm -eq 0 -and $null -ne $gpu.temp -and $gpu.temp -ge 80) {
        Raise-Alert 'fan-stopped-gpu' 'critical' 'GPU fan stopped' ("GPU fans read 0 RPM while the GPU is {0} °C / {1} °F." -f $gpu.temp, [math]::Round($gpu.temp * 9 / 5 + 32))
    }
}
