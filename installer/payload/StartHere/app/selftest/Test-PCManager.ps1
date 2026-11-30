<#
.SYNOPSIS
    Automated self-test for PC Manager (offline local app, http://127.0.0.1:48777/).

.DESCRIPTION
    Read-only checks: server reachability, token injection, GET endpoints (status/JSON/fields/latency),
    security fail-closed checks, port binding, phone firewall rule, telemetry freshness, Game Mode dry run,
    and desktop shortcuts.
    Never launches GUI apps, never runs actions. The only POSTs sent are: /api/heartbeat (harmless) and
    /api/launch requests that the server must reject with 400 before doing anything (invalid ids).
    GameMode.ps1 is only ever run with -DryRun.

    Results: colored console summary, JSON at <this folder>\last-result.json.
    Exit code: 0 = no FAIL, 1 = at least one FAIL.
    Windows PowerShell 5.1 compatible. ASCII only.

.PARAMETER StartIfNeeded
    If the server is not running, start it with wscript.exe Start-PCManager.vbs and wait up to 30 s.

.PARAMETER Quiet
    Print only a single summary line (for the Repair button). JSON is still written.
#>
[CmdletBinding()]
param(
    [switch]$StartIfNeeded,
    [switch]$Quiet,
    [int]$Port = 48777,
    [int]$PhonePort = 48778
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Off

$SelfDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppDir    = Split-Path -Parent $SelfDir                        # ...\Start Here\app
$RootDir   = Split-Path -Parent $AppDir                         # ...\Start Here
$DevDir    = Split-Path -Parent $RootDir                        # ...\Developer
# The selftest may also be run from a copy (e.g. <USB>\Hari-Toolkit\Tools\PCManager-Selftest); fall back to the real install.
if (-not (Test-Path -LiteralPath (Join-Path $AppDir 'Start-PCManager.vbs'))) {
    $AppDir  = Join-Path (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent ([Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User'))))) 'Start Here\app'   # OLLAMA_MODELS = <Developer>\AI\Ollama\Models
    $RootDir = Split-Path -Parent $AppDir
    $DevDir  = Split-Path -Parent $RootDir
}
$StartVbs   = Join-Path $AppDir 'Start-PCManager.vbs'
$LiveJson   = Join-Path $AppDir 'telemetry\live.json'
$GameModeDir = Join-Path $DevDir 'Game Mode'
$GameModePs1 = Join-Path $GameModeDir 'GameMode.ps1'
$GameModeVbs = Join-Path $GameModeDir 'Game Mode.vbs'
$ResultPath = Join-Path $SelfDir 'last-result.json'

$Base    = "http://127.0.0.1:$Port"
$Origin  = $Base
$TimeoutMs = 30000

$Results = New-Object System.Collections.ArrayList
$Started = Get-Date

function Add-Result {
    param([string]$Category, [string]$Name, [ValidateSet('PASS', 'WARN', 'FAIL', 'INFO')][string]$Status, [string]$Detail = '', $Ms = $null)
    $o = [ordered]@{ category = $Category; name = $Name; status = $Status; detail = $Detail; ms = $Ms }
    [void]$Results.Add($o)
    if (-not $Quiet) {
        $color = switch ($Status) { 'PASS' { 'Green' } 'WARN' { 'Yellow' } 'FAIL' { 'Red' } default { 'Gray' } }
        $msTxt = ''; if ($Ms -ne $null) { $msTxt = " ($Ms ms)" }
        Write-Host ("  [{0}] " -f $Status) -ForegroundColor $color -NoNewline
        Write-Host ("{0}: {1}{2}" -f $Category, $Name, $msTxt) -NoNewline
        if ($Detail) { Write-Host (" - " + $Detail) -ForegroundColor DarkGray } else { Write-Host '' }
    }
}

function Write-Section([string]$t) { if (-not $Quiet) { Write-Host ''; Write-Host "== $t ==" -ForegroundColor Cyan } }

# ---------------------------------------------------------------- HTTP helpers
# HttpWebRequest is used (not Invoke-WebRequest) so Referer/Origin can be set in PS 5.1 and non-2xx bodies can be read.
function Invoke-HG {
    param(
        [string]$Path,
        [string]$Method = 'GET',
        [string]$Token = $null,
        [string]$OriginHdr = $Origin,
        [string]$RefererHdr = ($Origin + '/'),
        [string]$Body = $null,
        [string]$BaseUrl = $Base,
        [hashtable]$Extra = @{}
    )
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $res = [ordered]@{ status = 0; body = ''; ms = 0; error = $null; contentType = '' }
    try {
        $req = [System.Net.HttpWebRequest]::Create($BaseUrl + $Path)
        $req.Method = $Method
        $req.Timeout = $TimeoutMs
        $req.ReadWriteTimeout = $TimeoutMs
        $req.Proxy = $null
        $req.KeepAlive = $false
        $req.AllowAutoRedirect = $false
        if ($OriginHdr) { $req.Headers.Add('Origin', $OriginHdr) }
        if ($RefererHdr) { $req.Referer = $RefererHdr }
        if ($Token) { $req.Headers.Add('X-HG-Token', $Token) }
        foreach ($k in $Extra.Keys) { $req.Headers.Add($k, $Extra[$k]) }
        if ($Body -ne $null -and $Method -ne 'GET') {
            $bytes = [Text.Encoding]::UTF8.GetBytes($Body)
            $req.ContentType = 'application/json'
            $req.ContentLength = $bytes.Length
            $s = $req.GetRequestStream(); $s.Write($bytes, 0, $bytes.Length); $s.Close()
        }
        $resp = $null
        try { $resp = $req.GetResponse() }
        catch [System.Net.WebException] {
            if ($_.Exception.Response) { $resp = $_.Exception.Response } else { throw }
        }
        $res.status = [int]$resp.StatusCode
        $res.contentType = "$($resp.ContentType)"
        $sr = New-Object IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8)
        $res.body = $sr.ReadToEnd(); $sr.Close(); $resp.Close()
    } catch {
        $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }
        $res.error = $e.Message
    }
    $sw.Stop(); $res.ms = [int]$sw.ElapsedMilliseconds
    $res
}

# Raw request over TcpClient (lets us send a forged Host header or an un-normalized path).
function Invoke-RawHttp {
    param([string]$HostName = '127.0.0.1', [int]$P = $Port, [string]$RequestText)
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $res = [ordered]@{ status = 0; raw = ''; ms = 0; error = $null }
    $tc = New-Object System.Net.Sockets.TcpClient
    try {
        $ar = $tc.BeginConnect($HostName, $P, $null, $null)
        if (-not $ar.AsyncWaitHandle.WaitOne(5000)) { throw "connect timeout" }
        $tc.EndConnect($ar)
        $tc.ReceiveTimeout = $TimeoutMs; $tc.SendTimeout = $TimeoutMs
        $ns = $tc.GetStream()
        $b = [Text.Encoding]::ASCII.GetBytes($RequestText)
        $ns.Write($b, 0, $b.Length); $ns.Flush()
        $ms = New-Object IO.MemoryStream
        $buf = New-Object byte[] 8192
        while ($true) {
            $n = 0
            try { $n = $ns.Read($buf, 0, $buf.Length) } catch { break }
            if ($n -le 0) { break }
            $ms.Write($buf, 0, $n)
            if ($ms.Length -gt 65536) { break }
        }
        $res.raw = [Text.Encoding]::UTF8.GetString($ms.ToArray())
        if ($res.raw -match '^HTTP/\d\.\d\s+(\d{3})') { $res.status = [int]$Matches[1] }
    } catch {
        $res.error = $_.Exception.Message
    } finally { try { $tc.Close() } catch { } }
    $sw.Stop(); $res.ms = [int]$sw.ElapsedMilliseconds
    $res
}

function Test-ServerUp {
    $r = Invoke-HG -Path '/api/ping' -OriginHdr $null -RefererHdr $null
    # Any HTTP answer (403 without a token is expected) means it is up.
    return ($r.status -gt 0)
}

function ConvertFrom-JsonSafe([string]$t) {
    try { return @{ ok = $true; value = ($t | ConvertFrom-Json) } } catch { return @{ ok = $false; value = $null; error = $_.Exception.Message } }
}

function Has-Prop($obj, [string]$name) {
    if ($null -eq $obj) { return $false }
    return [bool]($obj.PSObject.Properties.Name -contains $name)
}

if (-not $Quiet) {
    Write-Host ''
    Write-Host "PC Manager self-test  $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  ($env:COMPUTERNAME\$env:USERNAME)" -ForegroundColor White
}

# ================================================================ 1. Server reachable
Write-Section 'Server'
$serverUp = Test-ServerUp
if (-not $serverUp -and $StartIfNeeded) {
    if (Test-Path -LiteralPath $StartVbs) {
        Add-Result 'Server' 'Start requested' 'INFO' "wscript.exe `"$StartVbs`""
        Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList ('"' + $StartVbs + '"') | Out-Null
        for ($i = 0; $i -lt 30 -and -not $serverUp; $i++) { Start-Sleep -Seconds 1; $serverUp = Test-ServerUp }
    } else {
        Add-Result 'Server' 'Start requested' 'FAIL' "Start-PCManager.vbs not found at $StartVbs"
    }
}
$token = $null
if (-not $serverUp) {
    Add-Result 'Server' "Listening on $Base" 'FAIL' ("Server is not running. Start it with: wscript.exe `"$StartVbs`"  (or re-run this test with -StartIfNeeded)")
} else {
    Add-Result 'Server' "Listening on $Base" 'PASS'

    # ============================================================ 2. Root page + token
    $root = Invoke-HG -Path '/'
    if ($root.status -ne 200) {
        Add-Result 'Server' 'GET /' 'FAIL' "status $($root.status) $($root.error)" $root.ms
    } else {
        Add-Result 'Server' 'GET /' 'PASS' "$($root.body.Length) bytes, $($root.contentType)" $root.ms
        $m = [regex]::Match($root.body, '<meta\s+name\s*=\s*"hg-token"\s+content\s*=\s*"([^"]*)"', 'IgnoreCase')
        if (-not $m.Success) { $m = [regex]::Match($root.body, '<meta\s+content\s*=\s*"([^"]*)"\s+name\s*=\s*"hg-token"', 'IgnoreCase') }
        if ($m.Success -and $m.Groups[1].Value -and $m.Groups[1].Value -ne '__HG_TOKEN__') {
            $token = $m.Groups[1].Value
            $shape = 'unexpected format'; if ($token -match '^[0-9a-f]{32,}$') { $shape = "$($token.Length) hex chars" }
            Add-Result 'Server' 'hg-token meta present' 'PASS' $shape
        } else {
            Add-Result 'Server' 'hg-token meta present' 'FAIL' 'meta name="hg-token" missing or empty'
        }
        if ($root.body.Contains('__HG_TOKEN__')) { Add-Result 'Server' '__HG_TOKEN__ placeholder replaced' 'FAIL' 'placeholder still in page' }
        else { Add-Result 'Server' '__HG_TOKEN__ placeholder replaced' 'PASS' }
    }
}

# ================================================================ 3. GET endpoints
if ($serverUp -and $token) {
    Write-Section 'Endpoints'

    # /api/apps
    $r = Invoke-HG -Path '/api/apps' -Token $token
    if ($r.status -ne 200) { Add-Result 'Endpoint' '/api/apps' 'FAIL' "status $($r.status) $($r.error)" $r.ms }
    else {
        $j = ConvertFrom-JsonSafe $r.body
        if (-not $j.ok) { Add-Result 'Endpoint' '/api/apps' 'FAIL' "invalid JSON: $($j.error)" $r.ms }
        else {
            $apps = @($j.value)
            $bad = @($apps | Where-Object { -not (Has-Prop $_ 'id') -or -not (Has-Prop $_ 'name') })
            $avail = @($apps | Where-Object { $_.available }).Count
            if ($apps.Count -eq 0) { Add-Result 'Endpoint' '/api/apps' 'WARN' 'empty list' $r.ms }
            elseif ($bad.Count) { Add-Result 'Endpoint' '/api/apps' 'FAIL' "$($bad.Count) item(s) missing id/name" $r.ms }
            else { Add-Result 'Endpoint' '/api/apps' 'PASS' "$($apps.Count) apps, $avail available" $r.ms }
        }
    }

    # /api/status
    $r = Invoke-HG -Path '/api/status' -Token $token
    if ($r.status -ne 200) { Add-Result 'Endpoint' '/api/status' 'FAIL' "status $($r.status) $($r.error)" $r.ms }
    else {
        $j = ConvertFrom-JsonSafe $r.body
        if (-not $j.ok) { Add-Result 'Endpoint' '/api/status' 'FAIL' "invalid JSON: $($j.error)" $r.ms }
        else {
            $missing = @('cpu', 'ram', 'gpu', 'drives', 'services', 'uptime' | Where-Object { -not (Has-Prop $j.value $_) })
            $opt = @('display', 'ai' | Where-Object { Has-Prop $j.value $_ })
            $optMissing = @('display', 'ai' | Where-Object { -not (Has-Prop $j.value $_) })
            $d = "uptime $($j.value.uptime)"
            if ($opt.Count) { $d += "; optional present: $($opt -join ', ')" }
            if ($optMissing.Count) { $d += "; optional absent: $($optMissing -join ', ')" }
            if ($missing.Count) { Add-Result 'Endpoint' '/api/status' 'FAIL' "missing: $($missing -join ', ')" $r.ms }
            else { Add-Result 'Endpoint' '/api/status' 'PASS' $d $r.ms }
        }
    }

    # /api/health
    $r = Invoke-HG -Path '/api/health' -Token $token
    if ($r.status -ne 200) { Add-Result 'Endpoint' '/api/health' 'FAIL' "status $($r.status) $($r.error)" $r.ms }
    else {
        $j = ConvertFrom-JsonSafe $r.body
        if (-not $j.ok) { Add-Result 'Endpoint' '/api/health' 'FAIL' "invalid JSON: $($j.error)" $r.ms }
        elseif (-not (Has-Prop $j.value 'checks')) { Add-Result 'Endpoint' '/api/health' 'FAIL' 'no checks[]' $r.ms }
        else {
            $checks = @($j.value.checks)
            $bad = @($checks | Where-Object { -not (Has-Prop $_ 'id') -or -not (Has-Prop $_ 'status') })
            if ($bad.Count) { Add-Result 'Endpoint' '/api/health' 'FAIL' "$($bad.Count) check(s) missing id/status" $r.ms }
            else {
                $groups = ($checks | Group-Object status | ForEach-Object { "$($_.Name)=$($_.Count)" }) -join ' '
                Add-Result 'Endpoint' '/api/health' 'PASS' "$($checks.Count) checks ($groups)" $r.ms
                $notOk = @($checks | Where-Object { $_.status -notin 'ok', 'good', 'pass' } | ForEach-Object { "$($_.id)=$($_.status)" })
                if ($notOk.Count) { Add-Result 'Endpoint' '/api/health non-ok checks' 'INFO' ($notOk -join ', ') }
            }
        }
    }

    # Optional / newer endpoints: 404 = not built yet (WARN)
    foreach ($p in '/api/sensors', '/api/history?range=1h', '/api/sessions', '/api/records', '/api/crashes', '/api/journal',
                   '/api/settings', '/api/projects', '/api/updates', '/api/cleanup', '/api/icons') {
        $r = Invoke-HG -Path $p -Token $token
        if ($r.status -eq 404) { Add-Result 'Endpoint' $p 'WARN' 'not built yet (404)' $r.ms; continue }
        if ($r.status -ne 200) { Add-Result 'Endpoint' $p 'FAIL' "status $($r.status) $($r.error)" $r.ms; continue }
        $j = ConvertFrom-JsonSafe $r.body
        if (-not $j.ok) { Add-Result 'Endpoint' $p 'FAIL' "invalid JSON: $($j.error)" $r.ms; continue }
        $desc = ''
        if ($j.value -is [array]) { $desc = "array of $(@($j.value).Count)" }
        elseif ($j.value) { $desc = 'keys: ' + ((@($j.value.PSObject.Properties.Name) | Select-Object -First 8) -join ', ') }
        if ($r.ms -gt 5000) { Add-Result 'Endpoint' $p 'WARN' "slow; $desc" $r.ms } else { Add-Result 'Endpoint' $p 'PASS' $desc $r.ms }
    }

    # ============================================================ 4. Security (must fail closed)
    Write-Section 'Security'
    function Expect-Status($name, $r, [int[]]$ok, [string]$extra = '') {
        $d = "got $($r.status)"; if ($r.error) { $d += " ($($r.error))" }; if ($extra) { $d += "; $extra" }
        if ($r.status -in $ok) { Add-Result 'Security' $name 'PASS' $d $r.ms } else { Add-Result 'Security' $name 'FAIL' ("expected " + ($ok -join '/') + ", " + $d) $r.ms }
    }

    Expect-Status 'No token -> 403' (Invoke-HG -Path '/api/status') @(403)
    Expect-Status 'Wrong token -> 403' (Invoke-HG -Path '/api/status' -Token ('0' * 64)) @(403)
    Expect-Status 'Bad Origin -> 403' (Invoke-HG -Path '/api/status' -Token $token -OriginHdr 'http://evil.example' -RefererHdr $null) @(403)
    Expect-Status 'Bad Referer -> 403' (Invoke-HG -Path '/api/status' -Token $token -OriginHdr $null -RefererHdr 'http://evil.example/') @(403)

    $raw = "GET /api/status HTTP/1.1`r`nHost: evil.example`r`nX-HG-Token: $token`r`nOrigin: $Origin`r`nConnection: close`r`n`r`n"
    Expect-Status 'Bad Host header (DNS rebinding) -> 403' (Invoke-RawHttp -RequestText $raw) @(403)

    $raw = "GET /..%2f..%2fapp/server.ps1 HTTP/1.1`r`nHost: 127.0.0.1:$Port`r`nConnection: close`r`n`r`n"
    $rt = Invoke-RawHttp -RequestText $raw
    $leak = ''; if ($rt.raw -match 'Invoke-HGRequest|\$State\.Token') { $leak = 'SERVER SOURCE LEAKED'; $rt.status = -1 }
    Expect-Status 'Path traversal /..%2f..%2fapp/server.ps1 -> 403/404' $rt @(400, 403, 404) $leak
    $raw = "GET /app/server.ps1 HTTP/1.1`r`nHost: 127.0.0.1:$Port`r`nConnection: close`r`n`r`n"
    $rt = Invoke-RawHttp -RequestText $raw
    $leak = ''; if ($rt.raw -match 'Invoke-HGRequest|\$State\.Token') { $leak = 'SERVER SOURCE LEAKED'; $rt.status = -1 }
    Expect-Status 'Direct /app/server.ps1 -> 403/404' $rt @(400, 403, 404) $leak

    # These launch POSTs carry ids the server must reject before doing anything (nothing is launched).
    Expect-Status 'Unknown launch id -> 400' (Invoke-HG -Path '/api/launch' -Method POST -Token $token -Body '{"id":"selftest-no-such-app-zz9"}') @(400)
    Expect-Status 'Launch id with path -> 400' (Invoke-HG -Path '/api/launch' -Method POST -Token $token -Body '{"id":"..\\..\\Windows\\System32\\cmd.exe"}') @(400)
    Expect-Status 'Launch id with command -> 400' (Invoke-HG -Path '/api/launch' -Method POST -Token $token -Body '{"id":"calc & whoami"}') @(400)
    Expect-Status 'Action id with command -> 400' (Invoke-HG -Path '/api/action' -Method POST -Token $token -Body '{"id":"x;Remove-Item C:\\"}') @(400)

    $big = '{"pad":"' + ('A' * 5000) + '"}'
    $rb = Invoke-HG -Path '/api/heartbeat' -Method POST -Token $token -Body $big
    if ($rb.status -ge 400 -and $rb.status -lt 500) { Add-Result 'Security' 'Body > 4 KB rejected' 'PASS' "got $($rb.status)" $rb.ms }
    elseif ($rb.status -eq 0 -and $rb.error) { Add-Result 'Security' 'Body > 4 KB rejected' 'PASS' "connection refused/reset: $($rb.error)" $rb.ms }
    else { Add-Result 'Security' 'Body > 4 KB rejected' 'FAIL' "got $($rb.status)" $rb.ms }

    Expect-Status 'POST {} /api/heartbeat -> 200' (Invoke-HG -Path '/api/heartbeat' -Method POST -Token $token -Body '{}') @(200)
}

# ================================================================ 5. Port binding + phone
Write-Section 'Network'
$ns = @()
try { $ns = @(& (Join-Path $env:WINDIR 'System32\netstat.exe') -ano -p TCP) } catch { }
$listen = @($ns | Where-Object { $_ -match '\sLISTENING\s' })
$l77 = @($listen | Where-Object { $_ -match "^\s*TCP\s+(\S+):$Port\s" } | ForEach-Object { if ($_ -match "^\s*TCP\s+(\S+):$Port\s") { $Matches[1] } } | Sort-Object -Unique)
if (-not $ns.Count) { Add-Result 'Network' "Port $Port binding" 'WARN' 'netstat unavailable' }
elseif (-not $l77.Count) {
    if ($serverUp) { Add-Result 'Network' "Port $Port binding" 'WARN' 'server answers but netstat shows no listener' } else { Add-Result 'Network' "Port $Port binding" 'FAIL' 'not listening' }
} elseif (@($l77 | Where-Object { $_ -ne '127.0.0.1' }).Count) {
    Add-Result 'Network' "Port $Port binding" 'FAIL' ("bound on: " + ($l77 -join ', ') + " (must be 127.0.0.1 only)")
} else { Add-Result 'Network' "Port $Port bound only on 127.0.0.1" 'PASS' }

$l78 = @($listen | Where-Object { $_ -match "^\s*TCP\s+(\S+):$PhonePort\s" } | ForEach-Object { if ($_ -match "^\s*TCP\s+(\S+):$PhonePort\s") { $Matches[1] } } | Sort-Object -Unique)
if (-not $l78.Count) {
    Add-Result 'Network' "Phone port $PhonePort" 'INFO' 'not bound (no phone paired / phone access off)'
} else {
    Add-Result 'Network' "Phone port $PhonePort" 'INFO' ("bound on: " + ($l78 -join ', '))
    # Firewall rule
    try {
        $pf = @(Get-NetFirewallPortFilter -Protocol TCP -ErrorAction Stop | Where-Object { "$($_.LocalPort)" -split '[ ,]' -contains "$PhonePort" })
        $rules = @($pf | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' })
        if (-not $rules.Count) {
            Add-Result 'Network' 'Phone firewall rule' 'FAIL' "no enabled inbound Allow rule for TCP $PhonePort"
        } else {
            $bad = @()
            foreach ($ru in $rules) {
                $af = $ru | Get-NetFirewallAddressFilter
                $ra = @($af.RemoteAddress)
                $prof = "$($ru.Profile)"
                if ($prof -ne 'Private' -or ($ra -join ',') -ne 'LocalSubnet') { $bad += "'$($ru.DisplayName)' Profile=$prof RemoteAddress=$($ra -join ',')" }
            }
            if ($bad.Count) { Add-Result 'Network' 'Phone firewall rule' 'FAIL' ("too open: " + ($bad -join '; ')) }
            else { Add-Result 'Network' 'Phone firewall rule' 'PASS' ("$($rules.Count) rule(s): Profile=Private, RemoteAddress=LocalSubnet") }
        }
    } catch { Add-Result 'Network' 'Phone firewall rule' 'WARN' "could not read firewall: $($_.Exception.Message)" }

    # Request without phone key -> 401 (sent to a Private-network address; one bad attempt only)
    $privIps = @()
    try {
        $idx = @(Get-NetConnectionProfile -ErrorAction Stop | Where-Object { $_.NetworkCategory -eq 'Private' } | ForEach-Object InterfaceIndex)
        if ($idx.Count) { $privIps = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop | Where-Object { $_.InterfaceIndex -in $idx -and $_.IPAddress -notlike '169.254.*' } | ForEach-Object IPAddress) }
    } catch { }
    if (-not $privIps.Count) {
        $raw = "GET /api/status HTTP/1.1`r`nHost: 127.0.0.1:$PhonePort`r`nConnection: close`r`n`r`n"
        $r = Invoke-RawHttp -P $PhonePort -RequestText $raw
        if ($r.status -in 401, 403) { Add-Result 'Network' 'Phone request without key refused' 'PASS' "no Private-network IP, tested via 127.0.0.1: got $($r.status)" $r.ms }
        else { Add-Result 'Network' 'Phone request without key refused' 'FAIL' "got $($r.status) $($r.error)" $r.ms }
    } else {
        $ip = $privIps[0]
        $raw = "GET /api/status HTTP/1.1`r`nHost: ${ip}:$PhonePort`r`nConnection: close`r`n`r`n"
        $r = Invoke-RawHttp -HostName $ip -P $PhonePort -RequestText $raw
        if ($r.status -eq 401) { Add-Result 'Network' 'Phone request without key -> 401' 'PASS' "via $ip" $r.ms }
        elseif ($r.status -in 403, 429) { Add-Result 'Network' 'Phone request without key -> 401' 'WARN' "via ${ip}: got $($r.status) (refused, but not by the key check)" $r.ms }
        else { Add-Result 'Network' 'Phone request without key -> 401' 'FAIL' "via ${ip}: got $($r.status) $($r.error)" $r.ms }
    }
}

# ================================================================ 6. Telemetry
Write-Section 'Telemetry'
if (-not (Test-Path -LiteralPath $LiveJson)) {
    Add-Result 'Telemetry' 'live.json' 'INFO' 'not present (collector not installed); skipped'
} else {
    $fi = Get-Item -LiteralPath $LiveJson
    $age = [math]::Round(((Get-Date) - $fi.LastWriteTime).TotalSeconds, 1)
    # on demand: the collector only runs while PC Manager is open, so an old live.json is normal when the app is closed
    if ($age -le 10) { Add-Result 'Telemetry' 'live.json fresh (<= 10 s)' 'PASS' "age $age s" }
    else { Add-Result 'Telemetry' 'live.json fresh (<= 10 s)' 'INFO' "age $age s (last write $($fi.LastWriteTime.ToString('s'))): the sensor collector runs on demand, only while PC Manager is open" }
    $txt = $null
    for ($i = 0; $i -lt 3 -and -not $txt; $i++) { try { $txt = [IO.File]::ReadAllText($LiveJson) } catch { Start-Sleep -Milliseconds 200 } }
    $j = ConvertFrom-JsonSafe $txt
    if ($j.ok -and $j.value) { Add-Result 'Telemetry' 'live.json parses' 'PASS' ('keys: ' + ((@($j.value.PSObject.Properties.Name) | Select-Object -First 10) -join ', ')) }
    else { Add-Result 'Telemetry' 'live.json parses' 'FAIL' "$($j.error)" }

    # PCManager-Sensors is an ON-DEMAND task: it must exist (when PowerShell 7 is installed), must have NO logon/boot trigger,
    # and the old PCManager-Helper logon task must be gone. Running or not is only informational.
    $task = $null
    try { $task = Get-ScheduledTask -TaskName 'PCManager-Sensors' -ErrorAction Stop | Select-Object -First 1 } catch { }
    if (-not $task) { Add-Result 'Telemetry' 'Task PCManager-Sensors (on demand)' 'INFO' 'not registered (PowerShell 7 missing or admin steps skipped); the app falls back to its own collector child' }
    else {
        $trg = @($task.Triggers | Where-Object { $_ })
        if ($trg.Count -eq 0) { Add-Result 'Telemetry' 'Task PCManager-Sensors is on demand (no triggers)' 'PASS' "state: $($task.State)" }
        else { Add-Result 'Telemetry' 'Task PCManager-Sensors is on demand (no triggers)' 'FAIL' ('has trigger(s): ' + (($trg | ForEach-Object { $_.CimClass.CimClassName }) -join ', ') + '; re-run the installer') }
    }
    $h = $null; try { $h = Get-ScheduledTask -TaskName 'PCManager-Helper' -ErrorAction Stop } catch { }
    if ($h) { Add-Result 'Telemetry' 'No PCManager-Helper logon task' 'FAIL' 'the retired helper task still exists; re-run the installer or the uninstaller' }
    else { Add-Result 'Telemetry' 'No PCManager-Helper logon task' 'PASS' }
}

# ================================================================ 7. Game Mode (dry run only)
Write-Section 'Game Mode'
$gmOk = $true
foreach ($f in $GameModePs1, $GameModeVbs) {
    if (Test-Path -LiteralPath $f) { Add-Result 'GameMode' ("file " + (Split-Path -Leaf $f)) 'PASS' }
    else { Add-Result 'GameMode' ("file " + (Split-Path -Leaf $f)) 'FAIL' "missing: $f"; if ($f -eq $GameModePs1) { $gmOk = $false } }
}
if ($gmOk) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $out = $null; $err = $null; $code = $null
    try {
        $psi = New-Object Diagnostics.ProcessStartInfo
        $psi.FileName = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $psi.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $GameModePs1 + '" -DryRun'
        $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
        $p = [Diagnostics.Process]::Start($psi)
        $tOut = $p.StandardOutput.ReadToEndAsync(); $tErr = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit(90000)) { try { $p.Kill() } catch { }; throw 'timed out after 90 s' }
        $out = $tOut.Result; $err = $tErr.Result; $code = $p.ExitCode
    } catch { $err = $_.Exception.Message }
    $sw.Stop()
    $line = @("$out" -split "`r?`n" | Where-Object { $_.Trim().StartsWith('{') }) | Select-Object -Last 1
    $j = $null; if ($line) { $j = ConvertFrom-JsonSafe $line }
    if ($j -and $j.ok) {
        $wc = @($j.value.wouldClose).Count
        $d = "exit $code; mode=$($j.value.mode); configFound=$($j.value.configFound); wouldClose=$wc"
        Add-Result 'GameMode' 'GameMode.ps1 -DryRun returns JSON' 'PASS' $d ([int]$sw.ElapsedMilliseconds)
    } else {
        $e2 = "$err".Trim(); if ($e2.Length -gt 200) { $e2 = $e2.Substring(0, 200) }
        Add-Result 'GameMode' 'GameMode.ps1 -DryRun returns JSON' 'FAIL' "exit $code; no JSON on stdout. $e2" ([int]$sw.ElapsedMilliseconds)
    }
}

# ================================================================ 8. Desktop shortcuts
Write-Section 'Shortcuts'
$desk = [Environment]::GetFolderPath('Desktop')
try { $wsh = New-Object -ComObject WScript.Shell } catch { $wsh = $null }
$lnk = Join-Path $desk "PC Manager.lnk"; $an = $null; try { $an = (Get-Content -Raw -LiteralPath (Join-Path $AppDir 'settings.json') | ConvertFrom-Json).appName } catch { }; if ($an -and (Test-Path -LiteralPath (Join-Path $desk "$an.lnk"))) { $lnk = Join-Path $desk "$an.lnk" }
if (-not (Test-Path -LiteralPath $lnk)) { Add-Result 'Shortcut' "PC Manager.lnk" 'FAIL' "missing on $desk" }
elseif (-not $wsh) { Add-Result 'Shortcut' "PC Manager.lnk" 'WARN' 'exists; WScript.Shell unavailable to read target' }
else {
    $s = $wsh.CreateShortcut($lnk)
    $t = "$($s.TargetPath) $($s.Arguments)"
    if ($t -match [regex]::Escape('Start-PCManager.vbs')) {
        $vbsArg = $null; if ($t -match '"([^"]*Start-PCManager\.vbs)"') { $vbsArg = $Matches[1] } elseif ($s.TargetPath -like '*.vbs') { $vbsArg = $s.TargetPath }
        if ($vbsArg -and -not (Test-Path -LiteralPath $vbsArg)) { Add-Result 'Shortcut' "PC Manager.lnk -> Start-PCManager.vbs" 'FAIL' "points to missing file $vbsArg" }
        else { Add-Result 'Shortcut' "PC Manager.lnk -> Start-PCManager.vbs" 'PASS' $t.Trim() }
    } else { Add-Result 'Shortcut' "PC Manager.lnk -> Start-PCManager.vbs" 'FAIL' "targets: $($t.Trim())" }
}
$lnk2 = Join-Path $desk 'Game Mode.lnk'
if (Test-Path -LiteralPath $lnk2) {
    $d = ''; if ($wsh) { $s = $wsh.CreateShortcut($lnk2); $d = "$($s.TargetPath) $($s.Arguments)".Trim() }
    Add-Result 'Shortcut' 'Game Mode.lnk exists' 'PASS' $d
} else { Add-Result 'Shortcut' 'Game Mode.lnk exists' 'FAIL' "missing on $desk" }

# ================================================================ Summary
$pass = @($Results | Where-Object { $_.status -eq 'PASS' }).Count
$warn = @($Results | Where-Object { $_.status -eq 'WARN' }).Count
$fail = @($Results | Where-Object { $_.status -eq 'FAIL' }).Count
$overall = 'PASS'; if ($warn) { $overall = 'WARN' }; if ($fail) { $overall = 'FAIL' }
$elapsed = [int]((Get-Date) - $Started).TotalMilliseconds

$report = [ordered]@{
    tool       = "PC Manager self-test"
    version    = 1
    generated  = (Get-Date).ToString('s')
    computer   = $env:COMPUTERNAME
    user       = $env:USERNAME
    server     = $Base
    serverUp   = [bool]$serverUp
    overall    = $overall
    summary    = [ordered]@{ pass = $pass; warn = $warn; fail = $fail; total = $Results.Count; elapsedMs = $elapsed }
    results    = @($Results)
}
try {
    [IO.File]::WriteAllText($ResultPath, ($report | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
} catch { if (-not $Quiet) { Write-Host "Could not write $ResultPath : $($_.Exception.Message)" -ForegroundColor Red } }

$color = 'Green'; if ($warn) { $color = 'Yellow' }; if ($fail) { $color = 'Red' }
if ($Quiet) {
    Write-Host ("PC Manager self-test: {0}  PASS={1} WARN={2} FAIL={3}" -f $overall, $pass, $warn, $fail) -ForegroundColor $color
} else {
    Write-Host ''
    Write-Host '== Summary ==' -ForegroundColor Cyan
    Write-Host ("  PASS {0}" -f $pass) -ForegroundColor Green
    Write-Host ("  WARN {0}" -f $warn) -ForegroundColor Yellow
    Write-Host ("  FAIL {0}" -f $fail) -ForegroundColor Red
    if ($fail) { $Results | Where-Object { $_.status -eq 'FAIL' } | ForEach-Object { Write-Host ("    - {0}: {1} {2}" -f $_.category, $_.name, $_.detail) -ForegroundColor Red } }
    Write-Host ("  Overall: {0}   ({1} ms)   JSON: {2}" -f $overall, $elapsed, $ResultPath) -ForegroundColor $color
}
if ($fail) { exit 1 } else { exit 0 }
