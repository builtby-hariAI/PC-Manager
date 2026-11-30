# PC Manager - Network & activity add-on (GET /api/netstats, cached 60 s).
# Loaded by server-ext.ps1 as an optional module. LOCAL ONLY: reads adapter info, netsh wlan output,
# telemetry files, and pings the default gateway only when it is a private/LAN address. No internet hosts.

$script:HGNetInv = [Globalization.CultureInfo]::InvariantCulture
$script:HGNetDayCache = @{}   # finished-day CSV results, keyed by path|length|lastwrite

function Test-HGNetPrivateIp([string]$ip) {
    $a = $null
    if (-not [Net.IPAddress]::TryParse($ip, [ref]$a)) { return $false }
    if ($a.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork) { return $a.IsIPv6LinkLocal }
    $b = $a.GetAddressBytes()
    ($b[0] -eq 10) -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31) -or ($b[0] -eq 192 -and $b[1] -eq 168) -or ($b[0] -eq 169 -and $b[1] -eq 254)
}

function Get-HGNetWlan {
    $r = [ordered]@{ ssid = $null; signalPct = $null; band = $null; radio = $null; channel = $null; rxMbps = $null; txMbps = $null }
    try {
        $psi = New-Object Diagnostics.ProcessStartInfo
        $psi.FileName = Join-Path $env:WINDIR 'System32\netsh.exe'
        $psi.Arguments = 'wlan show interfaces'
        $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.CreateNoWindow = $true
        $p = [Diagnostics.Process]::Start($psi)
        $task = $p.StandardOutput.ReadToEndAsync()
        if (-not $p.WaitForExit(3000)) { try { $p.Kill() } catch { }; return $r }
        $txt = $task.Result
        foreach ($ln in ($txt -split "`r?`n")) {
            if ($ln -notmatch '^\s*([^:]+?)\s*:\s*(.*)$') { continue }
            $k = $Matches[1].Trim(); $v = $Matches[2].Trim()
            switch -Regex ($k) {
                '^SSID$'          { $r.ssid = $v }
                '^Signal$'        { if ($v -match '(\d+)') { $r.signalPct = [int]$Matches[1] } }
                '^Band$'          { $r.band = $v }
                '^Radio type$'    { $r.radio = $v }
                '^Channel$'       { if ($v -match '(\d+)') { $r.channel = [int]$Matches[1] } }
                '^Receive rate'   { $d = 0.0; if ([double]::TryParse($v, [Globalization.NumberStyles]::Float, $script:HGNetInv, [ref]$d)) { $r.rxMbps = $d } }
                '^Transmit rate'  { $d = 0.0; if ([double]::TryParse($v, [Globalization.NumberStyles]::Float, $script:HGNetInv, [ref]$d)) { $r.txMbps = $d } }
            }
        }
    } catch { }
    $r
}

# Adapter detection via the NetTCPIP/NetAdapter CIM cmdlets; these sometimes fail or come back empty inside a worker
# runspace (CIM session hiccup), so it is retried once and then falls back to the .NET NetworkInterface API.
function Get-HGNetAdapterCim($c) {
    $routes = @(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction Stop | Sort-Object { [int64]$_.RouteMetric + [int64]$_.InterfaceMetric })
    $phys = @(Get-NetAdapter -Physical -ErrorAction Stop | Where-Object Status -eq 'Up')
    $pick = $null; $gw = $null
    foreach ($rt in $routes) { $m = $phys | Where-Object ifIndex -eq $rt.ifIndex | Select-Object -First 1; if ($m) { $pick = $m; $gw = $rt.NextHop; break } }
    if (-not $pick -and $phys.Count) { $pick = $phys[0] }
    if (-not $pick) { return $false }
    $isWifi = ("$($pick.PhysicalMediaType)" -match '802\.11') -or ("$($pick.NdisPhysicalMedium)" -eq '9') -or ($pick.Name -match 'Wi-?Fi|WLAN|Wireless')
    $c.adapter = $pick.Name; $c.description = $pick.InterfaceDescription; $c.mac = $pick.MacAddress
    $c.type = if ($isWifi) { 'Wi-Fi' } else { 'Ethernet' }
    $c.linkSpeedBps = [int64]$pick.ReceiveLinkSpeed; $c.linkSpeed = "$($pick.LinkSpeed)"
    $ip = Get-NetIPAddress -InterfaceIndex $pick.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1
    if ($ip) { $c.localIp = $ip.IPAddress; $c.prefix = [int]$ip.PrefixLength }
    if ($gw -and $gw -ne '0.0.0.0') { $c.gateway = $gw }
    $true
}
function Get-HGNetAdapterDotNet($c) {
    $NI = [Net.NetworkInformation.NetworkInterface]
    $best = $null; $bestGw = $null
    foreach ($n in $NI::GetAllNetworkInterfaces()) {
        if ($n.OperationalStatus -ne 'Up' -or $n.NetworkInterfaceType -in 'Loopback', 'Tunnel') { continue }
        if ($n.Description -match 'Hyper-V|Virtual|VPN|TAP-|WireGuard|Npcap|Loopback|Bluetooth') { continue }
        $props = $n.GetIPProperties()
        $gw = @($props.GatewayAddresses | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' -and "$($_.Address)" -ne '0.0.0.0' } | Select-Object -First 1)
        if (-not $best -or (-not $bestGw -and $gw.Count)) { $best = $n; $bestGw = $(if ($gw.Count) { "$($gw[0].Address)" } else { $null }) }
    }
    if (-not $best) { return $false }
    $isWifi = $best.NetworkInterfaceType -eq 'Wireless80211'
    $c.adapter = $best.Name; $c.description = $best.Description
    $c.mac = (($best.GetPhysicalAddress().GetAddressBytes() | ForEach-Object { $_.ToString('X2') }) -join '-')
    $c.type = if ($isWifi) { 'Wi-Fi' } else { 'Ethernet' }
    $c.linkSpeedBps = [int64]$best.Speed
    $sp = [double]$best.Speed; $c.linkSpeed = if ($sp -ge 1e9) { '{0:0.#} Gbps' -f ($sp / 1e9) } elseif ($sp -gt 0) { '{0:0} Mbps' -f ($sp / 1e6) } else { $null }
    $ua = @($best.GetIPProperties().UnicastAddresses | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' -and "$($_.Address)" -notlike '169.254.*' } | Select-Object -First 1)
    if ($ua.Count) { $c.localIp = "$($ua[0].Address)"; try { $c.prefix = [int]$ua[0].PrefixLength } catch { } }
    if ($bestGw) { $c.gateway = $bestGw }
    $true
}
function Get-HGNetConnection {
    $c = [ordered]@{ adapter = $null; description = $null; type = $null; linkSpeedBps = $null; linkSpeed = $null; localIp = $null; prefix = $null; gateway = $null; mac = $null; wifi = $null; ping = $null }
    $found = $false
    for ($try = 0; $try -lt 2 -and -not $found; $try++) {
        if ($try) { Start-Sleep -Milliseconds 300 }
        try { $found = [bool](Get-HGNetAdapterCim $c) } catch { $found = $false }
    }
    if (-not $found) { try { $found = [bool](Get-HGNetAdapterDotNet $c) } catch { Write-HGLog "netstats adapter: $($_.Exception.Message)" } }
    if ($found -and $c.type -eq 'Wi-Fi') { try { $c.wifi = Get-HGNetWlan } catch { } }

    # router ping: only the LAN default gateway, 4 pings, 2 s timeout each
    if ($c.gateway -and (Test-HGNetPrivateIp $c.gateway)) {
        $ms = New-Object System.Collections.Generic.List[int64]; $lost = 0
        $pg = New-Object Net.NetworkInformation.Ping
        try {
            if (Get-Command Add-HGNet -ErrorAction SilentlyContinue) { Add-HGNet $c.gateway 'netstats router ping (LAN)' }
            for ($i = 0; $i -lt 4; $i++) {
                try { $rp = $pg.Send($c.gateway, 2000); if ($rp.Status -eq 'Success') { $ms.Add([int64]$rp.RoundtripTime) } else { $lost++ } } catch { $lost++ }
            }
        } finally { $pg.Dispose() }
        $c.ping = [ordered]@{ target = $c.gateway; sent = 4; received = $ms.Count; lossPct = [int](100 * $lost / 4)
            minMs = if ($ms.Count) { ($ms | Measure-Object -Minimum).Minimum } else { $null }
            avgMs = if ($ms.Count) { [math]::Round((($ms | Measure-Object -Average).Average), 1) } else { $null }
            maxMs = if ($ms.Count) { ($ms | Measure-Object -Maximum).Maximum } else { $null }
            samplesMs = @($ms) }
    } elseif ($c.gateway) {
        $c.ping = [ordered]@{ target = $c.gateway; skipped = 'Gateway is not a private LAN address, so it was not pinged.' }
    }
    $c
}

# Reads one day CSV: net bytes, PC-on seconds (sum of row gaps <= 60 s), and 5-minute buckets of avg kbps.
function Read-HGNetDay([IO.FileInfo]$f) {
    $key = "$($f.FullName)|$($f.Length)|$($f.LastWriteTimeUtc.Ticks)"
    $isToday = $f.BaseName -eq (Get-Date).ToString('yyyy-MM-dd', $script:HGNetInv)
    if (-not $isToday -and $script:HGNetDayCache.ContainsKey($key)) { return $script:HGNetDayCache[$key] }
    $res = [ordered]@{ date = $f.BaseName; upBytes = [int64]0; downBytes = [int64]0; onSec = [int64]0; rows = [int64]0; buckets = @{} }
    $sr = $null
    try {
        $fs = New-Object IO.FileStream($f.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
        $sr = New-Object IO.StreamReader($fs)
        $hdr = $sr.ReadLine(); if (-not $hdr) { return $res }
        $cols = $hdr.Split(','); $iu = [array]::IndexOf($cols, 'net_up_kbps'); $id = [array]::IndexOf($cols, 'net_down_kbps')
        $prev = [int64]0; $sty = [Globalization.DateTimeStyles]::None
        while ($null -ne ($ln = $sr.ReadLine())) {
            $p = $ln.Split(','); $t = [datetime]::MinValue
            if (-not [datetime]::TryParseExact($p[0], 'yyyy-MM-ddTHH:mm:ss', $script:HGNetInv, $sty, [ref]$t)) { continue }
            $res.rows++
            $tk = [int64]($t.Ticks / 10000000)
            if ($prev -gt 0) { $dt = $tk - $prev; if ($dt -gt 0 -and $dt -le 60) { $res.onSec += $dt } }
            $prev = $tk
            $u = 0.0; $d = 0.0
            $hu = ($iu -ge 0 -and $iu -lt $p.Length -and [double]::TryParse($p[$iu], [Globalization.NumberStyles]::Float, $script:HGNetInv, [ref]$u))
            $hd = ($id -ge 0 -and $id -lt $p.Length -and [double]::TryParse($p[$id], [Globalization.NumberStyles]::Float, $script:HGNetInv, [ref]$d))
            # each row is a 10 s average in kilobits/s: bytes = kbps * 1000 / 8 * 10
            if ($hu) { $res.upBytes += [int64][math]::Round($u * 1250.0) }
            if ($hd) { $res.downBytes += [int64][math]::Round($d * 1250.0) }
            $b = [int](($t.Hour * 60 + $t.Minute) / 5)
            $bk = $res.buckets[$b]; if (-not $bk) { $bk = @(0.0, 0.0, 0); $res.buckets[$b] = $bk }
            if ($hu) { $bk[0] += $u }; if ($hd) { $bk[1] += $d }; $bk[2]++
        }
    } catch { } finally { if ($sr) { $sr.Dispose() } }
    if (-not $isToday) { $script:HGNetDayCache[$key] = $res }
    $res
}

function Get-HGNetStats {
    $inv = $script:HGNetInv
    $tele = $State.Telemetry; $hist = Join-Path $tele 'history'
    $today = (Get-Date).Date
    $out = [ordered]@{ ok = $true; generatedAt = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz', $inv); connection = (Get-HGNetConnection) }

    # ---- data used + traffic series + PC-on hours from raw day CSVs (last 35 days)
    $days = [ordered]@{}
    if (Test-Path -LiteralPath $hist) {
        $files = @(Get-ChildItem -LiteralPath $hist -File -Filter '????-??-??.csv' -ErrorAction SilentlyContinue | Where-Object { $_.BaseName -match '^\d{4}-\d{2}-\d{2}$' } | Sort-Object Name)
        foreach ($f in $files) {
            $dd = [datetime]::ParseExact($f.BaseName, 'yyyy-MM-dd', $inv)
            if (($today - $dd).TotalDays -gt 35) { continue }
            $days[$f.BaseName] = Read-HGNetDay $f
        }
    }
    $weekStart = $today.AddDays(-6); $monthStart = New-Object DateTime($today.Year, $today.Month, 1)
    $tot = @{ today = @([int64]0, [int64]0); week = @([int64]0, [int64]0); month = @([int64]0, [int64]0) }
    $daily = New-Object System.Collections.ArrayList
    foreach ($k in $days.Keys) {
        $r = $days[$k]; $dd = [datetime]::ParseExact($k, 'yyyy-MM-dd', $inv)
        if ($dd -eq $today) { $tot.today[0] += $r.upBytes; $tot.today[1] += $r.downBytes }
        if ($dd -ge $weekStart) { $tot.week[0] += $r.upBytes; $tot.week[1] += $r.downBytes }
        if ($dd -ge $monthStart) { $tot.month[0] += $r.upBytes; $tot.month[1] += $r.downBytes }
        [void]$daily.Add([ordered]@{ date = $k; upBytes = $r.upBytes; downBytes = $r.downBytes; onHours = [math]::Round($r.onSec / 3600.0, 2) })
    }
    $mk = { param($a) [ordered]@{ upBytes = [int64]$a[0]; downBytes = [int64]$a[1]; totalBytes = [int64]($a[0] + $a[1]) } }
    $out.dataUsed = [ordered]@{ today = (& $mk $tot.today); week = (& $mk $tot.week); month = (& $mk $tot.month); daily = @($daily)
        note = 'Estimated from 10 s averages in the telemetry history (all physical adapters).' }

    # traffic over the last 24 h, 5-minute averages, kbps
    $series = New-Object System.Collections.ArrayList
    foreach ($dk in @($today.AddDays(-1), $today)) {
        $key = $dk.ToString('yyyy-MM-dd', $inv); if (-not $days.Contains($key)) { continue }
        $bks = $days[$key].buckets
        foreach ($b in ($bks.Keys | Sort-Object)) {
            $t = $dk.AddMinutes($b * 5); if ($t -lt (Get-Date).AddHours(-24)) { continue }
            $v = $bks[$b]; $n = [math]::Max(1, $v[2])
            [void]$series.Add(@($t.ToString('yyyy-MM-ddTHH:mm:ss', $inv), [math]::Round($v[0] / $n, 1), [math]::Round($v[1] / $n, 1)))
        }
    }
    $out.traffic = [ordered]@{ columns = @('time', 'up_kbps', 'down_kbps'); bucketMin = 5; rows = @($series) }

    # ---- activity: PC-on hours per day (raw CSV gaps; older days from daily-summary samples) + gaming hours
    $on = @{}
    $sumFile = Join-Path $hist 'daily-summary.csv'
    if (Test-Path -LiteralPath $sumFile) {
        try {
            $lines = [IO.File]::ReadAllLines($sumFile)
            if ($lines.Count -gt 1) {
                $hc = $lines[0].Split(','); $is = [array]::IndexOf($hc, 'samples')
                for ($i = 1; $i -lt $lines.Count; $i++) {
                    $p = $lines[$i].Split(','); $n = [int64]0
                    if ($is -ge 0 -and [int64]::TryParse($p[$is], [Globalization.NumberStyles]::Integer, $inv, [ref]$n)) { $on[$p[0]] = [math]::Round($n * 10 / 3600.0, 2) }
                }
            }
        } catch { }
    }
    foreach ($k in $days.Keys) { $on[$k] = [math]::Round($days[$k].onSec / 3600.0, 2) }
    $game = @{}
    $sesFile = Join-Path $tele 'sessions.json'
    if (Test-Path -LiteralPath $sesFile) {
        try {
            foreach ($s in @(Get-Content -LiteralPath $sesFile -Raw | ConvertFrom-Json)) {
                $a = [datetimeoffset]::MinValue; $z = [datetimeoffset]::MinValue
                if (-not [datetimeoffset]::TryParse("$($s.start)", $inv, [Globalization.DateTimeStyles]::None, [ref]$a)) { continue }
                if (-not [datetimeoffset]::TryParse("$($s.end)", $inv, [Globalization.DateTimeStyles]::None, [ref]$z)) { continue }
                $st = $a.LocalDateTime; $en = $z.LocalDateTime
                while ($st -lt $en) {   # split across midnight
                    $mid = $st.Date.AddDays(1); $cut = if ($en -lt $mid) { $en } else { $mid }
                    $k = $st.ToString('yyyy-MM-dd', $inv); $game[$k] = [double]$game[$k] + ($cut - $st).TotalHours; $st = $cut
                }
            }
        } catch { }
    }
    $act = New-Object System.Collections.ArrayList
    foreach ($k in (@($on.Keys) + @($game.Keys) | Sort-Object -Unique)) {
        $oh = if ($on.ContainsKey($k)) { [double]$on[$k] } else { 0.0 }; $gh = [math]::Round([double]$game[$k], 2)
        [void]$act.Add([ordered]@{ date = $k; onHours = $oh; gamingHours = [math]::Min($gh, [math]::Max($oh, $gh)) })
    }
    $out.activity = @($act)

    # ---- top foreground apps: DISABLED (hard rule: no app or game names are logged or shown).
    # The collector no longer writes the black box foreground column; older files are not read either.
    $apps = @{}; $samples = [int64]0
    foreach ($bf in @()) {
        $path = Join-Path (Join-Path $tele 'blackbox') $bf
        if (-not (Test-Path -LiteralPath $path)) { continue }
        try {
            $ls = [IO.File]::ReadAllLines($path); if ($ls.Count -lt 2) { continue }
            $ix = [array]::IndexOf($ls[0].Split(','), 'foreground'); if ($ix -lt 0) { continue }
            for ($i = 1; $i -lt $ls.Count; $i++) {
                $p = $ls[$i].Split(','); if ($ix -ge $p.Length) { continue }
                $n = $p[$ix].Trim(); if (-not $n) { continue }
                $apps[$n] = [int64]$apps[$n] + 2; $samples++
            }
        } catch { }
    }
    if ($apps.Count) {
        $out.topApps = [ordered]@{ windowSec = [int64]($samples * 2); source = 'Crash black box (current and previous run, about 10 minutes each)'
            apps = @($apps.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 10 | ForEach-Object { [ordered]@{ name = $_.Key; seconds = [int64]$_.Value } }) }
    }
    $out
}

function Invoke-HGExtraRouteNetstats($ctx, $method, $ep, $body) {
    if ($method -ne 'GET' -or $ep -ne 'netstats') { return $false }
    $r = Get-HGCached 'netstats' 60 { Get-HGNetStats }
    # never keep a result whose adapter detection failed: the next call tries again
    if (-not $r.connection -or -not $r.connection.adapter) { $State.Cache.Remove('netstats') }
    Send-HGJson $ctx $r
    $true
}
