# Pair-Phone.ps1 - run by the user on the desktop (never elevated). Fully offline.
# 1. Makes a one-time pairing code (16 random bytes, valid 10 minutes) and stores only its SHA-256 hash in keys.json.
#    The phone swaps it for a long 32-byte key on first open; the long key lives only in the phone's browser storage.
# 2. Finds the PC's LAN IPv4 on the active Private adapter.
# 3. Builds http://<ip>:48778/?p=<code>
# 4. Draws the QR code offline (inline JS encoder) in a temporary page shown with Edge --app; deleted after 5 minutes.
# 5. Starts the PCManager-Phone task.
param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$KeysFile = Join-Path $Root 'keys.json'
$TaskName = 'PCManager-Phone'
$Port = 48778

function Get-Sha256Hex([string]$s) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($s)) | ForEach-Object { $_.ToString('x2') }) } finally { $sha.Dispose() }
}
function New-Token([int]$n) {
    $b = New-Object byte[] $n; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
    [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

# ---- 1. pairing code
$code = New-Token 16
$o = [ordered]@{ keys = @(); pairing = @() }
if (Test-Path $KeysFile) {
    try { $j = Get-Content $KeysFile -Raw | ConvertFrom-Json; if ($j.keys) { $o.keys = @($j.keys) }
          if ($j.pairing) { $o.pairing = @($j.pairing | Where-Object { [datetime]::Parse("$($_.expiresUtc)").ToUniversalTime() -gt [datetime]::UtcNow }) } } catch {}
}
$o.pairing = @($o.pairing) + [ordered]@{ hash = (Get-Sha256Hex $code); expiresUtc = [datetime]::UtcNow.AddMinutes(10).ToString('o') }
function Save-PhoneKeysAtomic([string]$path, [string]$text) { $tmp = "$path.tmp-$PID"; [IO.File]::WriteAllText($tmp, $text, (New-Object Text.UTF8Encoding($true))); if ([IO.File]::Exists($path)) { [IO.File]::Replace($tmp, $path, [NullString]::Value) } else { [IO.File]::Move($tmp, $path) } }   # atomic: temp file + replace
Save-PhoneKeysAtomic $KeysFile (($o | ConvertTo-Json -Depth 4) | Out-String)

# ---- 2. LAN IPv4 on the Private adapter
$warn = ''
$profiles = @(Get-NetConnectionProfile)
$priv = $profiles | Where-Object { "$($_.NetworkCategory)" -in @('Private', 'DomainAuthenticated') } | Select-Object -First 1
$use = if ($priv) { $priv } else { $profiles | Select-Object -First 1 }
if (-not $priv -or ($profiles | Where-Object { "$($_.NetworkCategory)" -eq 'Public' })) {
    $warn = 'This PC network is set to Public, so the phone will not connect yet. Set it to Private in Settings > Network and internet, then run Pair phone again.'
}
. (Join-Path $PSScriptRoot 'PhoneBind.ps1')
$SettingsPath = Join-Path (Split-Path $PSScriptRoot -Parent) "settings.json"
$lanOn = Test-PhoneLanOn $SettingsPath
$sel = Select-PhoneBindAddress (Get-PhoneLocalAddress) $lanOn
$bind = @($sel | Where-Object { $_ -ne '127.0.0.1' })
$ip = $null; $scheme = 'https'; $hostName = $null; $port2 = 8443
# Tailscale first, over HTTPS through `tailscale serve` (tailnet members only, proxies to 127.0.0.1)
$ts = Get-Command tailscale.exe -ErrorAction SilentlyContinue
if ($ts) {
    try { $st = (& $ts.Source status --json 2>$null | ConvertFrom-Json); $hostName = ([string]$st.Self.DNSName).TrimEnd('.') } catch { }
    if ($hostName) { & $ts.Source @(Get-TailscaleServeArgs $Port $port2) 2>&1 | Out-Null; if ($LASTEXITCODE -ne 0) { $hostName = $null } }
}
if (-not $hostName -and $lanOn) { $ip = $bind | Select-Object -First 1; $scheme = 'http'; $warn = (Get-PhoneLanWarning) }   # LAN only when the LAN switch is on: plain HTTP, warned
if (-not $hostName -and -not $ip) { throw 'Tailscale is not ready on this PC (install it, sign in on the PC and the phone, and turn on HTTPS certificates in the Tailscale admin console), or turn on the LAN switch in Settings for home Wi-Fi only.' }
if ($hostName) { $warn = '' }          # the Private-network warning only matters for LAN pairing
# ---- 3. URL
$url = $(if ($hostName) { "https://${hostName}:$port2/?p=$code" } else { "http://${ip}:$Port/?p=$code" })

# ---- 4. QR page (offline, self-contained)
$qrJs = @'
// Minimal QR encoder: byte mode, error correction M, versions 1 to 6 (up to 106 bytes). Based on the public QR spec.
function qrMake(text){
  var data=[];var s=unescape(encodeURIComponent(text));for(var i=0;i<s.length;i++)data.push(s.charCodeAt(i));
  var T=[null,[26,10,1],[44,16,1],[70,26,1],[100,18,2],[134,24,2],[172,16,4]]; // total codewords, ec per block, blocks
  var AL=[null,[],[6,18],[6,22],[6,26],[6,30],[6,34]];
  var ver=0;for(var v=1;v<=6;v++){var t=T[v];if(t[0]-t[1]*t[2]-2>=data.length){ver=v;break}}
  if(!ver)throw new Error('too long');
  var tot=T[ver][0],ecl=T[ver][1],nb=T[ver][2],dcw=tot-ecl*nb,size=ver*4+17;
  var bits=[];function put(val,len){for(var i=len-1;i>=0;i--)bits.push((val>>>i)&1)}
  put(4,4);put(data.length,8);data.forEach(function(b){put(b,8)});
  put(0,Math.min(4,dcw*8-bits.length));while(bits.length%8)bits.push(0);
  var cw=[];for(var i=0;i<bits.length;i+=8){var b=0;for(var j=0;j<8;j++)b=(b<<1)|bits[i+j];cw.push(b)}
  for(var p=0;cw.length<dcw;p++)cw.push(p%2?0x11:0xEC);
  function mul(x,y){var z=0;for(var i=7;i>=0;i--){z=(z<<1)^((z>>>7)*0x11D);z^=((y>>>i)&1)*x}return z&255}
  var div=[];for(var i=0;i<ecl-1;i++)div.push(0);div.push(1);var root=1;
  for(var i=0;i<ecl;i++){for(var j=0;j<div.length;j++){div[j]=mul(div[j],root);if(j+1<div.length)div[j]^=div[j+1]}root=mul(root,2)}
  function rem(d){var r=div.map(function(){return 0});d.forEach(function(b){var f=b^r.shift();r.push(0);for(var i=0;i<r.length;i++)r[i]^=mul(div[i],f)});return r}
  var bl=dcw/nb,blocks=[],ecs=[];for(var i=0;i<nb;i++){var d=cw.slice(i*bl,(i+1)*bl);blocks.push(d);ecs.push(rem(d))}
  var fin=[];for(var i=0;i<bl;i++)for(var j=0;j<nb;j++)fin.push(blocks[j][i]);
  for(var i=0;i<ecl;i++)for(var j=0;j<nb;j++)fin.push(ecs[j][i]);
  var M=[],F=[];for(var y=0;y<size;y++){M.push([]);F.push([]);for(var x=0;x<size;x++){M[y].push(false);F[y].push(false)}}
  function set(x,y,d){M[y][x]=d;F[y][x]=true}
  for(var i=0;i<size;i++){set(6,i,i%2==0);set(i,6,i%2==0)}
  function finder(cx,cy){for(var dy=-4;dy<=4;dy++)for(var dx=-4;dx<=4;dx++){var d=Math.max(Math.abs(dx),Math.abs(dy)),x=cx+dx,y=cy+dy;if(x>=0&&x<size&&y>=0&&y<size)set(x,y,d!=2&&d!=4)}}
  finder(3,3);finder(size-4,3);finder(3,size-4);
  var al=AL[ver],na=al.length;
  for(var i=0;i<na;i++)for(var j=0;j<na;j++){if((i==0&&j==0)||(i==0&&j==na-1)||(i==na-1&&j==0))continue;
    for(var dy=-2;dy<=2;dy++)for(var dx=-2;dx<=2;dx++)set(al[i]+dx,al[j]+dy,Math.max(Math.abs(dx),Math.abs(dy))!=1)}
  function fmt(mask){var d=(0<<3)|mask,r=d;for(var i=0;i<10;i++)r=(r<<1)^((r>>>9)*0x537);var b=((d<<10)|r)^0x5412;
    function g(i){return ((b>>>i)&1)!=0}
    for(var i=0;i<=5;i++)set(8,i,g(i));set(8,7,g(6));set(8,8,g(7));set(7,8,g(8));
    for(var i=9;i<15;i++)set(14-i,8,g(i));
    for(var i=0;i<8;i++)set(size-1-i,8,g(i));
    for(var i=8;i<15;i++)set(8,size-15+i,g(i));
    set(8,size-8,true)}
  fmt(0);
  var k=0;for(var right=size-1;right>=1;right-=2){if(right==6)right=5;
    for(var vert=0;vert<size;vert++)for(var j=0;j<2;j++){var x=right-j,up=((right+1)&2)==0,y=up?size-1-vert:vert;
      if(!F[y][x]&&k<fin.length*8){M[y][x]=((fin[k>>>3]>>>(7-(k&7)))&1)!=0;k++}}}
  function maskF(m,x,y){switch(m){case 0:return (x+y)%2==0;case 1:return y%2==0;case 2:return x%3==0;case 3:return (x+y)%3==0;
    case 4:return (Math.floor(x/3)+Math.floor(y/2))%2==0;case 5:return x*y%2+x*y%3==0;case 6:return (x*y%2+x*y%3)%2==0;default:return ((x+y)%2+x*y%3)%2==0}}
  function apply(m){for(var y=0;y<size;y++)for(var x=0;x<size;x++)if(!F[y][x]&&maskF(m,x,y))M[y][x]=!M[y][x]}
  function penalty(){var p=0,dark=0;
    for(var y=0;y<size;y++){var run=1;for(var x=1;x<size;x++){if(M[y][x]==M[y][x-1]){run++;if(run==5)p+=3;else if(run>5)p++}else run=1}}
    for(var x=0;x<size;x++){var run=1;for(var y=1;y<size;y++){if(M[y][x]==M[y-1][x]){run++;if(run==5)p+=3;else if(run>5)p++}else run=1}}
    for(var y=0;y<size-1;y++)for(var x=0;x<size-1;x++){var c=M[y][x];if(c==M[y][x+1]&&c==M[y+1][x]&&c==M[y+1][x+1])p+=3}
    for(var y=0;y<size;y++)for(var x=0;x<size;x++)if(M[y][x])dark++;
    p+=Math.floor(Math.abs(dark*20-size*size*10)/(size*size))*10;return p}
  var best=0,bp=1e9;for(var m=0;m<8;m++){apply(m);fmt(m);var pp=penalty();if(pp<bp){bp=pp;best=m}apply(m)}
  apply(best);fmt(best);return M;
}
function qrDraw(canvas,M){var n=M.length,q=4,s=Math.floor(320/(n+2*q));canvas.width=canvas.height=(n+2*q)*s;var c=canvas.getContext('2d');
  c.fillStyle='#fff';c.fillRect(0,0,canvas.width,canvas.height);c.fillStyle='#000';
  for(var y=0;y<n;y++)for(var x=0;x<n;x++)if(M[y][x])c.fillRect((x+q)*s,(y+q)*s,s,s)}
'@
$warnHtml = if ($warn) { "<p class='w'>$warn</p>" } else { '' }
$html = @"
<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>Pair your phone</title>
<style>body{margin:0;background:#0b0f17;color:#e6edf3;font:16px/1.5 'Segoe UI',system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;padding:24px;text-align:center}
h1{font-size:22px;margin:4px 0 14px}canvas{border-radius:12px;background:#fff}ol{text-align:left;max-width:380px;color:#c9d4e0}.m{color:#8b98a9;font-size:13px}.w{color:#f0b429;max-width:400px}b{color:#6cc4ff}</style></head>
<body><h1>Pair your phone</h1><canvas id="c"></canvas>$warnHtml
<ol><li>iPhone on the same Wi-Fi as this PC.</li><li>Open the <b>Camera</b> app and point it at the code.</li><li>Tap the banner to open it in <b>Safari</b>.</li><li>Tap <b>Share</b> &gt; <b>Add to Home Screen</b> so it works like an app.</li></ol>
<p class="m">Not connecting? Same Wi-Fi, this PC's network set to Private, PC switched on. Android: scan with the camera, open in Chrome, menu &gt; Add to Home screen.</p>
<p class="m">Home Wi-Fi only. The code works once and expires in 10 minutes. This window can be closed after scanning.</p>
<script>$qrJs
qrDraw(document.getElementById('c'),qrMake(atob('$([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($url)))')));</script></body></html>
"@
$tmpDir = Join-Path $env:TEMP ('PCManager-Pair-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null
$page = Join-Path $tmpDir 'pair.html'
[IO.File]::WriteAllText($page, $html, (New-Object Text.UTF8Encoding $false))
if (-not $NoBrowser) {
    $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
    $uri = ([Uri]$page).AbsoluteUri
    # separate profile folder: keeps the code out of the normal Edge history and lets the window be closed on its own
    Start-Process -FilePath $edge -ArgumentList @("--app=$uri", "--user-data-dir=`"$tmpDir\edge`"", '--no-first-run', '--window-size=460,720')
}
# delete the page (and its Edge profile) after 5 minutes
$cleanup = "Start-Sleep 300; Get-CimInstance Win32_Process -Filter `"Name='msedge.exe'`" | Where-Object { `$_.CommandLine -like '*$tmpDir*' } | ForEach-Object { Stop-Process -Id `$_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep 3; Remove-Item -LiteralPath '$tmpDir' -Recurse -Force -ErrorAction SilentlyContinue"
Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @('-NoProfile', '-Command', $cleanup)

# ---- 5. task: per-user, hidden, never elevated, NO trigger: it starts only when the user pairs (nothing runs at sign-in)
$t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
# an older install registered this task with a sign-in trigger: remove it so it is re-created without one
if ($t -and @($t.Triggers).Count -gt 0) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false; $t = $null }
if (-not $t) {
    $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $Root 'phone-server.ps1') + '"') -WorkingDirectory $Root
    $pr  = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
    $set = New-ScheduledTaskSettingsSet -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $TaskName -Action $act -Principal $pr -Settings $set -Description "PC Manager phone companion (home Wi-Fi only)" | Out-Null
}
Enable-ScheduledTask -TaskName $TaskName | Out-Null
Start-ScheduledTask -TaskName $TaskName
[ordered]@{ ok = $true; ip = $ip; port = $Port; page = $page; warning = $warn } | ConvertTo-Json -Compress
