# PhoneBind.ps1 - which addresses the phone companion may listen on. Dot-sourced by phone-server.ps1, Setup-PhoneAccess.ps1,
# Pair-Phone.ps1 and the self-test. The server NEVER binds all interfaces (no http://+: and no 0.0.0.0).
#   always            127.0.0.1
#   Tailscale         NOT bound directly any more (plain HTTP). Phones reach the server through `tailscale serve` (HTTPS, tailnet only), which
#                     proxies to 127.0.0.1: see Get-TailscaleServeArgs. Requests then arrive from loopback with a Tailscale-User-Login header.
#   LAN               the PC's private LAN addresses (10/8, 172.16/12, 192.168/16) ONLY when the LAN switch is on
#                     (settings.json ui 'phone.lan' = true; off by default)
# Select-PhoneBindAddress is pure (takes the address list as a parameter) so it can be tested without a network.

function Test-TailscaleIp([string]$ip) {
    $b = $null; try { $b = ([Net.IPAddress]::Parse($ip)).GetAddressBytes() } catch { return $false }
    return ($b.Length -eq 4 -and $b[0] -eq 100 -and $b[1] -ge 64 -and $b[1] -le 127)
}
function Test-PrivateLanIp([string]$ip) {
    $b = $null; try { $b = ([Net.IPAddress]::Parse($ip)).GetAddressBytes() } catch { return $false }
    return ($b.Length -eq 4) -and (($b[0] -eq 10) -or ($b[0] -eq 192 -and $b[1] -eq 168) -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31))
}
# $Addresses: IPv4 strings of this PC's interfaces that are up. Returns the list to bind, loopback first, no duplicates.
function Select-PhoneBindAddress([string[]]$Addresses, [bool]$Lan) {
    $out = New-Object Collections.Generic.List[string]
    $out.Add('127.0.0.1')
    foreach ($a in @($Addresses)) {
        if (-not $a) { continue }
        if ($Lan -and (Test-PrivateLanIp $a)) { if (-not $out.Contains($a)) { $out.Add($a) } }   # plain-HTTP LAN: only with the LAN switch
    }
    return , @($out)
}
function Get-PhoneLocalAddress {
    $l = @()
    try {
        foreach ($n in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
            if ($n.OperationalStatus -ne 'Up' -or $n.NetworkInterfaceType -eq 'Loopback') { continue }
            foreach ($u in $n.GetIPProperties().UnicastAddresses) { if ($u.Address.AddressFamily -eq 'InterNetwork') { $l += $u.Address.IPAddressToString } }
        }
    } catch { }
    return $l
}
function Test-PhoneLanOn([string]$SettingsFile) {
    try { $s = Get-Content -LiteralPath $SettingsFile -Raw -Encoding UTF8 | ConvertFrom-Json; return ($s.ui.'phone.lan' -eq $true) } catch { return $false }
}
function Get-PhoneBindPrefix([int]$Port, [string]$SettingsFile, [string[]]$Addresses = $null) {
    if ($null -eq $Addresses) { $Addresses = Get-PhoneLocalAddress }
    $sel = Select-PhoneBindAddress $Addresses (Test-PhoneLanOn $SettingsFile)
    return @(foreach ($a in $sel) { "http://${a}:$Port/" })
}

# The ONLY supported remote path: HTTPS from Tailscale to 127.0.0.1 (tailnet members only, never Funnel / the public internet).
function Get-TailscaleServeArgs([int]$Port = 48778, [int]$HttpsPort = 8443) { return @('serve', '--bg', "--https=$HttpsPort", "http://127.0.0.1:$Port") }
function Get-PhoneLanWarning { return 'LAN mode is ON: the phone page is served over plain HTTP on your home network, so anyone on that Wi-Fi can watch the traffic. Use it on a network you trust, or turn it off and use Tailscale (HTTPS).' }
