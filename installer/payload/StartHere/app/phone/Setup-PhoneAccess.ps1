# Setup-PhoneAccess.ps1 - ONE elevated script for the PC Manager phone companion (Hari clicks Yes once).
#  - URL ACL so the normal user may listen on port 48778 (the server itself never runs elevated).
#  - Firewall rule "PC Manager Phone": inbound TCP 48778, Private profile ONLY, RemoteAddress LocalSubnet, any program.
#  - Backs up the URL ACL list and the firewall rules first. Never changes the network profile.
# Undo: netsh http delete urlacl url=http://+:48778/  and  Remove-NetFirewallRule -Name PCManagerPhone
param([string]$User = "$env:USERDOMAIN\$env:USERNAME", [string]$ResultPath = (Join-Path $PSScriptRoot 'setup-result.json'))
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

    & netsh.exe http delete urlacl url=http://+:48778/ 2>&1 | Out-Null
    $o = & netsh.exe http add urlacl url=http://+:48778/ "user=$User" listen=yes 2>&1
    if ($LASTEXITCODE -ne 0) { throw "urlacl failed: $o" }
    $res.steps += "urlacl http://+:48778/ for $User"

    Get-NetFirewallRule -Name 'PCManagerPhone' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    Get-NetFirewallRule -DisplayName "PC Manager Phone" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule -Name 'PCManagerPhone' -DisplayName "PC Manager Phone" -Description 'Phone companion, home Wi-Fi only' `
        -Direction Inbound -Action Allow -Protocol TCP -LocalPort 48778 -Profile Private -RemoteAddress LocalSubnet | Out-Null
    $res.steps += 'firewall rule PCManagerPhone: inbound TCP 48778, Private, LocalSubnet'

    $res.networkProfiles = @(Get-NetConnectionProfile | ForEach-Object { "$($_.InterfaceAlias) ($($_.Name)) = $($_.NetworkCategory)" })
    if (Get-NetConnectionProfile | Where-Object { "$($_.NetworkCategory)" -eq 'Public' }) {
        $res.advice = 'The network is set to Public, so the phone cannot connect. Not changed here: set it to Private in Settings > Network and internet > (your connection) > Network profile type.'
    } else { $res.advice = 'Network is Private. Phone access will work once a phone is paired.' }
    $res.ok = $true
} catch { $res.error = $_.Exception.Message }
($res | ConvertTo-Json -Depth 4) | Set-Content -Path $ResultPath -Encoding UTF8
$res | ConvertTo-Json -Depth 4
