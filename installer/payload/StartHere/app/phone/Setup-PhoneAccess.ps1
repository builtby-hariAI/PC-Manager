# Setup-PhoneAccess.ps1 - ONE elevated script for the PC Manager phone companion (Hari clicks Yes once).
#  - URL ACLs so the normal user may listen on port 48778 on ONLY the addresses the server binds (see PhoneBind.ps1):
#    127.0.0.1, this PC's Tailscale address, and the private LAN addresses only with -Lan. Never http://+: (all interfaces).
#  - Firewall: Tailscale rule "PC Manager Phone (Tailscale)": inbound TCP 48778 from 100.64.0.0/10 on the Tailscale adapter;
#    with -Lan also "PC Manager Phone": Private profile, RemoteAddress LocalSubnet. Without -Lan no LAN rule exists.
#  - Backs up the URL ACL list and the firewall rules first. Never changes the network profile.
# Undo (admin): netsh http delete urlacl url=http://<address>:48778/ for each address, and Remove-NetFirewallRule -Name PCManagerPhone,PCManagerPhoneTailscale
param([string]$User = "$env:USERDOMAIN\$env:USERNAME", [switch]$Lan, [string]$ResultPath = (Join-Path $PSScriptRoot 'setup-result.json'))
$ErrorActionPreference = 'Stop'
$bk = Join-Path (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))) 'Developer - Hari\Changelog\Reg-Backups'   # phone -> app -> Start Here -> Developer
$ts = Get-Date -Format 'yyyyMMdd_HHmmss'
$res = [ordered]@{ ok = $false; time = (Get-Date).ToString('s'); user = $User; steps = @(); networkProfiles = @(); advice = '' }
try {
    $isAdmin = (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $isAdmin) { throw 'Please run this as administrator (click Yes).' }
    New-Item -ItemType Directory -Force -Path $bk | Out-Null
    $f1 = Join-Path $bk "phone-$ts-urlacl.txt"; & netsh.exe http show urlacl | Out-File $f1 -Encoding UTF8
    $f2 = Join-Path $bk "phone-$ts-firewall-rules.txt"; & netsh.exe advfirewall firewall show rule name=all | Out-File $f2 -Encoding UTF8
    $f3 = Join-Path $bk "phone-$ts-firewall.wfw"; & netsh.exe advfirewall export "$f3" | Out-Null
    $res.steps += "backup: $f1", "backup: $f2", "backup: $f3"

    . (Join-Path $PSScriptRoot 'PhoneBind.ps1')
    $addrs = Select-PhoneBindAddress (Get-PhoneLocalAddress) ([bool]$Lan)
    & netsh.exe http delete urlacl url=http://+:48778/ 2>&1 | Out-Null    # the old all-interfaces reservation
    foreach ($a in $addrs) {
        & netsh.exe http delete urlacl "url=http://${a}:48778/" 2>&1 | Out-Null
        $o = & netsh.exe http add urlacl "url=http://${a}:48778/" "user=$User" listen=yes 2>&1
        if ($LASTEXITCODE -ne 0) { throw "urlacl for $a failed: $o" }
        $res.steps += "urlacl http://${a}:48778/ for $User"
    }
    Get-NetFirewallRule -Name 'PCManagerPhone', 'PCManagerPhoneTailscale' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    Get-NetFirewallRule -DisplayName 'PC Manager Phone*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    if ($addrs | Where-Object { Test-TailscaleIp $_ }) {
        New-NetFirewallRule -Name 'PCManagerPhoneTailscale' -DisplayName 'PC Manager Phone (Tailscale)' -Description 'Phone companion over Tailscale only' `
            -Direction Inbound -Action Allow -Protocol TCP -LocalPort 48778 -InterfaceAlias 'Tailscale' -RemoteAddress '100.64.0.0/10' | Out-Null
        $res.steps += 'firewall rule PCManagerPhoneTailscale: inbound TCP 48778 from 100.64.0.0/10 on the Tailscale adapter'
    } else { $res.steps += 'Tailscale not detected: only 127.0.0.1 is reserved (install and sign in to Tailscale, then run this again)' }
    if ($Lan) {
        New-NetFirewallRule -Name 'PCManagerPhone' -DisplayName 'PC Manager Phone' -Description 'Phone companion, home Wi-Fi only (LAN switch on)' `
            -Direction Inbound -Action Allow -Protocol TCP -LocalPort 48778 -Profile Private -RemoteAddress LocalSubnet | Out-Null
        $res.steps += 'firewall rule PCManagerPhone: inbound TCP 48778, Private, LocalSubnet (LAN switch is on)'
    }

    $res.networkProfiles = @(Get-NetConnectionProfile | ForEach-Object { "$($_.InterfaceAlias) ($($_.Name)) = $($_.NetworkCategory)" })
    if (Get-NetConnectionProfile | Where-Object { "$($_.NetworkCategory)" -eq 'Public' }) {
        $res.advice = 'The network is set to Public, so the phone cannot connect. Not changed here: set it to Private in Settings > Network and internet > (your connection) > Network profile type.'
    } else { $res.advice = 'Network is Private. Phone access will work once a phone is paired.' }
    $res.ok = $true
} catch { $res.error = $_.Exception.Message }
($res | ConvertTo-Json -Depth 4) | Set-Content -Path $ResultPath -Encoding UTF8
$res | ConvertTo-Json -Depth 4
