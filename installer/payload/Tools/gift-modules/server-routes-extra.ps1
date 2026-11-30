# PC Manager server - extra routes: games, clips, benchmark status. PowerShell 5.1, ASCII only.
#
# ---------------------------------------------------------------- README (for the server.ps1 owner)
# This file is a FUNCTION LIBRARY like server-ext.ps1. It is not run on its own and it does not edit server.ps1.
#
# 1) LOADING - ALREADY WIRED. server.ps1's module loop appends this file (by name) to $Lib inside try{} if it parses,
#    and every *-HG* function is copied into the worker runspaces. Script-scope VARIABLES are not copied, so this
#    file keeps its constants in functions (Get-HGClipVideoExt, ...). Nothing to add.
#    (For a scratch test you can dot-source it after defining $State; see the bottom of this file.)
#
# 2) ROUTES - ALREADY WIRED. Invoke-HGExtRoute (server-ext.ps1) calls every function named Invoke-HGExtraRoute*
#    AFTER its own GET/POST switch. Invoke-HGExtraRoute below therefore serves:
#        GET  /api/games                                  -> Get-HGGames
#        GET  /api/clips                                  -> Get-HGXClips
#        POST /api/action {id:'open-clip',   clip:'<16 hex>'}
#        POST /api/action {id:'reveal-clip', clip:'<16 hex>'}
#    (server.ps1 calls Invoke-HGExtRoute before Invoke-HGAction, and 'action' is not in the ext POST switch, so these
#    three ids are intercepted here; every other action id falls through untouched.)
#        GET  /api/bench/status is ALSO in the dispatcher, but server-ext's own 'bench/status' line wins because it
#        runs first. To use the superset Get-HGBenchStatusExtra (adds resultsAt, and sees a Run-Benchmark.ps1 run
#        that this server process did not start, e.g. after a restart), change that one line in server-ext.ps1 to
#            'bench/status' { & $send (Get-HGBenchStatusExtra); return $true }
#    Optional: add 'open-clip','reveal-clip' to Get-HGActionList's $ids.
#
# Rules kept (same as server.ps1): the client only ever sends an integer index or a 16-hex id. URIs and paths are
# read server-side from games.json / the disk scan. Launch URIs must match the scheme whitelist. Clips must be a
# whitelisted media extension under a whitelisted root. Every public function has try/catch and returns
# @{ ok; message } on failure (code 400/404/409 where relevant). Sizes are [int64]; dates are InvariantCulture
# 'yyyy-MM-ddTHH:mm:ss' local time. No network calls, no AI.
#
# Uses from server.ps1 / server-ext.ps1 when present: $State, Get-HGCached, Write-HGLog, Read-HGJsonFile, Get-HGPsExe,
# Get-HGBenchStatus, Get-HGBenchScript. Falls back to local equivalents when they are missing (standalone test).
# ----------------------------------------------------------------

# ================================================================ shared helpers (prefixed HGX to avoid clashes)
function Write-HGXLog([string]$msg) {
    if (Get-Command Write-HGLog -ErrorAction SilentlyContinue) { try { Write-HGLog $msg } catch { } }
}
function Get-HGXDate($dt) {
    if ($null -eq $dt) { return $null }
    try { return ([datetime]$dt).ToString('yyyy-MM-ddTHH:mm:ss', [Globalization.CultureInfo]::InvariantCulture) } catch { return $null }
}
function Read-HGXJson([string]$path) {
    if (Get-Command Read-HGJsonFile -ErrorAction SilentlyContinue) { return (Read-HGJsonFile $path) }
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    for ($i = 0; $i -lt 3; $i++) { try { return ([IO.File]::ReadAllText($path) | ConvertFrom-Json) } catch { Start-Sleep -Milliseconds 80 } }
    $null
}
function Get-HGXCached([string]$key, [double]$ttl, [scriptblock]$make) {
    if (Get-Command Get-HGCached -ErrorAction SilentlyContinue) { return (Get-HGCached $key $ttl $make) }
    $e = $State.Cache[$key]
    if ($e -and ([DateTime]::UtcNow - $e.T).TotalSeconds -lt $ttl) { return $e.V }
    $v = & $make; $State.Cache[$key] = @{ T = [DateTime]::UtcNow; V = $v }; $v
}
function Get-HGXPsExe { Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe' }
function Get-HGXFirst($obj, [string[]]$names) {
    # first non-empty property among $names on a PSCustomObject from ConvertFrom-Json
    if ($null -eq $obj) { return $null }
    foreach ($n in $names) { $p = $obj.PSObject.Properties[$n]; if ($p -and $null -ne $p.Value -and "$($p.Value)" -ne '') { return $p.Value } }
    $null
}
function Get-HGXInt($v, [int]$max) {
    # accepts a JSON number or a short digit string; returns -1 if not a valid 0..$max index
    if ($null -eq $v) { return -1 }
    if ($v -is [int] -or $v -is [long]) { $n = [long]$v }
    elseif ($v -is [double] -and [math]::Floor($v) -eq $v) { $n = [long]$v }
    elseif ($v -is [string] -and $v -match '\A[0-9]{1,5}\z') { $n = [long]$v }
    else { return -1 }
    if ($n -lt 0 -or $n -gt $max) { return -1 }
    [int]$n
}

# ================================================================ games
function Get-HGGamesPath { Join-Path $State.AppDir 'games.json' }
function Get-HGGameScanScript { Join-Path $State.DevDir 'Developer - Hari\Tools\scan-games.ps1' }
# script-scope variables are NOT copied into worker runspaces (only *-HG* functions are), so constants are functions
# (launch-game and its looser URI allow-list were removed 2026-11-30: server-ext.ps1 owns launch-game with a strict allow-list)
function Start-HGGameScan([int]$waitMs) {
    # runs scan-games.ps1 hidden; never two at once. $waitMs > 0 waits (first run), 0 = fire and forget.
    $f = Get-HGGameScanScript
    if (-not (Test-Path -LiteralPath $f)) { return $false }
    $s = $State.GameScan
    if ($s -and $s.proc -and -not $s.proc.HasExited) {
        if ($waitMs -gt 0) { [void]$s.proc.WaitForExit($waitMs) }
        return $true
    }
    $p = Start-Process -FilePath (Get-HGXPsExe) -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $f + '"') -WindowStyle Hidden -PassThru
    $State.GameScan = @{ proc = $p; started = Get-Date }
    Write-HGXLog "game scan started pid $($p.Id)"
    if ($waitMs -gt 0) { if (-not $p.WaitForExit($waitMs)) { Write-HGXLog 'game scan still running after wait' } }
    $true
}

function Read-HGGameList {
    # returns @{ games = <array of raw objects>; stamp = <string>; modified = <datetime> } or $null
    $path = Get-HGGamesPath
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    $fi = Get-Item -LiteralPath $path
    $j = Read-HGXJson $path
    if ($null -eq $j) { return $null }
    $arr = $null
    if ($j -is [array]) { $arr = $j } else { $arr = Get-HGXFirst $j @('games', 'items', 'list') }
    @{ games = @($arr | Where-Object { $null -ne $_ }); stamp = [string]$fi.LastWriteTimeUtc.Ticks; modified = $fi.LastWriteTime }
}

function Get-HGGames {
    try {
        $path = Get-HGGamesPath
        $scanAvail = Test-Path -LiteralPath (Get-HGGameScanScript)
        $refreshing = $false
        if (-not (Test-Path -LiteralPath $path)) {
            if ($scanAvail) { [void](Start-HGGameScan 45000) }
        } elseif (((Get-Date) - (Get-Item -LiteralPath $path).LastWriteTime).TotalMinutes -gt 10 -and $scanAvail) {
            $refreshing = Start-HGGameScan 0     # serve the current file now, the new one lands for the next call
        }
        $s = $State.GameScan
        if ($s -and $s.proc -and -not $s.proc.HasExited) { $refreshing = $true }
        $list = Read-HGGameList
        if (-not $list) {
            $msg = if (Test-Path -LiteralPath $path) { "The games list couldn't be read. It will be rebuilt on the next scan." } elseif ($scanAvail) { 'Still looking for games. Try again in a moment.' } else { 'The game scanner is not installed yet.' }
            return [ordered]@{ ok = $true; available = $false; scanning = $refreshing; message = $msg; games = @() }
        }
        $out = New-Object System.Collections.ArrayList
        for ($i = 0; $i -lt $list.games.Count; $i++) {
            $g = $list.games[$i]
            $size = $null; $sz = Get-HGXFirst $g @('sizeBytes', 'size', 'bytes')
            if ($null -ne $sz) { try { $size = [int64]$sz } catch { $size = $null } }
            $lp = Get-HGXFirst $g @('lastPlayed', 'lastPlayedAt', 'lastPlayedUtc')
            $lpOut = $null
            if ($null -ne $lp) {
                if ($lp -is [datetime]) { $lpOut = Get-HGXDate $lp }
                else { $d = [datetime]::MinValue; if ([datetime]::TryParse([string]$lp, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeLocal, [ref]$d)) { $lpOut = Get-HGXDate $d } }
            }
            [void]$out.Add([ordered]@{
                index      = $i
                name       = [string](Get-HGXFirst $g @('name', 'title', 'displayName'))
                launcher   = [string](Get-HGXFirst $g @('launcher', 'store', 'source', 'platform'))
                canLaunch  = $false   # real flag is set by Get-HGGamesWithExe in server-ext.ps1 (strict allow-list)
                sizeBytes  = $size
                lastPlayed = $lpOut
                drive      = $(if ((Get-HGXFirst $g @('drive')) -is [string]) { Get-HGXFirst $g @('drive') } else { $null })
                image      = $(if ((Get-HGXFirst $g @('cover', 'image', 'art')) -is [string]) { Get-HGXFirst $g @('cover', 'image', 'art') } else { $null })
            })
        }
        [ordered]@{ ok = $true; available = $true; scanning = $refreshing; stamp = $list.stamp; scannedAt = (Get-HGXDate $list.modified); count = $out.Count; games = @($out) }
    } catch {
        Write-HGXLog "games: $($_.Exception.Message)"
        @{ ok = $false; message = "Couldn't read the games list."; code = 500 }
    }
}

# ================================================================ clips (read-only listing)
function Get-HGClipVideoExt { @('.mp4', '.mkv', '.mov', '.webm', '.avi', '.wmv', '.m4v') }
function Get-HGClipImageExt { @('.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.jxr') }
function Get-HGClipRoots {
    @(
        @{ label = 'Videos'; path = (($(try { Get-HGDataDrive } catch { 'G:' })) + '\Videos') }   # data drive: {{GAMES_DRIVE}} before the move, D: after
        @{ label = 'Screenshots'; path = (Join-Path ([Environment]::GetFolderPath('MyPictures')) 'Screenshots') }
    )
}
function Get-HGXClipId([string]$fullPath) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { $h = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($fullPath.ToLowerInvariant())) } finally { $sha.Dispose() }
    (-join ($h[0..7] | ForEach-Object { $_.ToString('x2') }))
}
function Find-HGClipFiles([string]$root, [int]$maxDepth, [int]$maxFiles) {
    # breadth-first, skips folders it can't read, skips reparse points (no junction loops), caps work
    $found = New-Object System.Collections.ArrayList
    $queue = New-Object System.Collections.Queue
    $queue.Enqueue(@($root, 0))
    $exts = (Get-HGClipVideoExt) + (Get-HGClipImageExt)
    while ($queue.Count -gt 0 -and $found.Count -lt $maxFiles) {
        $item = $queue.Dequeue(); $dir = $item[0]; $depth = $item[1]
        $di = New-Object IO.DirectoryInfo($dir)
        try { foreach ($f in $di.EnumerateFiles()) { if ($exts -contains $f.Extension.ToLowerInvariant()) { [void]$found.Add($f); if ($found.Count -ge $maxFiles) { break } } } } catch { }
        if ($depth -lt $maxDepth) {
            try { foreach ($d in $di.EnumerateDirectories()) { if (-not ($d.Attributes -band [IO.FileAttributes]::ReparsePoint) -and -not ($d.Attributes -band [IO.FileAttributes]::Hidden)) { $queue.Enqueue(@($d.FullName, ($depth + 1))) } } } catch { }
        }
    }
    $found
}
function Get-HGClipScan {
    # cached 60 s; value = @{ list = <24 newest, client-safe>; map = @{ id -> fullPath } }
    Get-HGXCached 'clips' 60 {
        $all = New-Object System.Collections.ArrayList
        foreach ($r in Get-HGClipRoots) {
            if (-not (Test-Path -LiteralPath $r.path -PathType Container)) { continue }
            foreach ($f in (Find-HGClipFiles $r.path 6 50000)) { [void]$all.Add(@{ f = $f; root = $r }) }
        }
        $newest = @($all | Sort-Object { $_.f.LastWriteTimeUtc } -Descending | Select-Object -First 24)
        $map = @{}; $list = New-Object System.Collections.ArrayList
        foreach ($x in $newest) {
            $f = $x.f; $id = Get-HGXClipId $f.FullName; $map[$id] = $f.FullName
            $rel = $f.DirectoryName.Substring([Math]::Min($x.root.path.Length, $f.DirectoryName.Length)).TrimStart('\')
            $ext = $f.Extension.ToLowerInvariant()
            [void]$list.Add([ordered]@{
                id        = $id
                name      = $f.Name
                kind      = $(if ((Get-HGClipVideoExt) -contains $ext) { 'video' } else { 'image' })
                source    = $x.root.label
                folder    = $rel
                sizeBytes = [int64]$f.Length
                modified  = (Get-HGXDate $f.LastWriteTime)
            })
        }
        @{ list = @($list); map = $map; scannedAt = (Get-HGXDate (Get-Date)); roots = @(Get-HGClipRoots | ForEach-Object { [ordered]@{ source = $_.label; found = (Test-Path -LiteralPath $_.path -PathType Container) } }) }
    }
}
function Get-HGXClips {
    try {
        $s = Get-HGClipScan
        [ordered]@{ ok = $true; scannedAt = $s.scannedAt; roots = $s.roots; count = @($s.list).Count; clips = @($s.list) }
    } catch {
        Write-HGXLog "clips: $($_.Exception.Message)"
        @{ ok = $false; message = "Couldn't list your clips."; code = 500 }
    }
}
function Resolve-HGClip([string]$id) {
    # id -> verified full path, or $null. Re-scans once if the id is not in the current map (cache expired/restart).
    if ($id -notmatch '\A[0-9a-f]{16}\z') { return $null }
    $p = (Get-HGClipScan).map[$id]
    if (-not $p) { $State.Cache.Remove('clips'); $p = (Get-HGClipScan).map[$id] }
    if (-not $p -or -not (Test-Path -LiteralPath $p -PathType Leaf)) { return $null }
    $full = [IO.Path]::GetFullPath($p)
    $ext = [IO.Path]::GetExtension($full).ToLowerInvariant()
    if (-not (((Get-HGClipVideoExt) + (Get-HGClipImageExt)) -contains $ext)) { return $null }
    $under = $false
    foreach ($r in Get-HGClipRoots) { $rp = [IO.Path]::GetFullPath($r.path).TrimEnd('\') + '\'; if ($full.StartsWith($rp, [StringComparison]::OrdinalIgnoreCase)) { $under = $true } }
    if (-not $under) { return $null }
    $full
}
function Invoke-HGOpenClip($body, [string]$mode) {
    try {
        $id = $null; if ($body -and $body.clip -is [string]) { $id = $body.clip.ToLowerInvariant() }
        if (-not $id -or $id -notmatch '\A[0-9a-f]{16}\z') { return @{ ok = $false; message = 'Bad clip id.'; code = 400 } }
        $full = Resolve-HGClip $id
        if (-not $full) { return @{ ok = $false; message = 'That clip was moved or deleted. Refresh the list.'; code = 404 } }
        $name = [IO.Path]::GetFileName($full)
        if ($mode -eq 'reveal') {
            Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('/select,"' + $full + '"')
            return @{ ok = $true; message = "Showing $name in its folder..." }
        }
        Start-Process -FilePath $full
        @{ ok = $true; message = "Opening $name..." }
    } catch {
        Write-HGXLog "$mode-clip: $($_.Exception.Message)"
        @{ ok = $false; message = "Couldn't open that clip." }
    }
}

# ================================================================ benchmark status
function Test-HGBenchRunningAnywhere {
    # true if any powershell is running bench\Run-Benchmark.ps1 (also catches runs this server did not start). Local CIM only.
    Get-HGXCached 'benchproc' 3 {
        $hit = $false
        try {
            foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" -ErrorAction Stop)) {
                if ($p.CommandLine -and $p.CommandLine -like '*Run-Benchmark.ps1*') { $hit = $true; break }
            }
        } catch { }
        $hit
    }
}
function Get-HGBenchStatusExtra {
    try {
        $res = Join-Path $State.AppDir 'bench\results.json'
        $base = $null
        if (Get-Command Get-HGBenchStatus -ErrorAction SilentlyContinue) { try { $base = Get-HGBenchStatus } catch { $base = $null } }
        if (-not $base) {
            $script = Join-Path $State.AppDir 'bench\Run-Benchmark.ps1'
            $base = [ordered]@{ ok = $true; available = (Test-Path -LiteralPath $script); running = $false; results = (Read-HGXJson $res) }
        }
        $other = Test-HGBenchRunningAnywhere
        $base['running'] = [bool]($base['running'] -or $other)
        $base['resultsAt'] = $(if (Test-Path -LiteralPath $res) { Get-HGXDate (Get-Item -LiteralPath $res).LastWriteTime } else { $null })
        $base
    } catch {
        Write-HGXLog "bench/status: $($_.Exception.Message)"
        @{ ok = $false; message = "Couldn't read the benchmark status."; code = 500 }
    }
}

# ================================================================ dispatcher (call first inside Invoke-HGExtRoute)
function Invoke-HGExtraRoute($ctx, [string]$method, [string]$ep, $body) {
    $send = { param($r) $code = 200; if ($r -is [hashtable] -and $r.code) { $code = $r.code; $r.Remove('code') } elseif ($r -is [System.Collections.Specialized.OrderedDictionary] -and $r.Contains('code')) { $code = $r['code']; $r.Remove('code') }; Send-HGJson $ctx $r $code }
    try {
        if ($method -eq 'GET') {
            switch ($ep) {
                'games'        { & $send (Get-HGGames); return $true }
                'clips'        { & $send (Get-HGXClips); return $true }
                'bench/status' { & $send (Get-HGBenchStatusExtra); return $true }
            }
        } elseif ($method -eq 'POST' -and $ep -eq 'action' -and $body -and $body.id -is [string]) {
            switch ($body.id) {
                'open-clip'   { & $send (Invoke-HGOpenClip $body 'open'); return $true }
                'reveal-clip' { & $send (Invoke-HGOpenClip $body 'reveal'); return $true }
            }
        }
    } catch {
        Write-HGXLog "extra route $method $ep : $($_.Exception.Message)"
        Send-HGJson $ctx @{ ok = $false; message = 'Something went wrong. Details are in server.log.' } 500
        return $true
    }
    $false
}

# ---------------------------------------------------------------- standalone test (read-only), paste into a scratch PS 5.1:
#   $State = [hashtable]::Synchronized(@{ Cache = [hashtable]::Synchronized(@{}) })
#   $State.AppDir = "<Developer>\Start Here\app"; $State.DevDir = "<Developer>"   (Developer lives on the second drive)
#   . "<Developer>\Developer - Hari\Tools\gift-modules\server-routes-extra.ps1"
#   Get-HGXClips | ConvertTo-Json -Depth 5; Get-HGBenchStatusExtra | ConvertTo-Json -Depth 5; Get-HGGames | ConvertTo-Json -Depth 5
#   Note: Get-HGGames starts scan-games.ps1 if games.json is missing or older than 10 min (that scan writes games.json; nothing else is written).
