<#
  PC Manager - installed games scanner.  READ-ONLY: it only reads launcher manifests,
  the registry and folder sizes, and writes one file (games.json). No network, no downloads.

  Output: <Developer>\Start Here\app\games.json  (override with -Out)
  {
    version: 1, scannedAt: ISO, user, artDir,
    games: [ { name, launcher, launcherName, id, installPath, drive, sizeBytes, sizeSource,
               launch: { kind:'uri', uri } | { kind:'exe', exe, args } | null,
               launchUri, cover, coverFile } ],
    drives: [ { letter, label, totalBytes, freeBytes, usedBytes, games, gameBytes } ],
    warnings: [ ... ]
  }
  The server maps POST /api/action {id:'launch-game', game:<index>} to games[index].launch.
#>
[CmdletBinding()]
param(
  [string]$Out = (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'Start Here\app\games.json'),
  [string]$ArtDir = "$env:USERPROFILE\Pictures\Wallpapers\game-art",
  [int]$FolderSizeSeconds = 20
)
$ErrorActionPreference = 'Continue'
Set-StrictMode -Off

$games    = New-Object System.Collections.ArrayList
$warnings = New-Object System.Collections.ArrayList
$seen     = @{}
$pf86 = ${env:ProgramFiles(x86)}; if (-not $pf86) { $pf86 = 'C:\Program Files (x86)' }
$pf   = $env:ProgramFiles;        if (-not $pf)   { $pf = 'C:\Program Files' }
$DD = $null; try { $DD = Get-Volume -ErrorAction Stop | Where-Object { $_.DriveType -eq 'Fixed' -and $_.DriveLetter -and $_.FileSystemLabel -in 'Data', 'Gaming' } | Select-Object -First 1 -ExpandProperty DriveLetter } catch { }
if (-not $DD) { foreach ($c in 'G', 'D') { if ((Test-Path -LiteralPath "$($c):\AI") -or (Test-Path -LiteralPath "$($c):\Riot Games")) { $DD = $c; break } } }
if (-not $DD) { $DD = 'G' }; $DD = "$($DD):".ToUpper()   # data drive (label Data, was Gaming on {{GAMES_DRIVE}}): {{GAMES_DRIVE}} before the move, D: after

function Warn($m) { [void]$warnings.Add([string]$m) }

function Get-FolderBytes([string]$path) {
  # Quick, bounded folder size. Returns $null if the folder is missing or the walk times out.
  if (-not $path -or -not (Test-Path -LiteralPath $path -PathType Container)) { return $null }
  $sw = [Diagnostics.Stopwatch]::StartNew(); $total = [int64]0
  $stack = New-Object System.Collections.Stack; $stack.Push((New-Object IO.DirectoryInfo $path))
  while ($stack.Count) {
    if ($sw.Elapsed.TotalSeconds -gt $FolderSizeSeconds) { return $null }
    $d = $stack.Pop()
    try { foreach ($f in $d.EnumerateFiles()) { $total += $f.Length } } catch {}
    try { foreach ($s in $d.EnumerateDirectories()) { if (-not ($s.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $stack.Push($s) } } } catch {}
  }
  return $total
}

function Norm([string]$s) { if (-not $s) { return '' }; return (($s.ToLowerInvariant()) -replace '[^a-z0-9]+', ' ').Trim() }

# ---------- cover art (local files only) ----------
$art = @()
if (Test-Path -LiteralPath $ArtDir) {
  $art = @(Get-ChildItem -LiteralPath $ArtDir -File -Include *.jpg, *.jpeg, *.png, *.webp -Recurse:$false -ErrorAction SilentlyContinue)
  if (-not $art.Count) { $art = @(Get-ChildItem -LiteralPath $ArtDir -File -ErrorAction SilentlyContinue | Where-Object { $_.Extension -match '^\.(jpe?g|png|webp)$' }) }
}
# Names from other launchers that should reuse a Steam-named art file.
$artAlias = @{
  'overwatch' = 'overwatch 2'; 'overwatch 2' = 'overwatch 2'
  'grand theft auto v' = 'gta v'; 'grand theft auto v enhanced' = 'gta v'; 'gtav' = 'gta v'; 'gta 5' = 'gta v'
  'tom clancy s rainbow six siege' = 'rainbow six siege'; 'rainbow six siege x' = 'rainbow six siege'; 'r6 siege' = 'rainbow six siege'
  'call of duty' = 'call of duty'; 'call of duty hq' = 'call of duty'
}
function Find-Cover([string]$appid, [string]$name) {
  if (-not $art.Count) { return $null }
  $pick = {
    param($list)
    $two = @($list | Where-Object { $_.BaseName -match '2x$' })
    if ($two.Count) { return $two[0] }; return @($list)[0]
  }
  if ($appid) {
    $m = @($art | Where-Object { $_.BaseName -like "$appid-*" })
    if ($m.Count) { return (& $pick $m) }
  }
  $n = Norm $name; if (-not $n) { return $null }
  if ($artAlias.ContainsKey($n)) { $n = $artAlias[$n] }
  $m = @($art | Where-Object {
    $slug = Norm (($_.BaseName -replace '^\d+-', '') -replace '-cap(2x)?$', '')
    $slug -eq $n -or ($n.Length -ge 5 -and $slug.StartsWith($n)) -or ($slug.Length -ge 5 -and $n.StartsWith($slug))
  })
  if ($m.Count) { return (& $pick $m) }
  return $null
}


function Add-Game([hashtable]$g) {
  if (-not $g.name -or -not $g.installPath) { return }
  $key = ($g.launcher + '|' + $g.installPath).ToLowerInvariant().TrimEnd('\', '/')
  if ($seen.ContainsKey($key)) { return }; $seen[$key] = 1
  $g.installPath = ($g.installPath -replace '/', '\').TrimEnd('\')
  $g.drive = if ($g.installPath -match '^([A-Za-z]):') { $Matches[1].ToUpper() + ':' } else { '' }
  if ($null -eq $g.sizeBytes -or $g.sizeBytes -le 0) {
    $b = Get-FolderBytes $g.installPath
    if ($null -ne $b) { $g.sizeBytes = $b; $g.sizeSource = 'folder' } else { $g.sizeBytes = $null; $g.sizeSource = 'unknown' }
  } elseif (-not $g.sizeSource) { $g.sizeSource = 'manifest' }
  $c = Find-Cover $g.appid $g.name
  $g.cover = if ($c) { $c.FullName } else { $null }
  $g.coverFile = if ($c) { $c.Name } else { $null }
  $g.launchUri = if ($g.launch -and $g.launch.kind -eq 'uri') { $g.launch.uri } else { $null }
  $o = [ordered]@{}
  foreach ($k in 'name', 'launcher', 'launcherName', 'id', 'appid', 'installPath', 'drive', 'sizeBytes', 'sizeSource', 'launch', 'launchUri', 'cover', 'coverFile') { $o[$k] = $g[$k] }   # no 'top' favourites list: the app shows launchers, not game titles
  [void]$games.Add($o)
}

# ---------- Steam ----------
function Read-Acf([string]$file) {
  $h = @{}
  try { foreach ($line in [IO.File]::ReadAllLines($file)) { if ($line -match '^\s*"(\w+)"\s+"(.*)"\s*$') { if (-not $h.ContainsKey($Matches[1])) { $h[$Matches[1]] = $Matches[2] -replace '\\\\', '\' } } } } catch {}
  return $h
}
try {
  $steamRoots = New-Object System.Collections.ArrayList
  $reg = $null
  foreach ($k in 'HKCU:\Software\Valve\Steam', 'HKLM:\SOFTWARE\WOW6432Node\Valve\Steam') {
    try { $p = (Get-ItemProperty -LiteralPath $k -ErrorAction Stop); if ($p.SteamPath) { $reg = $p.SteamPath }; if ($p.InstallPath) { $reg = $p.InstallPath } } catch {}
  }
  foreach ($r in @("$pf86\Steam", "$DD\Steam", 'C:\Games\Steam', "$DD\SteamLibrary", 'C:\SteamLibrary', $reg)) { if ($r) { [void]$steamRoots.Add(($r -replace '/', '\')) } }
  foreach ($r in @($steamRoots)) {
    foreach ($vdf in "$r\steamapps\libraryfolders.vdf", "$r\config\libraryfolders.vdf") {
      if (Test-Path -LiteralPath $vdf) {
        foreach ($line in [IO.File]::ReadAllLines($vdf)) {
          if ($line -match '^\s*"path"\s+"(.+)"\s*$') { [void]$steamRoots.Add(($Matches[1] -replace '\\\\', '\')) }
          elseif ($line -match '^\s*"\d+"\s+"([A-Za-z]:\\.+)"\s*$') { [void]$steamRoots.Add(($Matches[1] -replace '\\\\', '\')) }
        }
      }
    }
  }
  $libs = @($steamRoots | ForEach-Object { $_.TrimEnd('\') } | Sort-Object -Unique)
  $skip = @('228980', '250820', '1070560', '1391110', '1628350', '1493710', '2180100')  # redistributables, SteamVR, Proton/runtime
  foreach ($lib in $libs) {
    $sa = Join-Path $lib 'steamapps'
    if (-not (Test-Path -LiteralPath $sa)) { continue }
    foreach ($acf in Get-ChildItem -LiteralPath $sa -Filter 'appmanifest_*.acf' -File -ErrorAction SilentlyContinue) {
      $a = Read-Acf $acf.FullName
      if (-not $a.appid -or $skip -contains $a.appid) { continue }
      $path = Join-Path (Join-Path $sa 'common') $a.installdir
      $size = $null; if ($a.SizeOnDisk -match '^\d+$') { $size = [int64]$a.SizeOnDisk }
      Add-Game @{ name = $a.name; launcher = 'steam'; launcherName = 'Steam'; id = 'steam:' + $a.appid; appid = $a.appid
        installPath = $path; sizeBytes = $size; sizeSource = $(if ($size) { 'manifest' } else { $null })
        launch = [ordered]@{ kind = 'uri'; uri = 'steam://rungameid/' + $a.appid } }
    }
  }
} catch { Warn "Steam: $($_.Exception.Message)" }

# ---------- Epic ----------
try {
  $man = 'C:\ProgramData\Epic\EpicGamesLauncher\Data\Manifests'
  if (Test-Path -LiteralPath $man) {
    foreach ($f in Get-ChildItem -LiteralPath $man -Filter '*.item' -File -ErrorAction SilentlyContinue) {
      try {
        $j = [IO.File]::ReadAllText($f.FullName) | ConvertFrom-Json
        if ($j.bIsIncompleteInstall) { continue }
        if ($j.MainGameAppName -and $j.AppName -and $j.MainGameAppName -ne $j.AppName) { continue }  # DLC
        if (@($j.AppCategories) -contains 'plugins' -or @($j.AppCategories) -contains 'engines') { continue }
        $ids = $j.AppName
        if ($j.CatalogNamespace -and $j.CatalogItemId) { $ids = $j.CatalogNamespace + '%3A' + $j.CatalogItemId + '%3A' + $j.AppName }
        $size = $null; if ($j.InstallSize -gt 0) { $size = [int64]$j.InstallSize }
        Add-Game @{ name = $j.DisplayName; launcher = 'epic'; launcherName = 'Epic Games'; id = 'epic:' + $j.AppName
          installPath = $j.InstallLocation; sizeBytes = $size
          launch = [ordered]@{ kind = 'uri'; uri = 'com.epicgames.launcher://apps/' + $ids + '?action=launch&silent=true' } }
      } catch { Warn "Epic manifest $($f.Name): $($_.Exception.Message)" }
    }
  }
} catch { Warn "Epic: $($_.Exception.Message)" }

# ---------- Battle.net ----------
$bnetCode = @{ pro = 'Pro'; wow = 'WoW'; wow_classic = 'WoW'; hs_beta = 'WTCG'; heroes = 'Hero'; s2 = 'S2'; s1 = 'S1'; d3 = 'D3'; fenris = 'Fen'
  osi = 'OSI'; auks = 'Auks'; w3 = 'W3'; anbs = 'ANBS'; wlby = 'WLBY'; lazarus = 'LAZR'; viper = 'VIPR'; zeus = 'ZEUS'; fore = 'FORE'; spot = 'SPOT'; rtro = 'RTRO' }
$bnetByName = @{ 'overwatch' = @('Overwatch', 'pro'); 'overwatch 2' = @('Overwatch', 'pro'); 'world of warcraft' = @('World of Warcraft', 'wow'); 'hearthstone' = @('Hearthstone', 'hs_beta')
  'heroes of the storm' = @('Heroes of the Storm', 'heroes'); 'starcraft ii' = @('StarCraft II', 's2'); 'starcraft' = @('StarCraft', 's1'); 'diablo iii' = @('Diablo III', 'd3')
  'diablo iv' = @('Diablo IV', 'fenris'); 'diablo ii resurrected' = @('Diablo II: Resurrected', 'osi'); 'call of duty' = @('Call of Duty', 'auks')
  'warcraft iii' = @('Warcraft III', 'w3'); 'warcraft iii reforged' = @('Warcraft III: Reforged', 'w3'); 'diablo immortal' = @('Diablo Immortal', 'anbs') }
function Get-BnetProduct([string]$dir) {
  $bi = Join-Path $dir '.build.info'
  if (Test-Path -LiteralPath $bi) {
    try {
      $lines = [IO.File]::ReadAllLines($bi)
      if ($lines.Count -ge 2) {
        $cols = $lines[0].Split('|') | ForEach-Object { ($_ -split '!')[0].Trim().ToLowerInvariant() }
        $i = [array]::IndexOf([string[]]$cols, 'product')
        if ($i -ge 0) { $v = $lines[1].Split('|')[$i].Trim().ToLowerInvariant(); if ($v) { return $v } }
      }
    } catch {}
  }
  return $null
}
try {
  $cands = New-Object System.Collections.ArrayList
  # Install paths recorded by the Battle.net agent (protobuf, scraped for readable paths).
  $pdb = 'C:\ProgramData\Battle.net\Agent\product.db'
  if (Test-Path -LiteralPath $pdb) {
    try {
      $txt = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($pdb))
      foreach ($m in [regex]::Matches($txt, '[A-Za-z]:[/\\][\x20-\x7e]{1,200}')) {
        $p = $m.Value
        while ($p.Length -gt 3) { if (Test-Path -LiteralPath (Join-Path $p '.build.info')) { [void]$cands.Add($p); break }; $p = $p.Substring(0, $p.Length - 1) }
      }
    } catch { Warn "Battle.net product.db: $($_.Exception.Message)" }
  }
  foreach ($root in @($pf86, $pf, "$DD\Battle.net", 'C:\Games\Battle.net', "$DD\Games", 'C:\Games', "$DD\")) {
    if (-not (Test-Path -LiteralPath $root)) { continue }
    foreach ($d in Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue) {
      if ((Test-Path -LiteralPath (Join-Path $d.FullName '.build.info')) -or (Test-Path -LiteralPath (Join-Path $d.FullName '.product.db'))) { [void]$cands.Add($d.FullName) }
    }
  }
  foreach ($dir in @($cands | ForEach-Object { ($_ -replace '/', '\').TrimEnd('\') } | Sort-Object -Unique)) {
    $leaf = Split-Path $dir -Leaf
    if ($leaf -match '^(Battle\.net|Blizzard App)$') { continue }
    $prod = Get-BnetProduct $dir
    $nm = $leaf; $nn = Norm $leaf
    if ($bnetByName.ContainsKey($nn)) { $nm = $bnetByName[$nn][0]; if (-not $prod) { $prod = $bnetByName[$nn][1] } }
    if ($prod -eq 'pro') { $nm = 'Overwatch' }
    $code = $null; if ($prod -and $bnetCode.ContainsKey($prod)) { $code = $bnetCode[$prod] }
    Add-Game @{ name = $nm; launcher = 'battlenet'; launcherName = 'Battle.net'; id = 'battlenet:' + $(if ($prod) { $prod } else { $nn -replace ' ', '-' })
      installPath = $dir; launch = $(if ($code) { [ordered]@{ kind = 'uri'; uri = 'battlenet://' + $code } } else { $null }) }
  }
} catch { Warn "Battle.net: $($_.Exception.Message)" }

# ---------- Riot ----------
try {
  $rcs = $null
  $rci = 'C:\ProgramData\Riot Games\RiotClientInstalls.json'
  if (Test-Path -LiteralPath $rci) {
    try { $j = [IO.File]::ReadAllText($rci) | ConvertFrom-Json; foreach ($c in $j.rc_live, $j.rc_default, $j.rc_beta) { if ($c -and (Test-Path -LiteralPath $c)) { $rcs = $c -replace '/', '\'; break } } } catch {}
  }
  foreach ($c in 'C:\Riot Games\Riot Client\RiotClientServices.exe', "$DD\Riot Games\Riot Client\RiotClientServices.exe", 'C:\Games\Riot Games\Riot Client\RiotClientServices.exe') { if (-not $rcs -and (Test-Path -LiteralPath $c)) { $rcs = $c } }
  $riotNames = @{ valorant = 'VALORANT'; league_of_legends = 'League of Legends'; bacon = 'Legends of Runeterra'; lion = '2XKO' }
  $riotFound = @{}
  $meta = 'C:\ProgramData\Riot Games\Metadata'
  if (Test-Path -LiteralPath $meta) {
    foreach ($y in Get-ChildItem -LiteralPath $meta -Recurse -Filter '*.product_settings.yaml' -File -ErrorAction SilentlyContinue) {
      $base = $y.Name -replace '\.product_settings\.yaml$', ''
      $prod = ($base -split '\.')[0]; $line = ($base -split '\.')[1]; if (-not $line) { $line = 'live' }
      if ($prod -eq 'riot_client') { continue }
      $txt = [IO.File]::ReadAllText($y.FullName)
      $path = $null
      if ($txt -match '(?m)^\s*product_install_full_path:\s*"?([^"\r\n]+)"?') { $path = $Matches[1].Trim() }
      if (-not $path -or -not (Test-Path -LiteralPath $path)) { continue }
      $riotFound[$prod] = 1
      $nm = if ($riotNames.ContainsKey($prod)) { $riotNames[$prod] } else { (Get-Culture).TextInfo.ToTitleCase(($prod -replace '_', ' ')) }
      Add-Game @{ name = $nm; launcher = 'riot'; launcherName = 'Riot'; id = "riot:$prod.$line"; installPath = $path
        launch = $(if ($rcs) { [ordered]@{ kind = 'exe'; exe = $rcs; args = "--launch-product=$prod --launch-patchline=$line" } } else { $null }) }
    }
  }
  # Fallback: Riot Games folders without metadata.
  foreach ($root in 'C:\Riot Games', "$DD\Riot Games", 'C:\Games\Riot Games') {
    foreach ($pair in @(@('VALORANT', 'valorant'), @('League of Legends', 'league_of_legends'), @('LoR', 'bacon'))) {
      $p = Join-Path $root $pair[0]
      if ((Test-Path -LiteralPath $p) -and -not $riotFound.ContainsKey($pair[1])) {
        $riotFound[$pair[1]] = 1
        Add-Game @{ name = $riotNames[$pair[1]]; launcher = 'riot'; launcherName = 'Riot'; id = 'riot:' + $pair[1] + '.live'; installPath = $p
          launch = $(if ($rcs) { [ordered]@{ kind = 'exe'; exe = $rcs; args = '--launch-product=' + $pair[1] + ' --launch-patchline=live' } } else { $null }) }
      }
    }
  }
} catch { Warn "Riot: $($_.Exception.Message)" }

# ---------- Rockstar ----------
try {
  $k = 'HKLM:\SOFTWARE\WOW6432Node\Rockstar Games'
  if (Test-Path $k) {
    foreach ($sub in Get-ChildItem $k -ErrorAction SilentlyContinue) {
      $p = Get-ItemProperty $sub.PSPath -ErrorAction SilentlyContinue
      $dir = $p.InstallFolder; if (-not $dir) { $dir = $p.InstallFolderSteam }; if (-not $dir) { $dir = $p.InstallFolderEpic }
      if (-not $dir -or -not (Test-Path -LiteralPath $dir) -or $sub.PSChildName -match 'Launcher|Social Club') { continue }
      if ($p.InstallFolderSteam -or $p.InstallFolderEpic) { if (-not $p.InstallFolder) { continue } }  # owned by Steam/Epic, already listed
      $play = @(Get-ChildItem -LiteralPath $dir -Filter 'Play*.exe' -File -ErrorAction SilentlyContinue)
      Add-Game @{ name = $sub.PSChildName; launcher = 'rockstar'; launcherName = 'Rockstar'; id = 'rockstar:' + ((Norm $sub.PSChildName) -replace ' ', '-'); installPath = $dir
        launch = $(if ($play.Count) { [ordered]@{ kind = 'exe'; exe = $play[0].FullName; args = '' } } else { $null }) }
    }
  }
} catch { Warn "Rockstar: $($_.Exception.Message)" }

# ---------- Ubisoft ----------
try {
  $k = 'HKLM:\SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs'
  if (Test-Path $k) {
    foreach ($sub in Get-ChildItem $k -ErrorAction SilentlyContinue) {
      $dir = (Get-ItemProperty $sub.PSPath -ErrorAction SilentlyContinue).InstallDir
      if (-not $dir -or -not (Test-Path -LiteralPath $dir)) { continue }
      $gid = $sub.PSChildName; $nm = Split-Path ($dir.TrimEnd('/', '\')) -Leaf
      Add-Game @{ name = $nm; launcher = 'ubisoft'; launcherName = 'Ubisoft'; id = "ubisoft:$gid"; installPath = $dir
        launch = [ordered]@{ kind = 'uri'; uri = "uplay://launch/$gid/0" } }
    }
  }
} catch { Warn "Ubisoft: $($_.Exception.Message)" }

# ---------- EA ----------
try {
  foreach ($k in 'HKLM:\SOFTWARE\WOW6432Node\EA Games', 'HKLM:\SOFTWARE\WOW6432Node\Electronic Arts', 'HKLM:\SOFTWARE\EA Games') {
    if (-not (Test-Path $k)) { continue }
    foreach ($sub in Get-ChildItem $k -ErrorAction SilentlyContinue) {
      if ($sub.PSChildName -match '^(EA Desktop|EA Core|Origin|EA app)$') { continue }
      $p = Get-ItemProperty $sub.PSPath -ErrorAction SilentlyContinue
      $dir = $p.'Install Dir'; if (-not $dir) { $dir = $p.InstallDir }
      if (-not $dir -or -not (Test-Path -LiteralPath $dir)) { continue }
      if ($dir -match '\\steamapps\\common\\') { continue }  # Steam copy, already listed
      Add-Game @{ name = $sub.PSChildName; launcher = 'ea'; launcherName = 'EA app'; id = 'ea:' + ((Norm $sub.PSChildName) -replace ' ', '-'); installPath = $dir; launch = $null }
    }
  }
} catch { Warn "EA: $($_.Exception.Message)" }

# ---------- Minecraft Launcher ----------
try {
  $mcExe = $null
  foreach ($c in "$pf86\Minecraft Launcher\MinecraftLauncher.exe", "$pf\Minecraft Launcher\MinecraftLauncher.exe", 'C:\XboxGames\Minecraft Launcher\Content\Minecraft.exe', '{{GAMES_DRIVE}}\XboxGames\Minecraft Launcher\Content\Minecraft.exe') {
    if (Test-Path -LiteralPath $c) { $mcExe = $c; break }
  }
  $pkg = $null
  try { $pkg = Get-AppxPackage -Name 'Microsoft.4297127D64EC6' -ErrorAction Stop | Select-Object -First 1 } catch {}
  $data = Join-Path $env:APPDATA '.minecraft'
  if ($mcExe -or $pkg) {
    $launch = $null
    if ($pkg) { $launch = [ordered]@{ kind = 'exe'; exe = (Join-Path $env:WINDIR 'explorer.exe'); args = 'shell:AppsFolder\' + $pkg.PackageFamilyName + '!Minecraft' } }
    elseif ($mcExe) { $launch = [ordered]@{ kind = 'exe'; exe = $mcExe; args = '' } }
    $dir = if (Test-Path -LiteralPath $data) { $data } elseif ($mcExe) { Split-Path $mcExe } else { $pkg.InstallLocation }
    Add-Game @{ name = 'Minecraft'; launcher = 'minecraft'; launcherName = 'Minecraft Launcher'; id = 'minecraft:launcher'; installPath = $dir; launch = $launch }
  }
} catch { Warn "Minecraft: $($_.Exception.Message)" }

# ---------- drives ----------
$drives = New-Object System.Collections.ArrayList
$letters = @('C:', $DD) + @($games | ForEach-Object { $_.drive } | Where-Object { $_ }) | Sort-Object -Unique
foreach ($L in $letters) {
  try {
    $di = New-Object IO.DriveInfo $L
    if (-not $di.IsReady) { continue }
    $mine = @($games | Where-Object { $_.drive -eq $L })
    $gb = [int64]0; foreach ($g in $mine) { if ($g.sizeBytes) { $gb += [int64]$g.sizeBytes } }
    [void]$drives.Add([ordered]@{ letter = $L; label = $di.VolumeLabel; totalBytes = $di.TotalSize; freeBytes = $di.AvailableFreeSpace
      usedBytes = $di.TotalSize - $di.TotalFreeSpace; games = $mine.Count; gameBytes = $gb })
  } catch {}
}

$sorted = @($games | Sort-Object @{ Expression = { $_.name } })
$result = [ordered]@{
  version = 1; scannedAt = (Get-Date).ToString('o'); user = $env:USERNAME; artDir = $ArtDir
  games = $sorted; drives = @($drives); warnings = @($warnings)
}
$json = $result | ConvertTo-Json -Depth 6
$dir = Split-Path $Out
if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
# atomic: temp file in the same folder, then replace (the server never reads a half-written games.json)
$tmpOut = "$Out.tmp-$PID"
[IO.File]::WriteAllText($tmpOut, $json, (New-Object Text.UTF8Encoding $false))
if ([IO.File]::Exists($Out)) { [IO.File]::Replace($tmpOut, $Out, [NullString]::Value) } else { [IO.File]::Move($tmpOut, $Out) }
Write-Output ("scan-games: {0} game(s) written to {1}" -f $sorted.Count, $Out)
