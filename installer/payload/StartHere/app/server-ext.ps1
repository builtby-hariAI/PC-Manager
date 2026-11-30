# PC Manager server - desktop extension endpoints. NOT run on its own: server.ps1 appends this text to its
# function library, so every worker runspace gets these functions. Same rules as server.ps1: only fixed ids,
# never a path or command from the client; anything that changes something is an explicit whitelisted action.

# ================================================================ helpers
function Invoke-HGCapture([string]$file, [string]$argsLine, [int]$ms, [hashtable]$envVars = $null) {
    # runs a fixed command hidden, returns @{ exit; out; err; timedOut }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $file; $psi.Arguments = $argsLine
    if ($envVars) { foreach ($k in $envVars.Keys) { $psi.EnvironmentVariables["$k"] = "$($envVars[$k])" } }
    $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $p = [System.Diagnostics.Process]::Start($psi)
    try {
        $o = $p.StandardOutput.ReadToEndAsync(); $e = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit($ms)) { try { $p.Kill() } catch { }; return @{ exit = -1; out = ''; err = 'timeout'; timedOut = $true } }
        @{ exit = $p.ExitCode; out = $o.Result; err = $e.Result; timedOut = $false }
    } finally { try { $p.Dispose() } catch { } }
}

# ================================================================ Game Mode AI hold
# GameMode.ps1 writes Game Mode\ai-hold.flag when it stops the AI and removes it on Restore. While it exists,
# nothing here starts Ollama, the voice service or ComfyUI. The AI never starts by itself either way.
function Test-HGGameModeHold { try { return [IO.File]::Exists("$($State.GameModeHold)") } catch { return $false } }
function Get-HGGameModeHoldReply { [ordered]@{ ok = $false; gameMode = $true; state = 'game-mode'; message = 'Game Mode is on, so the AI stays off. Press Restore in Game Mode to use it again.' } }
function Test-HGAiStartBlocked([string]$ep, $body) {
    if (-not (Test-HGGameModeHold)) { return $false }
    if ($ep -in 'ai/start', 'ai/chat', 'ai/warm', 'voice/start', 'askai', 'vision/ask') { return $true }
    $id = $null; if ($body -and $body.id -is [string]) { $id = $body.id }
    if ($ep -eq 'ready/fix' -and $id -in 'start-ollama', 'start-voice') { return $true }
    if ($ep -eq 'action' -and $id -in 'start-ai-chat', 'start-ai-studio', 'start-voice-studio') { return $true }
    if ($ep -eq 'launch' -and $id -in 'ai-chat', 'ai-studio', 'voice-studio') { return $true }
    $false
}

# ================================================================ game title scrub
# Titles are read at run time from app\games.json (never written in code). Anything that names a game is
# replaced server-side: a game folder becomes "Game folder" with its size only.
function Get-HGGameTitleInfo {
    Get-HGCached 'gametitles' 60 {
        $t = New-Object System.Collections.ArrayList; $dirs = New-Object System.Collections.ArrayList
        try {
            $j = Read-HGJsonFile (Join-Path $State.AppDir 'games.json')
            foreach ($g in @($(if ($j -and $j.games) { $j.games } else { @() }))) {
                $n = "$($g.name)".Trim(); if ($n.Length -ge 3 -and -not $t.Contains($n)) { [void]$t.Add($n) }
                $ip = "$($g.installPath)".Trim().TrimEnd('\'); if ($ip) { [void]$dirs.Add($ip.ToLower() + '\') }
            }
        } catch { }
        $rx = $null
        if ($t.Count) { $rx = '(?i)(?<![A-Za-z0-9])(' + ((@($t) | Sort-Object Length -Descending | ForEach-Object { [regex]::Escape($_) }) -join '|') + ')(?![A-Za-z0-9])' }
        @{ Rx = $rx; Dirs = @($dirs) }
    }
}
function Test-HGHasTitle([string]$s) { $i = Get-HGGameTitleInfo; return [bool]($s -and $i.Rx -and $s -match $i.Rx) }
# Display name for /api/apps: launcher brands keep their name, any other games-group entry is a generic "Game launcher".
function Get-HGAppPublicName($app) {
    $n = "$($app.name)"
    if ($app.group -eq 'games' -and ($app.id -notin 'steam', 'epic', 'battlenet', 'riot', 'rockstar', 'ubisoft', 'ea', 'xbox', 'gog')) { return 'Game launcher' }
    if (Test-HGHasTitle $n) { return 'Game launcher' }
    $n
}
function ConvertTo-HGNoTitleText([string]$s) { $i = Get-HGGameTitleInfo; if ($s -and $i.Rx) { return ([regex]::Replace($s, $i.Rx, 'a game')) }; $s }
# /api/storage folders: children of game libraries, game install folders and anything named after a game -> "Game folder"
function ConvertTo-HGNoTitleStorage($folders) {
    $libs = 'Riot Games', 'Epic', 'Epic Games', 'Games', 'XboxGames', 'GOG Games', 'EA Games', 'common', 'Rockstar Games', 'Ubisoft'
    $keep = '(?i)launcher|client|^Battle\.net$|^steamapps$|^\(files here\)$|^Ubisoft Game Launcher$'
    $info = Get-HGGameTitleInfo
    @(foreach ($f in @($folders)) {
        if ($null -eq $f) { continue }
        $base = "$($f.path)".TrimEnd('\'); $isLib = $libs -contains "$($f.name)"
        $kids = @(foreach ($c in @($f.children)) {
            if ($null -eq $c) { continue }
            $cn = "$($c.name)"; $full = ($base + '\' + $cn).ToLower() + '\'
            $isGame = (Test-HGHasTitle $cn) -or ($isLib -and $cn -notmatch $keep) -or (@($info.Dirs | Where-Object { $_.StartsWith($full) -or $full.StartsWith($_) }).Count -gt 0)
            if ($isGame) { [pscustomobject][ordered]@{ name = 'Game folder'; bytes = $c.bytes } } else { $c }
        })
        $o = [ordered]@{}; foreach ($p in $f.PSObject.Properties) { $o[$p.Name] = $p.Value }
        $o['children'] = $kids
        if ((Test-HGHasTitle "$($f.name)") -or (Test-HGHasTitle $base)) { $o['name'] = 'Game folder'; $o['path'] = $null }
        [pscustomobject]$o
    })
}
function Get-HGPsExe { Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe' }
function Get-HGLastJson([string]$text) {
    $line = @($text -split "`r?`n" | Where-Object { $_.Trim().StartsWith('{') }) | Select-Object -Last 1
    if ($line) { try { return ($line | ConvertFrom-Json) } catch { } }
    $null
}
function Read-HGJsonFile([string]$path) {
    if (-not [IO.File]::Exists($path)) { return $null }
    $err = $null
    for ($i = 0; $i -lt 3; $i++) { try { return ([IO.File]::ReadAllText($path) | ConvertFrom-Json) } catch { $err = $_.Exception.Message; Start-Sleep -Milliseconds 80 } }
    # still unreadable after 3 tries: keep a copy of the bad file for diagnosis (at most once per file per 10 min), then fall back
    try {
        $k = "badjson|$path"; $last = $State.Cache[$k]
        if (-not $last -or ([DateTime]::UtcNow - $last).TotalMinutes -ge 10) {
            $State.Cache[$k] = [DateTime]::UtcNow
            $fi = New-Object IO.FileInfo($path)
            $bad = $null
            # a file that is still being written (changed in the last 2 s) is not copied, only logged
            if ($fi.Exists -and $fi.Length -gt 0 -and ([DateTime]::Now - $fi.LastWriteTime).TotalSeconds -gt 2) {
                $bad = "$path.bad-$((Get-Date).ToString('yyyyMMdd-HHmmss'))"
                try { [IO.File]::Copy($path, $bad, $false) } catch { $bad = "(copy failed: $($_.Exception.Message))" }
            }
            Write-HGLog ("json unreadable, using defaults: $path ($("$err" -replace '\s+', ' '))" + $(if ($bad) { " copy: $bad" } else { '' }))
        }
    } catch { }
    $null
}
function Get-HGQuery($ctx, [string]$name) { "$($ctx.Request.QueryString[$name])" }

# ================================================================ telemetry
function Get-HGTelePath([string]$rel) { Join-Path $State.Telemetry $rel }

function Get-HGHistoryColumns {
    $st = Read-HGJsonFile (Get-HGTelePath 'state.json')
    if ($st -and $st.csvColumns) { return @($st.csvColumns) }
    $f = Get-ChildItem -LiteralPath (Get-HGTelePath 'history') -Filter '????-??-??.csv' -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -Last 1
    if ($f) { return @(([IO.File]::ReadLines($f.FullName) | Select-Object -First 1).Split(',') | Select-Object -Skip 1) }
    @()
}

# range: 1h|24h|7d|30d (10 s CSVs, incl. monthly zips) or 90d|all (daily-summary.csv); series: comma list of CSV columns
function Get-HGHistory2($ctx) {
    $range = Get-HGQuery $ctx 'range'; if (-not $range) { $range = '24h' }
    if ($range -match '^(\d{1,5})(h|d)$') {   # round any other span up to the next supported range (e.g. 9d -> 30d)
        $hrs = [double]$Matches[1] * $(if ($Matches[2] -eq 'd') { 24 } else { 1 })
        $range = if ($hrs -le 1) { '1h' } elseif ($hrs -le 24) { '24h' } elseif ($hrs -le 168) { '7d' } elseif ($hrs -le 720) { '30d' } elseif ($hrs -le 2160) { '90d' } else { 'all' }
    }
    $spans = @{ '1h' = 1 / 24; '24h' = 1; '7d' = 7; '30d' = 30; '90d' = 90; 'all' = 36500 }
    if (-not $spans.ContainsKey($range)) { return @{ ok = $false; message = 'range must be 1h, 24h, 7d, 30d, 90d or all'; code = 400 } }
    $known = @(Get-HGHistoryColumns)
    $series = @((Get-HGQuery $ctx 'series') -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if (-not $series.Count) { $series = @('cpu_temp', 'cpu_load', 'gpu_temp', 'gpu_load', 'gpu_power', 'ram_used_gb') | Where-Object { $_ -in $known } }
    $bad = @($series | Where-Object { $_ -notmatch '^[a-z0-9_]{1,40}$' -or $_ -notin $known })
    if ($bad.Count -or $series.Count -gt 12) { return @{ ok = $false; message = 'unknown series: ' + ($bad -join ', '); known = $known; code = 400 } }
    $key = "hist|$range|$($series -join ',')"
    $ttl = if ($range -in '1h', '24h') { 10 } else { 120 }
    Get-HGCached $key $ttl {
        if (-not ('HGHist' -as [type])) { return @{ ok = $false; message = 'history is still loading' } }
        $to = Get-Date; $histDir = Get-HGTelePath 'history'
        if ($range -in '90d', 'all') {
            $sum = Join-Path $histDir 'daily-summary.csv'
            $from = if ($range -eq 'all') { $first = $null; if (Test-Path -LiteralPath $sum) { $l2 = @([IO.File]::ReadLines($sum) | Select-Object -Skip 1 -First 1); if ($l2.Count) { [datetime]::TryParseExact($l2[0].Split(',')[0], 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$first) | Out-Null } }; if ($first) { $first } else { $to.AddDays(-90) } } else { $to.AddDays(-90).Date }
            $h = New-Object HGHist($from, $to, 600, [string[]]$series)
            if (Test-Path -LiteralPath $sum) { $h.AddCsv((Read-HGShared $sum), '_avg') }
            # today is not in the summary yet: add today's raw CSV as averages
            $today = Join-Path $histDir ((Get-Date).ToString('yyyy-MM-dd') + '.csv'); if (Test-Path -LiteralPath $today) { $h.AddCsv((Read-HGShared $today), '') }
            $src = 'daily-summary'
        } else {
            $from = $to.AddDays(-$spans[$range])
            $h = New-Object HGHist($from, $to, 600, [string[]]$series)
            Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
            for ($d = $from.Date; $d -le $to.Date; $d = $d.AddDays(1)) {
                $name = $d.ToString('yyyy-MM-dd') + '.csv'; $f = Join-Path $histDir $name
                if (Test-Path -LiteralPath $f) { $h.AddCsv((Read-HGShared $f), ''); continue }
                $zip = Join-Path $histDir ('archive\' + $d.ToString('yyyy-MM') + '.zip')
                if (Test-Path -LiteralPath $zip) {
                    try { $z = [IO.Compression.ZipFile]::OpenRead($zip); $en = $z.Entries | Where-Object { $_.Name -eq $name } | Select-Object -First 1
                        if ($en) { $sr = New-Object IO.StreamReader($en.Open()); $h.AddCsv($sr.ReadToEnd(), ''); $sr.Close() }; $z.Dispose() } catch { Write-HGLog "history zip $zip : $($_.Exception.Message)" }
                }
            }
            $src = 'raw-10s'
        }
        $r = $h.Result(); $ser = [ordered]@{}
        for ($i = 0; $i -lt $series.Count; $i++) { $ser[$series[$i]] = @($r[1][$i]) }
        [ordered]@{ ok = $true; range = $range; source = $src; from = $from.ToString('s'); to = $to.ToString('s'); stepSec = [int]$h.BucketSec; points = @($r[0]).Count; columns = $known; t = @($r[0]); series = $ser }
    }
}

# no game titles ever leave the server: only a launcher id or 'game'
function ConvertTo-HGNoTitle($o) {
    if ($null -eq $o) { return $null }
    $ok = 'steam','epic','xbox','ea','ubisoft','battlenet','gog','riot','game','unknown','minecraft','rockstar'
    $c = $o | Select-Object * -ExcludeProperty gameTitle, title, name, exe, process
    foreach ($k in 'game','value') { if ($c.PSObject.Properties[$k] -and "$($c.$k)" -and ($ok -notcontains "$($c.$k)".ToLower())) { $c.$k = 'game' } }
    $c
}
function Get-HGSessions {
    $s = Read-HGJsonFile (Get-HGTelePath 'sessions.json'); $live = Read-HGJsonFile (Get-HGTelePath 'live.json')
    $list = @(); if ($s) { $list = @($s | ForEach-Object { ConvertTo-HGNoTitle $_ }) }
    [ordered]@{ ok = $true; sessions = @($list | Select-Object -Last 200 | Sort-Object { "$($_.start)$($_.startTime)" } -Descending); current = $(if ($live) { ConvertTo-HGNoTitle $live.session } else { $null }); count = $list.Count }
}
function Get-HGRecords {
    $r = Read-HGJsonFile (Get-HGTelePath 'records.json')
    if (-not $r) { return @{ ok = $false; available = $false; message = 'No records yet.' } }
    foreach ($k in 'mostPlayedGame','longestSession') { if ($r.PSObject.Properties[$k] -and $r.$k) { $r.$k = ConvertTo-HGNoTitle $r.$k } }
    if ($r.PSObject.Properties['games']) { $r.PSObject.Properties.Remove('games') }
    $r
}

# /api/crashes            -> telemetry crash index + 7-day Windows event summary
# /api/crashes?id=<id>    -> full crash report incl. black-box rows
function Get-HGCrashes2($ctx) {
    $id = Get-HGQuery $ctx 'id'
    $dir = Get-HGTelePath 'crashes'
    if ($id) {
        if ($id -notmatch '\A[A-Za-z0-9_.-]{1,80}\z' -or $id.Contains('..')) { return @{ ok = $false; message = 'bad id'; code = 400 } }
        $f = Join-Path $dir "$id.json"
        $rec = Read-HGJsonFile $f
        if (-not $rec) { return @{ ok = $false; message = 'crash not found'; code = 404 } }
        if ($rec.blackbox -and -not $rec.blackbox.data -and $rec.blackbox.file) {
            $bbf = Join-Path $dir ([IO.Path]::GetFileName("$($rec.blackbox.file)"))
            if (Test-Path -LiteralPath $bbf) { $lines = @([IO.File]::ReadAllLines($bbf)); $rec.blackbox | Add-Member -NotePropertyName columns -NotePropertyValue @($lines[0].Split(',')) -Force; $rec.blackbox | Add-Member -NotePropertyName data -NotePropertyValue @($lines | Select-Object -Skip 1 | ForEach-Object { , @($_.Split(',')) }) -Force }
        }
        return $rec
    }
    $ix = Read-HGJsonFile (Join-Path $dir 'index.json')
    $items = @(); if ($ix) { if ($ix.crashes) { $items = @($ix.crashes) } elseif ($ix.items) { $items = @($ix.items) } else { $items = @($ix) } }
    $ev = Get-HGCrashes
    [ordered]@{ ok = $true; generated = (Get-Date).ToString('s'); crashes = @($items | Sort-Object { "$($_.time)" } -Descending); counts = $ev.counts; events = $ev.items; days = $ev.days; collector = [bool](Test-Path -LiteralPath (Get-HGTelePath 'live.json')) }
}

# ================================================================ journal (auto timeline)
function Get-HGJournal {
    Get-HGCached 'journal' 300 {
        $items = New-Object System.Collections.ArrayList
        $add = { param($t, $kind, $title, $detail, $src) if (-not $t) { return }; $dt = $null; if ($t -is [datetime]) { $dt = $t } else { $p = [datetime]::MinValue; if ([datetime]::TryParse("$t", [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$p)) { $dt = $p } }; if ($dt) { [void]$items.Add([ordered]@{ time = $dt.ToString('s'); kind = $kind; title = $title; detail = $detail; source = $src }) } }
        $since = (Get-Date).AddDays(-90)
        foreach ($e in @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'MsiInstaller'; Id = 11707, 11724; StartTime = $since } -MaxEvents 200 -ErrorAction SilentlyContinue)) {
            $n = ''; try { $n = "$($e.Properties[0].Value)" } catch { }
            $n = ($n -replace '^Product:\s*', '' -replace '\s*--.*$', '').Trim()
            & $add $e.TimeCreated $(if ($e.Id -eq 11707) { 'install' } else { 'uninstall' }) $(if ($e.Id -eq 11707) { "Installed $n" } else { "Uninstalled $n" }) '' 'Windows Installer'
        }
        foreach ($e in @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WindowsUpdateClient'; Id = 19; StartTime = $since } -MaxEvents 200 -ErrorAction SilentlyContinue)) {
            $n = ''; try { $n = "$($e.Properties[0].Value)" } catch { }
            & $add $e.TimeCreated 'update' "Windows Update installed: $n" '' 'Windows Update'
        }
        foreach ($e in @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-UserPnp'; Id = 20001; StartTime = $since } -MaxEvents 100 -ErrorAction SilentlyContinue)) {
            $n = ''; try { $n = "$($e.Properties[2].Value) ($($e.Properties[3].Value))" } catch { }
            & $add $e.TimeCreated 'driver' "Driver installed: $n" '' 'Device setup'
        }
        $cr = $null; try { $ix = Read-HGJsonFile (Join-Path (Get-HGTelePath 'crashes') 'index.json'); if ($ix) { $cr = if ($ix.crashes) { @($ix.crashes) } else { @($ix) } } } catch { }
        if ($cr) { foreach ($c in $cr) { if ($c.time) { & $add $c.time 'crash' ("Crash: " + $(if ($c.likelyCause) { $c.likelyCause } else { $c.type })) "$($c.bugcheck)" 'Black box' } } }
        else { foreach ($c in @((Get-HGCrashes).items | Where-Object { $_.kind -ne 'app-crash' })) { & $add $c.time 'crash' $c.message $c.kind 'Windows events' } }
        $rec = Read-HGJsonFile (Get-HGTelePath 'records.json')
        if ($rec) {
            $names = @{ maxCpuTemp = 'Hottest CPU'; maxGpuTemp = 'Hottest GPU'; maxGpuPower = 'Highest GPU power'; longestSession = 'Longest gaming session' }
            # value with its unit (temps in C and F, power in W, session length in min/h); no game names in the journal
            $fmt = { param($k, $x) $n = [double]$x; switch ($k) { { $_ -in 'maxCpuTemp', 'maxGpuTemp' } { '{0:0} {2}C / {1:0} {2}F' -f $n, ($n * 9 / 5 + 32), [char]0x00B0 } 'maxGpuPower' { '{0:0} W' -f $n } 'longestSession' { if ($n -ge 60) { '{0} h {1} min' -f [math]::Floor($n / 60), [math]::Round($n % 60) } else { '{0:0} min' -f $n } } default { "$x" } } }
            foreach ($k in $names.Keys) { $v = $rec.$k; if ($v -and $v.date -and $v.value -ne $null) { & $add $v.date 'record' "New record: $($names[$k]) = $(& $fmt $k $v.value)" '' 'Telemetry' } }
        }
        $bench = Read-HGJsonFile (Join-Path $State.AppDir 'bench\results.json')
        if ($bench) { $bl = @($(if ($bench.results) { $bench.results } else { $bench })); Add-HGBenchScore $bl; foreach ($b in $bl) { $t = $b.time; if (-not $t) { $t = $b.date }; if ($t) { & $add $t 'benchmark' ("Benchmark: " + $(if ($b.name) { $b.name } else { 'run' }) + $(if ($b.score) { " - score $($b.score)" } else { '' })) '' 'Benchmark' } } }
        $gm = Join-Path $State.DevDir 'Game Mode\gamemode.log'
        if (Test-Path -LiteralPath $gm) {
            foreach ($l in @(Get-Content -LiteralPath $gm -Tail 300)) {
                if ($l -match '^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\s+(.*)$' -and $Matches[2] -match '^(ENGAGE done|RESTORE|ENGAGE \(|engaged|restored)') {
                    $gt = [datetime]::MinValue; if ([datetime]::TryParseExact($Matches[1], 'yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$gt)) { & $add $gt 'gamemode' $(if ($Matches[2] -match 'RESTORE|restore') { 'Game Mode turned off' } else { 'Game Mode turned on' }) $Matches[2] 'Game Mode' }
                }
            }
        }
        # no game titles: an install/uninstall naming a game becomes generic, other text has the title replaced
        foreach ($it in $items) {
            if ((Test-HGHasTitle "$($it.title)") -or (Test-HGHasTitle "$($it.detail)")) {
                if ($it.kind -eq 'install') { $it.title = 'Installed a game' } elseif ($it.kind -eq 'uninstall') { $it.title = 'Uninstalled a game' } else { $it.title = ConvertTo-HGNoTitleText "$($it.title)" }
                $it.detail = ConvertTo-HGNoTitleText "$($it.detail)"
            }
        }
        $sorted = @($items | Sort-Object { $_.time } -Descending | Select-Object -First 300)
        [ordered]@{ ok = $true; generated = (Get-Date).ToString('s'); days = 90; count = $sorted.Count; items = $sorted }
    }
}

# ================================================================ settings
function Get-HGSettingsPath { Join-Path $State.AppDir 'settings.json' }
function Get-HGSettings {
    $s = Read-HGJsonFile (Get-HGSettingsPath)
    $d = [ordered]@{ appName = "PC Manager"; iconId = 'gift'; theme = 'dark'; accent = '#38d0ff'; historyDays = 90; alerts = [ordered]@{ enabled = $true; gpuTempC = 84; cpuTempC = 86; diskFreePct = 10 }; widget = [ordered]@{ enabled = $false }; ui = [ordered]@{} }
    if ($s) {
        if ($s.PSObject.Properties['firstOpenDone']) { $d['firstOpenDone'] = [bool]$s.firstOpenDone }
        foreach ($k in 'appName', 'iconId', 'theme', 'accent', 'historyDays') { if ($s.PSObject.Properties[$k]) { $d[$k] = $s.$k } }
        if ($s.alerts) { foreach ($k in 'enabled', 'gpuTempC', 'cpuTempC', 'diskFreePct') { if ($s.alerts.PSObject.Properties[$k]) { $d.alerts[$k] = $s.alerts.$k } } }
        if ($s.widget -and $s.widget.PSObject.Properties['enabled']) { $d.widget.enabled = $s.widget.enabled }
        if ($s.ui) { foreach ($p in $s.ui.PSObject.Properties) { if ($null -ne $p.Value) { $d.ui[$p.Name] = $p.Value } } }   # null = removed
    }
    $d
}
function Set-HGSettings($body) {
    if (-not $body) { return @{ ok = $false; message = 'empty body'; code = 400 } }
    $cur = Get-HGSettings; $err = @()
    # ConvertFrom-Json (PS 5.1) gives [int]/[long] for whole numbers and [decimal] for 0.17-style numbers; [double]/[single] can come from elsewhere
    $isNum = { param($v) $v -is [int] -or $v -is [long] -or $v -is [double] -or $v -is [decimal] -or $v -is [single] -or $v -is [int16] -or $v -is [byte] }
    $isInt = { param($v, $lo, $hi) (& $isNum $v) -and [math]::Floor([double]$v) -eq [double]$v -and $v -ge $lo -and $v -le $hi }
    $ignored = @()
    foreach ($p in $body.PSObject.Properties) {
        $v = $p.Value
        switch ($p.Name) {
            'appName' { if ($v -is [string] -and $v.Trim() -match "\A[A-Za-z0-9 '\-]{1,40}\z") { $cur.appName = $v.Trim() } else { $err += 'appName: 1-40 letters, numbers, spaces, '' or -' } }
            'iconId' { if ($v -is [string] -and $v -in (Get-HGIconChoices).id) { $cur.iconId = $v } else { $err += 'iconId: unknown icon' } }
            'theme' { if ($v -in 'auto', 'dark', 'light') { $cur.theme = $v } else { $err += 'theme: auto, dark or light' } }
            'accent' { if ($v -is [string] -and $v -match '^#[0-9a-fA-F]{6}$') { $cur.accent = $v } else { $err += 'accent: #rrggbb' } }
            'historyDays' { if ((& $isInt $v 0 36500)) { $cur.historyDays = [int]$v } else { $err += 'historyDays: whole number 0 (forever) to 36500' } }
            'alerts' {
                foreach ($q in $v.PSObject.Properties) {
                    switch ($q.Name) {
                        'enabled' { if ($q.Value -is [bool]) { $cur.alerts.enabled = $q.Value } else { $err += 'alerts.enabled: true/false' } }
                        'gpuTempC' { if ((& $isInt $q.Value 50 110)) { $cur.alerts.gpuTempC = [int]$q.Value } else { $err += 'alerts.gpuTempC: 50-110' } }
                        'cpuTempC' { if ((& $isInt $q.Value 50 110)) { $cur.alerts.cpuTempC = [int]$q.Value } else { $err += 'alerts.cpuTempC: 50-110' } }
                        'diskFreePct' { if ((& $isInt $q.Value 1 50)) { $cur.alerts.diskFreePct = [int]$q.Value } else { $err += 'alerts.diskFreePct: 1-50' } }
                        default { $ignored += "alerts.$($q.Name)" }
                    }
                }
            }
            'widget' { foreach ($q in $v.PSObject.Properties) { if ($q.Name -ne 'enabled') { $ignored += "widget.$($q.Name)" } elseif ($q.Value -is [bool]) { $cur.widget.enabled = $q.Value } else { $err += 'widget.enabled: true/false' } } }
            'ui' {
                # ui values: text (<= 200), number, true/false, or small lists/objects for layout settings
                # (e.g. home.cards [..], nav { order: [], hidden: [], names: {} }, fanNames { "Fan #1": "CPU fan" }).
                # Lists <= 40 items, objects <= 40 keys, nested text <= 120 chars, at most 2 levels of lists/objects.
                # null removes the key.
                $okVal = $null
                $okVal = { param($x, [int]$lvl)
                    if ($null -eq $x -or $x -is [bool] -or (& $isNum $x)) { return $true }
                    if ($x -is [string]) { return $x.Length -le $(if ($lvl -eq 0) { 200 } else { 120 }) }
                    if ($lvl -ge 2) { return $false }
                    if ($x -is [array]) { if ($x.Count -gt 40) { return $false }; foreach ($i in $x) { if (-not (& $okVal $i ($lvl + 1))) { return $false } }; return $true }
                    if ($x -is [System.Management.Automation.PSCustomObject]) {
                        $props = @($x.PSObject.Properties); if ($props.Count -gt 40) { return $false }
                        foreach ($pp in $props) { if ($pp.Name -notmatch '^[\w .#()+/-]{1,60}$' -or -not (& $okVal $pp.Value ($lvl + 1))) { return $false } }
                        return $true
                    }
                    $false
                }
                foreach ($q in $v.PSObject.Properties) {
                    if ($q.Name -notmatch '^[A-Za-z0-9_.-]{1,40}$') { $err += "ui.$($q.Name): bad key name"; continue }
                    if ($null -eq $q.Value) { if ($cur.ui.Contains($q.Name)) { $cur.ui.Remove($q.Name) }; continue }
                    if (& $okVal $q.Value 0) { $cur.ui[$q.Name] = $q.Value } else { $err += "ui.$($q.Name): text up to 200 chars, number, true/false, or a small list/object (40 items, 2 levels, text up to 120 chars)" }
                }
                if ($cur.ui.Count -gt 80) { $err += 'ui: at most 80 keys' }
            }
            default { $ignored += "$($p.Name)" }   # unknown keys (e.g. from a newer page) are skipped, not fatal
        }
    }
    if ($err.Count) { return @{ ok = $false; message = 'Invalid settings'; errors = @($err); ignored = @($ignored); code = 400 } }
    Save-HGSettings $cur
    [ordered]@{ ok = $true; settings = $cur; ignored = @($ignored) }
}
function Save-HGSettings($cur) {
    Save-HGFileAtomic (Get-HGSettingsPath) (ConvertTo-Json -InputObject $cur -Depth 8)
    # mirror into the collector's settings (keep its other keys)
    try {
        $tp = Get-HGTelePath 'settings.json'
        $t = Read-HGJsonFile $tp; $o = [ordered]@{}
        if ($t) { foreach ($p in $t.PSObject.Properties) { $o[$p.Name] = $p.Value } }
        $o['historyDays'] = [int]$cur.historyDays
        $al = [ordered]@{}; if ($o['alerts']) { foreach ($p in $o['alerts'].PSObject.Properties) { $al[$p.Name] = $p.Value } }
        $al['enabled'] = [bool]$cur.alerts.enabled; $o['alerts'] = $al
        Save-HGFileAtomic $tp (ConvertTo-Json -InputObject $o -Depth 5)
    } catch { Write-HGLog "settings mirror: $($_.Exception.Message)" }
}

# ================================================================ AI status
function Get-HGAiStatus {
    Get-HGCached 'ai' 5 {
        $models = @(); $vram = 0
        if (Test-HGPort 11434 150) {
            try {
                $r = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/ps' -TimeoutSec 2 -UseBasicParsing
                foreach ($m in @($r.models)) { $models += [ordered]@{ name = $m.name; vramMB = [long]([double]$m.size_vram / 1MB); sizeMB = [long]([double]$m.size / 1MB); until = $m.expires_at }; $vram += [double]$m.size_vram }
            } catch { }
        }
        [ordered]@{ models = @($models); vramUsedMB = [long]($vram / 1MB); outputs = (Get-HGAiOutputs) }
    }
}
function Get-HGAiOutputs {
    Get-HGCached 'aiout' 300 {
        $img = '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'; $vid = '.mp4', '.webm', '.mov', '.mkv', '.avi'; $aud = '.wav', '.mp3', '.flac', '.ogg', '.m4a', '.opus'
        $comfy = Join-Path $State.DevDir 'AI\ComfyUI\ComfyUI\output'; $voice = Join-Path $State.DevDir 'AI\Outputs\Audio'
        $n = { param($p, $e) $r = [HGFs]::Size($p, [string[]]$e, -1); if ($r[0] -lt 0) { 0 } else { [long]$r[1] } }
        if (-not ('HGFs' -as [type])) { return [ordered]@{ images = $null; videos = $null; songs = $null } }
        [ordered]@{ images = (& $n $comfy $img); videos = (& $n $comfy $vid); songs = ((& $n $comfy $aud) + (& $n $voice $aud)) }
    }
}

# ================================================================ projects
function Get-HGProjectList {
    Get-HGCached 'projects' 60 {
        $roots = @((Join-Path $State.DevDir 'Playground'), (Join-Path $State.DevDir 'Personal')) | Where-Object { Test-Path -LiteralPath $_ }
        $markers = @{ 'package.json' = 'JavaScript'; 'tsconfig.json' = 'TypeScript'; 'pyproject.toml' = 'Python'; 'requirements.txt' = 'Python'; 'Cargo.toml' = 'Rust'; 'go.mod' = 'Go'; 'pom.xml' = 'Java'; 'build.gradle' = 'Java'; 'CMakeLists.txt' = 'C/C++'; 'Gemfile' = 'Ruby'; 'composer.json' = 'PHP'; 'pubspec.yaml' = 'Dart' }
        $extLang = @{ '.py' = 'Python'; '.js' = 'JavaScript'; '.ts' = 'TypeScript'; '.html' = 'HTML'; '.cs' = 'C#'; '.cpp' = 'C/C++'; '.c' = 'C/C++'; '.rs' = 'Rust'; '.go' = 'Go'; '.java' = 'Java'; '.r' = 'R'; '.ps1' = 'PowerShell'; '.ipynb' = 'Jupyter'; '.lua' = 'Lua'; '.gd' = 'GDScript' }
        $git = (Get-Command git.exe -ErrorAction SilentlyContinue).Source
        $out = @(); $map = @{}
        foreach ($root in $roots) {
            $cands = @(Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue | Where-Object { -not $_.Name.StartsWith('.') })
            $more = @(); foreach ($c in $cands) { if (-not (Test-Path -LiteralPath (Join-Path $c.FullName '.git'))) { $more += @(Get-ChildItem -LiteralPath $c.FullName -Directory -ErrorAction SilentlyContinue | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName '.git') }) } }
            foreach ($d in @($cands + $more)) {
                $files = @(Get-ChildItem -LiteralPath $d.FullName -File -ErrorAction SilentlyContinue)
                $isGit = Test-Path -LiteralPath (Join-Path $d.FullName '.git')
                $lang = $null; foreach ($f in $files) { if ($markers.ContainsKey($f.Name)) { $lang = $markers[$f.Name]; break } }
                if (-not $lang) { $g = $files | Where-Object { $extLang.ContainsKey($_.Extension.ToLower()) } | Group-Object { $extLang[$_.Extension.ToLower()] } | Sort-Object Count -Descending | Select-Object -First 1; if ($g) { $lang = $g.Name } }
                if (-not $isGit -and -not $lang -and $files.Count -eq 0) { continue }
                if (($more -contains $d) -and -not $isGit) { continue }
                $branch = $null; $dirty = $null
                if ($isGit) {
                    try { $head = [IO.File]::ReadAllText((Join-Path $d.FullName '.git\HEAD')).Trim(); $branch = if ($head -match '^ref: refs/heads/(.+)$') { $Matches[1] } else { 'detached' } } catch { }
                    if ($git) { $r = Invoke-HGCapture $git ('-c core.fsmonitor=false -c core.hooksPath=NUL -c protocol.file.allow=never -C "' + $d.FullName + '" status --porcelain') 4000 @{ GIT_CONFIG_NOSYSTEM = '1'; GIT_TERMINAL_PROMPT = '0' }; if (-not $r.timedOut -and $r.exit -eq 0) { $dirty = [bool]$r.out.Trim() } }
                }
                $lm = @($files | Sort-Object LastWriteTime -Descending | Select-Object -First 1)
                $lmt = if ($lm.Count) { $lm[0].LastWriteTime } else { $d.LastWriteTime }; if ($d.LastWriteTime -gt $lmt) { $lmt = $d.LastWriteTime }
                $id = (Get-HGSha256 $d.FullName.ToLower()).Substring(0, 12)
                $map[$id] = $d.FullName
                $out += [ordered]@{ id = $id; name = $d.Name; group = (Split-Path $root -Leaf); lastModified = $lmt.ToString('s'); lang = $lang; git = $isGit; branch = $branch; dirty = $dirty }
            }
        }
        $State.Projects = $map
        , @($out | Sort-Object { $_.lastModified } -Descending)
    }
}
function Invoke-HGLaunchProject([string]$id) {
    if ($id -notmatch '\A[0-9a-f]{12}\z') { return @{ ok = $false; message = 'Bad id'; code = 400 } }
    if (-not $State.Projects -or -not $State.Projects.ContainsKey($id)) { [void](Get-HGProjectList) }
    if (-not $State.Projects -or -not $State.Projects.ContainsKey($id)) { return @{ ok = $false; message = 'Unknown project.'; code = 404 } }
    $path = $State.Projects[$id]
    $code = @("$env:ProgramFiles\Microsoft VS Code\bin\code.cmd", "$env:LOCALAPPDATA\Programs\Microsoft VS Code\bin\code.cmd") | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (-not $code) { return @{ ok = $false; message = 'VS Code is not installed.' } }
    Start-Process -FilePath $code -ArgumentList ('"' + $path + '"') -WindowStyle Hidden
    @{ ok = $true; message = "Opening $(Split-Path $path -Leaf) in VS Code..." }
}

# ================================================================ updates (read-only)
function Get-HGFileVer([string]$p) { if ($p -and (Test-Path -LiteralPath $p)) { try { $v = (Get-Item -LiteralPath $p).VersionInfo; if ($v.ProductVersion) { return $v.ProductVersion.Trim() } else { return $v.FileVersion } } catch { } }; $null }
function Get-HGUpdates {
    $base = Get-HGCached 'updates' 21600 {
        $cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
        $g = Get-HGGpu
        $pf = $env:ProgramFiles; $pf86 = ${env:ProgramFiles(x86)}; $la = $env:LOCALAPPDATA
        $apps = @(
            @('VS Code', @("$pf\Microsoft VS Code\Code.exe", "$la\Programs\Microsoft VS Code\Code.exe"), 'https://code.visualstudio.com/Download'),
            @('Ollama', @("$($State.DevDir)\AI\Ollama\Program\ollama app.exe", "$($State.DevDir)\AI\Ollama\Program\ollama.exe"), 'https://ollama.com/download'),
            @('NVIDIA app', @("$pf\NVIDIA Corporation\NVIDIA app\CEF\NVIDIA app.exe"), 'https://www.nvidia.com/en-us/software/nvidia-app/'),
            @('Steam', @("$pf86\Steam\steam.exe"), 'https://store.steampowered.com/about/'),
            @('Epic Games', @("$pf\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe", "$pf86\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe"), 'https://store.epicgames.com/download'),
            @('Battle.net', @("$pf86\Battle.net\Battle.net.exe", "$pf86\Battle.net\Battle.net Launcher.exe"), 'https://download.battle.net/'),
            @('Riot Client', @('C:\Riot Games\Riot Client\RiotClientServices.exe'), 'https://www.riotgames.com/'),
            @('Ubisoft Connect', @("$pf86\Ubisoft\Ubisoft Game Launcher\UbisoftConnect.exe"), 'https://ubisoftconnect.com/'),
            @('Rockstar Launcher', @("$pf\Rockstar Games\Launcher\Launcher.exe", "$pf\Rockstar Games\Launcher\LauncherPatcher.exe"), 'https://socialclub.rockstargames.com/rockstar-games-launcher'),
            @('EA app', @("$pf\Electronic Arts\EA Desktop\EA Desktop\EADesktop.exe"), 'https://www.ea.com/ea-app'),
            @('Discord', @(@(Get-ChildItem "$la\Discord\app-*\Discord.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1 | ForEach-Object FullName)), 'https://discord.com/download'),
            @('Spotify', @("$env:APPDATA\Spotify\Spotify.exe"), 'https://www.spotify.com/download/'),
            @('OBS Studio', @("$pf\obs-studio\bin\64bit\obs64.exe"), 'https://obsproject.com/download')
        )
        $av = @(); foreach ($a in $apps) { $p = @($a[1] | Where-Object { $_ -and (Test-Path -LiteralPath $_) }) | Select-Object -First 1; $av += [ordered]@{ name = $a[0]; installed = [bool]$p; version = (Get-HGFileVer $p); url = $a[2] } }
        $launchers = @(Get-ChildItem -LiteralPath $State.Launchers -File -ErrorAction SilentlyContinue | Where-Object { $_.Extension -in '.cmd', '.vbs', '.ps1' } | ForEach-Object { [ordered]@{ name = $_.Name; modified = $_.LastWriteTime.ToString('s') } })
        [ordered]@{
            windows = [ordered]@{ version = "$($cv.DisplayVersion)"; build = "$($cv.CurrentBuild).$($cv.UBR)"; edition = "$($cv.EditionID)"; url = 'ms-settings:windowsupdate' }
            nvidia = [ordered]@{ gpu = $(if ($g) { $g.name } else { $null }); driver = $(if ($g) { $g.driver } else { $null }); url = 'https://www.nvidia.com/en-us/drivers/'; app = 'NVIDIA app > Drivers' }
            apps = $av; aiLaunchers = $launchers
        }
    }
    $o = [ordered]@{ ok = $true; note = 'Read-only and offline: nothing is checked online, downloaded or installed. Use the links to check yourself.' }
    foreach ($k in $base.Keys) { $o[$k] = $base[$k] }
    $o.windowsUpdate = (Get-HGCached 'wuhist' 21600 {
        $hist = @()
        try { $s = New-Object -ComObject Microsoft.Update.Session; $q = $s.CreateUpdateSearcher(); $n = $q.GetTotalHistoryCount(); if ($n -gt 0) { foreach ($h in $q.QueryHistory(0, [Math]::Min(15, $n))) { if ($h.Title) { $hist += [ordered]@{ date = $h.Date.ToLocalTime().ToString('s'); title = $h.Title; result = $(switch ($h.ResultCode) { 2 { 'installed' } 3 { 'installed with errors' } 4 { 'failed' } 5 { 'cancelled' } default { 'in progress' } }) } } } } } catch { }
        $rb = (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired') -or (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending')
        [ordered]@{ source = 'local history (no online check)'; restartPending = $rb; recent = $hist; url = 'ms-settings:windowsupdate' }
    })
    $o
}

# ================================================================ cleanup (sizes only)
function Get-HGCleanup {
    Get-HGCached 'cleanup' 300 {
        if (-not ('HGFs' -as [type])) { return @{ ok = $false; message = 'still loading' } }
        $la = $env:LOCALAPPDATA
        $defs = @(
            @('temp', 'Temporary files', $env:TEMP, 'Safe to clear with Disk Cleanup / Storage Sense.', 'open-storage'),
            @('downloads', 'Downloads', (Join-Path $State.Profile 'Downloads'), 'Old installers and files you downloaded. Check before deleting.', 'open-downloads'),
            @('nv-dxcache', 'NVIDIA shader cache (DirectX)', (Join-Path $la 'NVIDIA\DXCache'), 'Rebuilt automatically by games. Clearing it can fix stutter after driver updates but the first launch is slower.', 'open-diskcleanup'),
            @('nv-glcache', 'NVIDIA shader cache (OpenGL)', (Join-Path $la 'NVIDIA\GLCache'), 'Rebuilt automatically.', 'open-diskcleanup'),
            @('ai-comfy', 'AI Studio outputs', (Join-Path $State.DevDir 'AI\ComfyUI\ComfyUI\output'), 'Images and videos you made with AI Studio.', $null),
            @('ai-outputs', 'AI outputs (voice/music)', (Join-Path $State.DevDir 'AI\Outputs'), 'Songs and voice clips you made.', $null)
        )
        $items = @(); $total = 0
        foreach ($d in $defs) { $r = [HGFs]::Size($d[2], $null, -1); $ok = $r[0] -ge 0; if ($ok) { $total += $r[0] }; $items += [ordered]@{ id = $d[0]; name = $d[1]; exists = $ok; sizeMB = $(if ($ok) { [math]::Round($r[0] / 1MB, 1) } else { 0 }); files = [int]$r[1]; meaning = $d[3]; fixAction = $(if ($d[4] -and $d[4] -ne 'open-downloads') { [ordered]@{ type = 'action'; id = $d[4] } } elseif ($d[4]) { [ordered]@{ type = 'launch'; id = 'folder-downloads' } } else { $null }) } }
        $rb = 0; $rbn = 0
        try { $sh = New-Object -ComObject Shell.Application; foreach ($i in @($sh.NameSpace(10).Items())) { $rbn++; try { $rb += [double]$i.ExtendedProperty('Size') } catch { } } } catch { }
        $items += [ordered]@{ id = 'recycle'; name = 'Recycle Bin'; exists = $true; sizeMB = [math]::Round($rb / 1MB, 1); files = $rbn; meaning = 'Files you deleted. Empty it from the desktop Recycle Bin when you are sure.'; fixAction = [ordered]@{ type = 'action'; id = 'open-diskcleanup' } }
        $total += $rb
        [ordered]@{ ok = $true; generated = (Get-Date).ToString('s'); note = 'Sizes only. Nothing is deleted by PC Manager.'; totalMB = [math]::Round($total / 1MB, 1); items = $items }
    }
}

# ================================================================ desktop shortcut: name + icon
function Get-HGIconChoices {
    $ir = Join-Path $env:WINDIR 'System32\imageres.dll'; $s32 = Join-Path $env:WINDIR 'System32\shell32.dll'
    $gi = Join-Path $State.AppDir 'icons'
    @(
        [ordered]@{ id = 'gift'; name = 'Gift box'; file = (Join-Path $gi 'PCManager-gift.ico'); index = 0 },
        [ordered]@{ id = 'gift-ai'; name = 'Gift box (AI)'; file = (Join-Path $gi 'PCManager-gift-ai.ico'); index = 0 },
        [ordered]@{ id = 'taskmgr'; name = 'Monitor and graph'; file = (Join-Path $gi 'PCManager-taskmgr.ico'); index = 0 },
        [ordered]@{ id = 'star'; name = 'Star'; file = $ir; index = 204 },
        [ordered]@{ id = 'home'; name = 'Home'; file = $s32; index = 317 },
        [ordered]@{ id = 'tree'; name = 'Tree'; file = $s32; index = 41 },
        [ordered]@{ id = 'gear'; name = 'Gear'; file = $s32; index = 314 },
        [ordered]@{ id = 'cube'; name = 'Cube'; file = $ir; index = 186 },
        [ordered]@{ id = 'film'; name = 'Film'; file = $ir; index = 177 },
        [ordered]@{ id = 'music'; name = 'Music'; file = $ir; index = 103 },
        [ordered]@{ id = 'shield'; name = 'Shield'; file = $ir; index = 101 }
    )
}
function Get-HGIcons {
    Get-HGCached 'icons' 3600 {
        $cur = (Get-HGSettings).iconId
        @(Get-HGIconChoices | ForEach-Object {
            $png = $null; try { $b = [HGIcon]::Png($_.file, $_.index, 64); if ($b) { $png = 'data:image/png;base64,' + [Convert]::ToBase64String($b) } } catch { }
            [ordered]@{ id = $_.id; name = $_.name; png = $png; current = ($_.id -eq $cur) }
        })
    }
}
function Get-HGGiftLnk {
    $name = (Get-HGSettings).appName
    $p = Join-Path $State.Desktop "$name.lnk"
    if (Test-Path -LiteralPath $p) { return $p }
    $d = Join-Path $State.Desktop "PC Manager.lnk"; if (Test-Path -LiteralPath $d) { return $d }
    # fall back: the desktop .lnk that points at our launcher
    $w = New-Object -ComObject WScript.Shell
    foreach ($f in @(Get-ChildItem -LiteralPath $State.Desktop -Filter *.lnk -ErrorAction SilentlyContinue)) { try { if ($w.CreateShortcut($f.FullName).Arguments -like '*Start-PCManager.vbs*') { return $f.FullName } } catch { } }
    $null
}
function Get-HGIconPos([string]$name) {
    try {
        if (-not ('DesktopIcons' -as [type])) { Add-Type -Path (Join-Path $State.DevDir 'Developer - Hari\Tools\DesktopIcons.cs') -ErrorAction Stop }
        foreach ($l in ([DesktopIcons]::List() -split "`n")) { $p = $l.TrimEnd("`r").Split("`t"); if ($p.Count -ge 3 -and $p[2] -eq $name) { return @([int]$p[0], [int]$p[1]) } }
    } catch { Write-HGLog "icon pos: $($_.Exception.Message)" }
    $null
}
function Invoke-HGRenameApp($body) {
    $name = $null; if ($body -and $body.name -is [string]) { $name = $body.name.Trim() }
    if (-not $name -or $name -notmatch "\A[A-Za-z0-9 '\-]{1,40}\z") { return @{ ok = $false; message = 'Name must be 1-40 letters, numbers, spaces, '' or -.'; code = 400 } }
    if ($name -match '^(CON|NUL|PRN|AUX|COM[1-9]|LPT[1-9])(\s|$)' -or $name.EndsWith('.')) { return @{ ok = $false; message = 'That name is reserved by Windows.'; code = 400 } }
    $lnk = Get-HGGiftLnk; if (-not $lnk) { return @{ ok = $false; message = 'The desktop shortcut was not found.' } }
    $old = [IO.Path]::GetFileNameWithoutExtension($lnk)
    if ($old -ceq $name) { return @{ ok = $true; message = 'Name unchanged.'; name = $name } }
    $dest = Join-Path $State.Desktop "$name.lnk"
    if ((Test-Path -LiteralPath $dest) -and $old -ne $name) { return @{ ok = $false; message = 'Another desktop item already has that name.' } }
    $pos = Get-HGIconPos $old
    Rename-Item -LiteralPath $lnk -NewName "$name.lnk"
    Start-Sleep -Milliseconds 900
    $moved = $false; $restored = $false
    $pos2 = Get-HGIconPos $name
    if ($pos -and $pos2 -and ($pos[0] -ne $pos2[0] -or $pos[1] -ne $pos2[1])) {
        $moved = $true
        try { [void][DesktopIcons]::Place([string[]]@($name), [int[]]@($pos[0]), [int[]]@($pos[1])); Start-Sleep -Milliseconds 300; $pos3 = Get-HGIconPos $name; $restored = ($pos3 -and $pos3[0] -eq $pos[0] -and $pos3[1] -eq $pos[1]) } catch { Write-HGLog "icon place: $($_.Exception.Message)" }
        if (-not $restored -and (Test-Path -LiteralPath $State.Recenter)) { Invoke-HGWaitProc (Get-HGPsExe) ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $State.Recenter + '"') 30000; $restored = $true }
    }
    $s = Get-HGSettings; $s.appName = $name; Save-HGSettings $s
    Write-HGLog "desktop shortcut renamed '$old' -> '$name' (moved=$moved restored=$restored)"
    [void](Invoke-HGAppIdApply $null)   # AppUserModelId DisplayName, Start Menu copy name, open window relaunch name
    # Explorer can take a moment to list the renamed icon: re-read a few times before giving up
    $posAfter = $null
    for ($i = 0; $i -lt 6 -and -not $posAfter; $i++) { if ($i) { Start-Sleep -Milliseconds 400 }; $posAfter = Get-HGIconPos $name }
    [ordered]@{ ok = $true; message = "Renamed to $name."; name = $name; positionBefore = $pos; positionAfter = $posAfter }
}
# the AI app's desktop shortcut: the .lnk that runs Start AI.vbs
function Get-HGAiLnk {
    $w = New-Object -ComObject WScript.Shell
    foreach ($f in @(Get-ChildItem -LiteralPath $State.Desktop -Filter *.lnk -ErrorAction SilentlyContinue)) { try { if ($w.CreateShortcut($f.FullName).Arguments -like '*Start AI.vbs*') { return $f.FullName } } catch { } }
    $null
}
# renames ONE desktop shortcut (which = 'dash' or 'ai'); name: letters, digits, spaces, apostrophe, max 30. Icon and target stay. Never touches other shortcuts.
function Invoke-HGRenameShortcut($body) {
    $which = if ($body -and $body.which -is [string]) { $body.which } else { 'dash' }
    $name = $null; if ($body -and $body.name -is [string]) { $name = ($body.name -replace [char]0x2019, "'").Trim() }
    if ($which -notin 'dash', 'ai') { return @{ ok = $false; message = 'Unknown app.'; code = 400 } }
    if (-not $name -or $name -notmatch "\A[A-Za-z0-9 ']{1,30}\z") { return @{ ok = $false; message = 'Use 1 to 30 letters, numbers, spaces or apostrophes.'; code = 400 } }
    if ($name -match '^(CON|NUL|PRN|AUX|COM[1-9]|LPT[1-9])(\s|$)') { return @{ ok = $false; message = 'That name is reserved by Windows.'; code = 400 } }
    $s = Get-HGSettings
    if ($which -eq 'dash') {
        $r = Invoke-HGRenameApp @{ name = $name }
        if ($r.ok) { $s = Get-HGSettings; $s.ui['ui.appName'] = $name; Save-HGSettings $s }
        return $r
    }
    $lnk = Get-HGAiLnk; if (-not $lnk) { return @{ ok = $false; message = 'The AI app desktop shortcut was not found.' } }
    $old = [IO.Path]::GetFileNameWithoutExtension($lnk)
    $dashLnk = Get-HGGiftLnk; $dashBase = if ($dashLnk) { [IO.Path]::GetFileNameWithoutExtension($dashLnk) } else { '' }
    $base = $name; if ($base -ieq $dashBase) { $base = if ($name -match '^(.+)\s(\S+)$') { "$($Matches[1]) AI $($Matches[2])" } else { "$name AI" } }   # two desktop files cannot share one name: PC Manager becomes PC AI Manager
    $dest = Join-Path $State.Desktop "$base.lnk"
    if ($old -ceq $base) { $s.ui['ui.aiAppName'] = $name; Save-HGSettings $s; return @{ ok = $true; message = 'Name unchanged.'; name = $name } }
    if ((Test-Path -LiteralPath $dest) -and ($old -ine $base)) { return @{ ok = $false; message = 'Another desktop item already has that name.' } }
    Rename-Item -LiteralPath $lnk -NewName "$base.lnk"
    $s.ui['ui.aiAppName'] = $name; Save-HGSettings $s
    try { [HGIcon]::RefreshShell() } catch { }
    Write-HGLog "AI desktop shortcut renamed '$old' -> '$base'"
    [ordered]@{ ok = $true; message = "Renamed to $name."; name = $name; file = "$base.lnk" }
}
function Invoke-HGSetIcon($body) {
    # the page posts { id: 'set-icon', icon: '<icon id>' }; body.id is the action id, so read body.icon first
    $id = $null
    if ($body -and $body.icon -is [string]) { $id = $body.icon } elseif ($body -and $body.iconId -is [string]) { $id = $body.iconId } elseif ($body -and $body.id -is [string]) { $id = $body.id }
    $c = Get-HGIconChoices | Where-Object { $_.id -eq $id } | Select-Object -First 1
    if (-not $c) { return @{ ok = $false; message = 'Unknown icon.'; code = 400 } }
    if ($body -and $body.which -eq 'ai') {
        # the AI app's own desktop shortcut only (its taskbar identity is not changed here)
        $al = Get-HGAiLnk; if (-not $al) { return @{ ok = $false; message = 'The AI app desktop shortcut was not found.' } }
        $w = New-Object -ComObject WScript.Shell; $l = $w.CreateShortcut($al); $l.IconLocation = "$($c.file),$($c.index)"; $l.Save()
        $s = Get-HGSettings; $s.ui['ui.aiIconId'] = $c.id; Save-HGSettings $s
        try { [HGIcon]::RefreshShell() } catch { }
        return [ordered]@{ ok = $true; message = "AI app icon changed to $($c.name)."; iconId = $c.id }
    }
    $lnk = Get-HGGiftLnk; if (-not $lnk) { return @{ ok = $false; message = 'The desktop shortcut was not found.' } }
    $s = Get-HGSettings; $s.iconId = $c.id; Save-HGSettings $s; $State.Cache.Remove('icons')
    # taskbar identity: icons\PCManager-<id>.ico (16-256) on the desktop + Start Menu shortcuts with AUMID PCManager.App,
    # HKCU AppUserModelId\PCManager.App (toasts) and any open app window, live
    $r = Invoke-HGAppIdApply $c
    if ($r -and $r.ok) {
        $sm = @($r.links | Where-Object { $_.path -notlike "$($State.Desktop)\*" }).Count
        return [ordered]@{ ok = $true; message = "Icon changed to $($c.name)."; iconId = $c.id; startMenuShortcuts = $sm; ico = $r.ico; openWindows = [int]$r.updatedWindows }
    }
    # fallback (helper failed): plain icon change on the shortcuts
    $w = New-Object -ComObject WScript.Shell; $l = $w.CreateShortcut($lnk); $l.IconLocation = "$($c.file),$($c.index)"; $l.Save()
    $sm = 0
    foreach ($sf in @(Get-ChildItem -LiteralPath (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs') -Filter *.lnk -Recurse -ErrorAction SilentlyContinue)) {
        try { $sl = $w.CreateShortcut($sf.FullName); if ($sl.Arguments -like '*Start-PCManager.vbs*' -or $sl.TargetPath -like '*Start-PCManager.vbs') { $sl.IconLocation = "$($c.file),$($c.index)"; $sl.Save(); $sm++ } } catch { }
    }
    try { [HGIcon]::RefreshShell() } catch { }
    [ordered]@{ ok = $true; message = "Icon changed to $($c.name)."; iconId = $c.id; startMenuShortcuts = $sm }
}
# runs app\PCManager-AppId.ps1 -Mode Apply for the given icon choice (default: the current one); returns its JSON or $null
function Invoke-HGAppIdApply($choice) {
    try {
        $s = Get-HGSettings
        if (-not $choice) { $choice = Get-HGIconChoices | Where-Object { $_.id -eq $s.iconId } | Select-Object -First 1 }
        $aid = Join-Path $State.AppDir 'PCManager-AppId.ps1'
        if (-not $choice -or -not (Test-Path -LiteralPath $aid)) { return $null }
        $r = Invoke-HGCapture (Get-HGPsExe) ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $aid + '" -Mode Apply -IconId ' + $choice.id + ' -IconFile "' + $choice.file + '" -IconIndex ' + $choice.index + ' -AppName "' + $s.appName + '"') 45000
        $line = @(($r.out -split "`r?`n") | Where-Object { $_.TrimStart().StartsWith('{') }) | Select-Object -Last 1
        $j = $null; if ($line) { $j = $line | ConvertFrom-Json }
        if (-not $j -or -not $j.ok) { Write-HGLog "appid apply failed: exit=$($r.exit) $(if ($j) { $j.error } else { $r.err })" } else { Write-HGLog "appid apply: icon=$($choice.id) name='$($s.appName)' windows=$($j.updatedWindows)" }
        # open app window: the hidden watcher swaps its title-bar/taskbar icons (single instance; exits when the window closes)
        if ($j -and $j.ok -and @($j.windows).Count) { Start-Process -FilePath (Get-HGPsExe) -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $aid + '" -Mode Window -WaitSec 5') -WindowStyle Hidden }
        return $j
    } catch { Write-HGLog "appid apply: $($_.Exception.Message)"; return $null }
}

# ================================================================ benchmark (async)
function Get-HGBenchScript { Join-Path $State.AppDir 'bench\Run-Benchmark.ps1' }
# Overall score (same formula as bench\Run-Benchmark.ps1): 1000 x geometric mean of each result / reference value.
# Reference (= 1000 points): cpuMulti 6000, cpuSingle 1000, diskC read 3500 MB/s, diskC write 3000 MB/s, GPU 40 TFLOPS.
# Missing or zero parts are left out of the mean. Returns $null when nothing usable is there.
function Get-HGBenchScore($r) {
    if (-not $r) { return $null }
    $ref = [ordered]@{ cpuMulti = 6000.0; cpuSingle = 1000.0; diskC_readMBs = 3500.0; diskC_writeMBs = 3000.0; gpuTFLOPS = 40.0 }
    $sum = 0.0; $n = 0
    foreach ($k in $ref.Keys) {
        $p = $r.PSObject.Properties[$k]; if (-not $p -and $r -is [System.Collections.IDictionary]) { if ($r.Contains($k)) { $p = @{ Value = $r[$k] } } }
        if (-not $p -or $null -eq $p.Value) { continue }
        $v = 0.0; try { $v = [double]$p.Value } catch { continue }; if ($v -le 0 -or [double]::IsNaN($v)) { continue }
        $sum += [math]::Log($v / $ref[$k]); $n++
    }
    if ($n -eq 0) { return $null }
    [int][math]::Round(1000 * [math]::Exp($sum / $n))
}
function Add-HGBenchScore($list) {
    foreach ($b in @($list)) { if ($b -and -not $b.score) { $s = Get-HGBenchScore $b; if ($null -ne $s) { $b | Add-Member -NotePropertyName score -NotePropertyValue $s -Force; $b | Add-Member -NotePropertyName scoreComputed -NotePropertyValue $true -Force } } }
}
function Start-HGBenchmark {
    $f = Get-HGBenchScript
    if (-not (Test-Path -LiteralPath $f)) { return @{ ok = $false; message = 'The benchmark is not installed yet.' } }
    $b = $State.Bench
    if ($b -and $b.pid -and (Get-Process -Id $b.pid -ErrorAction SilentlyContinue)) { return @{ ok = $false; running = $true; message = 'A benchmark is already running.' } }
    $log = Join-Path $State.AppDir 'bench\last-run.log'
    $p = Start-Process -FilePath (Get-HGPsExe) -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $f + '"') -WindowStyle Hidden -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    $State.Bench = @{ pid = $p.Id; started = Get-Date; proc = $p }
    Write-HGLog "benchmark started pid $($p.Id)"
    @{ ok = $true; running = $true; message = 'Benchmark started. Keep the PC idle until it finishes.' }
}
function Get-HGBenchStatus {
    $b = $State.Bench; $f = Get-HGBenchScript
    $running = $false; $exit = $null
    if ($b -and $b.proc) { $running = -not $b.proc.HasExited; if (-not $running) { try { $exit = $b.proc.ExitCode } catch { } } }
    # Run-Benchmark.ps1 writes no progress file: estimate from elapsed time (CPU ~25 s, disk ~20 s, GPU ~20 s)
    $prog = $null
    if ($running) {
        $el = ([DateTime]::Now - $b.started).TotalSeconds
        $step = if ($el -lt 25) { 'CPU test' } elseif ($el -lt 45) { 'Disk test (C: and {{GAMES_DRIVE}})' } else { 'Graphics card test' }
        $prog = [ordered]@{ pct = [int][math]::Min(95, $el / 70 * 100); step = $step; elapsedSec = [int]$el }
    } elseif ($b) { $prog = [ordered]@{ pct = 100; step = 'done'; elapsedSec = $null } }
    $res = Read-HGJsonFile (Join-Path $State.AppDir 'bench\results.json')
    $list = @(); if ($res) { if ($res.results) { $list = @($res.results) } else { $list = @($res) } }
    Add-HGBenchScore $list
    $log = Join-Path $State.AppDir 'bench\last-run.log'; $last = $null; if (-not $running -and (Test-Path -LiteralPath $log)) { $last = Get-HGLastJson ([IO.File]::ReadAllText($log)) }
    if ($last) { Add-HGBenchScore @($last) }
    [ordered]@{ ok = $true; available = (Test-Path -LiteralPath $f); running = $running; startedAt = $(if ($b) { $b.started.ToString('s') } else { $null }); exitCode = $exit; progress = $prog; lastRun = $last; results = @($list); scoreFormula = '1000 x geometric mean of (cpuMulti/6000, cpuSingle/1000, diskC_readMBs/3500, diskC_writeMBs/3000, gpuTFLOPS/40); missing parts skipped' }
}
# ================================================================ widget
function Invoke-HGWidget([string]$which) {
    $f = Join-Path $State.AppDir "widget\widget-$which.ps1"
    if (-not (Test-Path -LiteralPath $f)) { return @{ ok = $false; message = 'The widget is not installed yet.' } }
    $r = Invoke-HGCapture (Get-HGPsExe) ('-NoProfile -ExecutionPolicy Bypass -File "' + $f + '"') 20000
    $j = Get-HGLastJson $r.out
    $s = Get-HGSettings; $s.widget.enabled = ($which -eq 'on'); Save-HGSettings $s
    try { [void](Start-HGChildBg 'components' (Join-Path (Get-HGCacheDir) 'components.json')) } catch { }   # components card picks up the change soon
    if ($j) { return [ordered]@{ ok = [bool]$j.ok; running = $j.running; message = $(if ($which -eq 'on') { 'Mini widget is on.' } else { 'Mini widget is off.' }); result = $j } }
    @{ ok = $false; message = 'The widget did not answer.' }
}

# ================================================================ repair
function Invoke-HGElevated([string]$scriptText, [string]$label) {
    # writes a fixed script to app\elevated-<label>.ps1 and asks Windows for admin (UAC prompt on the desktop)
    $f = Join-Path $State.AppDir "elevated-$label.ps1"
    [IO.File]::WriteAllText($f, $scriptText, (New-Object Text.UTF8Encoding($true)))
    Start-Process -FilePath (Get-HGPsExe) -Verb RunAs -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $f + '"') -WindowStyle Hidden
}
function Get-HGComponents {
    $live = Get-HGTelePath 'live.json'
    $age = if (Test-Path -LiteralPath $live) { [int]((Get-Date) - (Get-Item -LiteralPath $live).LastWriteTime).TotalSeconds } else { $null }
    $sens = $null; try { $sens = Get-ScheduledTask -TaskName 'PCManager-Sensors' -ErrorAction Stop } catch { }
    $help = $null; try { $help = Get-ScheduledTask -TaskName 'PCManager-Helper' -ErrorAction Stop } catch { }
    $wm = $null; $widget = [System.Threading.Mutex]::TryOpenExisting('Local\PCManager.Widget', [ref]$wm); if ($wm) { $wm.Dispose() }
    $wInst = Test-Path -LiteralPath (Join-Path $State.AppDir 'widget\Widget.vbs')
    $wEnabled = $false; try { $wEnabled = [bool](Get-HGSettings).widget.enabled } catch { }
    # Game Mode: installed / configured (keep list chosen) / on-off from the last ENGAGE or RESTORE line in its log
    $gmDir = Split-Path $State.GameModePs1 -Parent
    $gmInst = Test-Path -LiteralPath $State.GameModePs1
    $gmCfg = Test-Path -LiteralPath (Join-Path $gmDir 'config.json')
    # Game Mode is a one-shot "close apps" tool: "engaged" = it closed apps since the last boot and nothing was restored after that
    $gmEng = $null; $gmRes = $null
    $gmLog = Join-Path $gmDir 'gamemode.log'
    if (Test-Path -LiteralPath $gmLog) {
        foreach ($l in @(Get-Content -LiteralPath $gmLog -Tail 400 -ErrorAction SilentlyContinue)) {
            if ($l -match '^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\s+(ENGAGE done|restore)') { if ($Matches[3] -eq 'ENGAGE done') { $gmEng = "$($Matches[1])T$($Matches[2])" } else { $gmRes = "$($Matches[1])T$($Matches[2])" } }
        }
    }
    $boot = $null; try { $boot = (Get-HGBoot).ToString('s') } catch { }
    $gmOn = [bool]($gmEng -and (-not $boot -or $gmEng -gt $boot) -and (-not $gmRes -or $gmEng -gt $gmRes))
    $gmState = $(if (-not $gmInst) { 'not-installed' } elseif ($gmOn) { 'engaged' } else { 'idle' })
    [ordered]@{
        server = [ordered]@{ ok = $true; pid = $PID; mode = $(if ($State.Helper) { 'helper (background)' } else { 'window' }); since = $State.Started.ToString('s') }
        helperTask = [ordered]@{ ok = (-not $help); state = $(if ($help) { 'retired logon task still present (re-run the installer)' } else { 'none (started on demand, nothing at sign-in)' }) }
        sensorsTask = [ordered]@{ ok = [bool]$sens; state = $(if ($sens) { "$($sens.State)" } else { 'missing or not visible' }) }
        collector = [ordered]@{ ok = ($age -ne $null -and $age -lt 30); liveAgeSec = $age }
        widget = [ordered]@{ ok = $true; installed = $wInst; running = [bool]$widget; enabled = $wEnabled; state = $(if (-not $wInst) { 'not-installed' } elseif ($widget) { 'on' } else { 'off' }) }
        gameMode = [ordered]@{ ok = $gmInst; installed = $gmInst; configured = $gmCfg; state = $gmState; engaged = $gmOn; lastEngagedAt = $gmEng; lastRestoredAt = $gmRes }
        benchmark = [ordered]@{ ok = (Test-Path -LiteralPath (Get-HGBenchScript)) }
        giftPage = [ordered]@{ ok = (Test-Path -LiteralPath (Join-Path $State.Root 'index.html')); modified = $(try { (Get-Item -LiteralPath (Join-Path $State.Root 'index.html')).LastWriteTime.ToString('s') } catch { $null }) }
        shortcut = [ordered]@{ ok = [bool](Get-HGGiftLnk) }
    }
}
function Invoke-HGRepair {
    $steps = @()
    $c = Get-HGComponents
    # 1. sensors task / collector
    $setup = Get-HGTelePath 'setup-elevated.ps1'
    if (-not $c.sensorsTask.ok) {
        if (Test-Path -LiteralPath $setup) { Start-Process -FilePath (Get-HGPsExe) -Verb RunAs -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "' + $setup + '"'); $steps += 'Sensors task missing: asked Windows for admin to set it up again (click Yes).' }
        else { $steps += 'Sensors task missing and telemetry\setup-elevated.ps1 not found.' }
    } elseif (-not $c.collector.ok) {
        try { Start-ScheduledTask -TaskName 'PCManager-Sensors' -ErrorAction Stop; $steps += 'Started the sensor collector.' }
        catch { Invoke-HGElevated "Stop-ScheduledTask -TaskName 'PCManager-Sensors' -ErrorAction SilentlyContinue; Start-Sleep 2; Start-ScheduledTask -TaskName 'PCManager-Sensors'" 'restart-sensors'; $steps += 'Restarting the sensor collector needs admin: asked Windows (click Yes).' }
    } else {
        try { Stop-ScheduledTask -TaskName 'PCManager-Sensors' -ErrorAction Stop; Start-Sleep -Seconds 2; Start-ScheduledTask -TaskName 'PCManager-Sensors' -ErrorAction Stop; $steps += 'Restarted the sensor collector.' }
        catch { Invoke-HGElevated "Stop-ScheduledTask -TaskName 'PCManager-Sensors' -ErrorAction SilentlyContinue; Start-Sleep 2; Start-ScheduledTask -TaskName 'PCManager-Sensors'" 'restart-sensors'; $steps += 'Restarting the sensor collector needs admin: asked Windows (click Yes).' }
    }
    # 2. helper task
    if (-not $c.helperTask.ok) { $steps += 'An old background logon task is still present; re-run the PC Manager installer to remove it.' }
    # 3. rebuild the gift page
    $py = @((Join-Path $State.DevDir 'AI\ComfyUI\python_embeded\python.exe'), "$env:ProgramFiles\Python315\python.exe") | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (-not $py) { $pyc = Get-Command python.exe -ErrorAction SilentlyContinue; if ($pyc -and $pyc.Source -notlike '*WindowsApps*') { $py = $pyc.Source } }
    $build = Join-Path $State.DevDir 'Developer - Hari\Tools\build-gift-page.py'
    $buildRes = $null
    if ($py -and (Test-Path -LiteralPath $build)) {
        $r = Invoke-HGCapture $py ('-I "' + $build + '"') 60000   # was 120 s; the build takes well under a minute
        $buildRes = [ordered]@{ ok = ($r.exit -eq 0); exit = $r.exit; python = $py; output = (($r.out + $r.err) -split "`r?`n" | Where-Object { $_ } | Select-Object -Last 5) }
        $steps += $(if ($r.exit -eq 0) { 'Rebuilt the PC Manager page.' } else { "Page rebuild failed (exit $($r.exit))." })
    } else { $steps += 'Page builder or Python not found.' }
    Start-Sleep -Seconds 2
    $after = Get-HGComponents
    Write-HGLog ("repair: " + ($steps -join ' | '))
    [ordered]@{ ok = $true; message = ($steps -join ' '); steps = $steps; build = $buildRes; components = $after }
}

# ================================================================ report bundle
function New-HGReportBundle {
    $r = New-HGReport -NoOpen
    $ts = (Get-Date).ToString('yyyy-MM-dd_HHmm')
    $zip = Join-Path $State.Desktop "PC-Health-Report-$ts.zip"
    $tmp = Join-Path $env:TEMP "hg-report-$ts-$PID"
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
        Copy-Item -LiteralPath $r.path -Destination $tmp
        $cd = Get-HGTelePath 'crashes'
        if (Test-Path -LiteralPath $cd) { New-Item -ItemType Directory -Force -Path (Join-Path $tmp 'crashes') | Out-Null; Get-ChildItem -LiteralPath $cd -File | Where-Object { $_.Extension -in '.json', '.csv' } | Copy-Item -Destination (Join-Path $tmp 'crashes') }
        [IO.File]::WriteAllText((Join-Path $tmp 'journal.json'), (ConvertTo-Json -InputObject (Get-HGJournal) -Depth 6), (New-Object Text.UTF8Encoding($false)))
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip }
        [IO.Compression.ZipFile]::CreateFromDirectory($tmp, $zip)
    } finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
    try { Start-Process (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('/select,"' + $zip + '"') } catch { }
    # keep the newest 5 reports on the Desktop, move older ones to app\reports
    try {
        $old = @(Get-ChildItem -LiteralPath $State.Desktop -File -Filter 'PC-Health-Report-*' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -Skip 10)
        if ($old.Count) { $rd = Join-Path $State.AppDir 'reports'; New-Item -ItemType Directory -Force -Path $rd | Out-Null; $old | Move-Item -Destination $rd -Force }
    } catch { Write-HGLog "report rotate: $($_.Exception.Message)" }
    [ordered]@{ ok = $true; path = $r.path; zip = $zip }
}

# ================================================================ routing for the extension endpoints
# returns $true if handled
function Invoke-HGExtRoute($ctx, [string]$method, [string]$ep, $body) {
    try { return (Invoke-HGExtRouteInner $ctx $method $ep $body) }
    catch { Write-HGLog "route $method $ep : $($_.Exception.Message)"; Send-HGJson $ctx @{ ok = $false; error = 'Something went wrong. Details are in server.log.' } 500; return $true }
}
function Invoke-HGExtRouteInner($ctx, [string]$method, [string]$ep, $body) {
    $send = { param($r) $code = 200; if ($r -is [hashtable] -and $r.code) { $code = $r.code; $r.Remove('code') } elseif ($r -is [System.Collections.Specialized.OrderedDictionary] -and $r.Contains('code')) { $code = $r['code']; $r.Remove('code') }; Send-HGJson $ctx $r $code }
    if ($method -eq 'GET') {
        if ($ep.StartsWith('game-art/')) { Send-HGGameArt $ctx $ep.Substring(9); return $true }
        switch ($ep) {
            'history'      { & $send (Get-HGHistory2 $ctx); return $true }
            'sessions'     { & $send (Get-HGSessions); return $true }
            'records'      { & $send (Get-HGRecords); return $true }
            'crashes'      { & $send (Get-HGCrashes2 $ctx); return $true }
            'journal'      { & $send (Get-HGJournal); return $true }
            'settings'     { & $send ([ordered]@{ ok = $true; settings = (Get-HGSettings) }); return $true }
            'projects'     { & $send ([ordered]@{ ok = $true; projects = @(Get-HGProjectList) }); return $true }
            'updates'      { & $send (Get-HGUpdates); return $true }
            'cleanup'      { & $send (Get-HGCleanup); return $true }
            'icons'        { & $send ([ordered]@{ ok = $true; icons = @(Get-HGIcons) }); return $true }
            'bench/status' { if (Get-Command Get-HGBenchStatusExtra -ErrorAction SilentlyContinue) { & $send (Get-HGBenchStatusExtra) } else { & $send (Get-HGBenchStatus) }; return $true }
            'storage'      { & $send (Invoke-HGStorageRoute $ctx); return $true }
            'codestats'    { & $send (Get-HGChildSWR 'codestats' 600 120000); return $true }
            'energy'       { if (Get-Command Get-HGEnergy -ErrorAction SilentlyContinue) { & $send (Get-HGEnergy $ctx); return $true } }
            'games'        { if (Get-Command Get-HGGames -ErrorAction SilentlyContinue) { & $send (Get-HGGamesWithExe); return $true } }
            'components'   { $c = Get-HGChildSWR 'components' 15 30000; if ($c.server) { $c.server = [ordered]@{ ok = $true; pid = $PID; mode = $(if ($State.Helper) { 'helper (background)' } else { 'window' }); since = $State.Started.ToString('s') } }; & $send ([ordered]@{ ok = $true; components = $c }); return $true }
        }
    } elseif ($method -eq 'POST') {
        switch ($ep) {
            'settings'       { & $send (Set-HGSettings $body); return $true }
            'action'         { if ($body -and $body.id -eq 'launch-game') { $r = Invoke-HGLaunchGameExe $body; if ($r) { & $send $r; return $true } } }
            'launch-project' { $id = $null; if ($body -and $body.id -is [string]) { $id = $body.id }; & $send (Invoke-HGLaunchProject $id); return $true }
        }
    }
    # optional add-on modules (Developer - Hari\Tools\gift-modules\*-snippet.ps1), loaded at start only if they parse.
    # A module handles a route by defining  function Invoke-HGExtraRoute<Name>($ctx, $method, $ep, $body)  returning $true.
    # the module route list is fixed at start: look it up once (enumerating function: on every request cost ~15 ms)
    $fns = $State.ExtraRouteFns
    if ($null -eq $fns) { $fns = @(Get-ChildItem function: | Where-Object { $_.Name -like 'Invoke-HGExtraRoute*' } | ForEach-Object Name | Sort-Object); $State.ExtraRouteFns = $fns }
    foreach ($fn in $fns) {
        try { if (& $fn $ctx $method $ep $body) { return $true } } catch { Write-HGLog "module route $fn : $($_.Exception.Message)"; Send-HGJson $ctx @{ ok = $false; error = 'module error' } 500; return $true }
    }
    $false
}

# ================================================================ offline self-check + misc
function Add-HGNet([string]$target, [string]$why) {
    $n = $State.NetLog; if (-not $n) { $n = [hashtable]::Synchronized(@{ counts = @{}; recent = New-Object System.Collections.ArrayList; nonLocal = 0 }); $State.NetLog = $n }
    $n.counts[$target] = 1 + [int]$n.counts[$target]
    $local = $target -like '127.0.0.1:*' -or $target -like 'localhost:*'
    if (-not $local) { $n.nonLocal++; [void]$n.recent.Add([ordered]@{ time = (Get-Date).ToString('s'); target = $target; why = $why }); if ($n.recent.Count -gt 100) { $n.recent.RemoveAt(0) }; Write-HGLog "OUTBOUND $target ($why)" }
}
function Get-HGNetLog { $n = $State.NetLog; if (-not $n) { return [ordered]@{ ok = $true; nonLocal = 0; counts = @{}; recentNonLocal = @() } }; [ordered]@{ ok = $true; since = $State.Started.ToString('s'); nonLocal = $n.nonLocal; counts = $n.counts; recentNonLocal = @($n.recent) } }
function Get-HGLiveFresh {
    $f = Get-HGTelePath 'live.json'
    # parsed once per collector write (keyed by the file time), so polling /api/status does not re-parse the same file
    try {
        $fi = New-Object IO.FileInfo($f)
        if (-not $fi.Exists -or ([DateTime]::UtcNow - $fi.LastWriteTimeUtc).TotalSeconds -gt 5) { return $null }
        $e = $State.Cache['livefresh']
        if ($e -and $e.Ticks -eq $fi.LastWriteTimeUtc.Ticks) { return $e.V }
        $v = Read-HGJsonFile $f
        # repaired once here, before it is shared: repairing the cached object on every request raced between runspaces
        if ($v) { try { Repair-HGPct $v } catch { }; $State.Cache['livefresh'] = @{ Ticks = $fi.LastWriteTimeUtc.Ticks; V = $v } }
        return $v
    } catch { return $null }
}
function Invoke-HGInternetTest {
    Add-HGNet '1.1.1.1:443' 'Test my internet (clicked)'
    $net = Test-HGNet
    Add-HGNet 'dns:www.microsoft.com' 'Test my internet (clicked)'
    $dns = $false; try { $dns = @([System.Net.Dns]::GetHostAddresses('www.microsoft.com')).Count -gt 0 } catch { }
    $State.Cache.Remove('health')
    [ordered]@{ ok = $true; internet = $net; dns = $dns; message = $(if ($net -and $dns) { 'Internet works.' } elseif ($net) { 'Connected, but website names are not resolving. Try "Flush DNS".' } else { 'No internet connection. Check the cable/Wi-Fi and restart the router.' }) }
}
function Invoke-HGFanProfile($body) {
    $f = Join-Path $State.AppDir 'fans\Set-FanProfile.ps1'
    if (-not (Test-Path -LiteralPath $f)) { return @{ ok = $false; message = 'Fan profiles are not installed yet.' } }
    $p = $null; if ($body -and $body.profile -is [string]) { $p = $body.profile }
    if (-not $p -or $p -notmatch '\A[A-Za-z0-9-]{1,30}\z') { return @{ ok = $false; message = 'Bad profile name.'; code = 400 } }
    $r = Invoke-HGCapture (Get-HGPsExe) ('-NoProfile -ExecutionPolicy Bypass -File "' + $f + '" -Profile ' + $p) 30000
    $j = Get-HGLastJson $r.out
    if ($j) { return [ordered]@{ ok = [bool]$j.ok; message = $(if ($j.message) { $j.message } else { "Fan profile: $p" }); result = $j } }
    @{ ok = ($r.exit -eq 0); message = $(if ($r.exit -eq 0) { "Fan profile set to $p." } else { 'Fan profile could not be set.' }) }
}
function Get-HGSha256([string]$s) { $h = [Security.Cryptography.SHA256]::Create(); -join ($h.ComputeHash([Text.Encoding]::UTF8.GetBytes($s)) | ForEach-Object { $_.ToString('x2') }) }

# ---- launch-game (index-only request + optional stamp). games.json entries: launch = {kind:'uri', uri} | {kind:'exe', exe, args} | null.
#      URIs: fixed prefix allow-list. Exes: MinecraftLauncher.exe only (no per-game titles or arguments are kept in server code),
#      existing, under Program Files / Program Files (x86) / C:\Riot Games. Nothing from the client except the index.
function Get-HGGameLaunch($g) {
    $l = $g.launch
    if (-not $l -and $g.launchUri) { $l = [pscustomobject]@{ kind = 'uri'; uri = $g.launchUri } }
    if (-not $l) { return $null }
    if ("$($l.kind)" -eq 'uri') {
        $u = "$($l.uri)"
        if ($u.Length -le 512 -and $u -notmatch '[\s"''<>|^`\x00-\x1f]' -and $u -match '^(steam://rungameid/|com\.epicgames\.launcher://apps/|battlenet://|uplay://launch/)') { return @{ file = $u; args = $null } }
        return $null
    }
    if ("$($l.kind)" -eq 'exe') {
        try { $full = [IO.Path]::GetFullPath("$($l.exe)") } catch { return $null }
        $roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, 'C:\Riot Games') | Where-Object { $_ } | ForEach-Object { $_.TrimEnd('\') + '\' }
        if (-not ($roots | Where-Object { $full.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) })) { return $null }
        if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { return $null }
        $leaf = [IO.Path]::GetFileName($full)
        if ($leaf -ieq 'MinecraftLauncher.exe') { return @{ file = $full; args = $null } }
    }
    $null
}
function Invoke-HGLaunchGameExe($body) {
    if (-not (Get-Command Read-HGGameList -ErrorAction SilentlyContinue)) { return @{ ok = $false; message = 'The games list is not available.'; code = 404 } }
    $list = Read-HGGameList
    if (-not $list -or $list.games.Count -eq 0) { return @{ ok = $false; message = 'No games found yet.'; code = 404 } }
    $idx = -1; $v = $body.game
    if (($v -is [int] -or $v -is [long]) -and $v -ge 0 -and $v -lt $list.games.Count) { $idx = [int]$v }
    if ($idx -lt 0) { return @{ ok = $false; message = 'Unknown game.'; code = 400 } }
    if ($body.stamp -and [string]$body.stamp -ne $list.stamp) { return @{ ok = $false; message = 'The games list just changed. Refresh and try again.'; code = 409 } }
    $g = $list.games[$idx]; $name = "$($g.name)"; if (-not $name) { $name = 'the game' }
    $x = Get-HGGameLaunch $g
    if (-not $x) { Write-HGLog "launch-game $idx ($name) refused"; return @{ ok = $false; message = "$name can't be started from here." } }
    try { if ($x.args) { Start-Process -FilePath $x.file -ArgumentList $x.args } else { Start-Process -FilePath $x.file } }
    catch { Write-HGLog "launch-game $idx : $($_.Exception.Message)"; return @{ ok = $false; message = "Couldn't start $name. Is its launcher installed?" } }
    Write-HGLog "launch-game $idx ($name)"
    [ordered]@{ ok = $true; message = "Starting $name..." }
}
function Get-HGGamesWithExe {
    $r = Get-HGGames
    try { if ($r.games) { $list = Read-HGGameList; foreach ($o in $r.games) { if ($list -and $o.index -lt $list.games.Count) { $o.canLaunch = [bool](Get-HGGameLaunch $list.games[$o.index]) } } } } catch { Write-HGLog "games flag: $($_.Exception.Message)" }
    $r
}
function Send-HGGameArt($ctx, [string]$name) {
    $name = [Uri]::UnescapeDataString($name)
    if ($name -notmatch '^[\w.-]+\.(jpe?g|png|webp)$' -or $name.Contains('..')) { Send-HGJson $ctx @{ ok = $false; message = 'bad name' } 400; return }
    $dir = Join-Path $State.Profile 'Pictures\Wallpapers\game-art'
    $p = Join-Path $dir $name
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { Send-HGJson $ctx @{ ok = $false; message = 'not found' } 404; return }
    $ct = switch -regex ($name) { '\.png$' { 'image/png' } '\.webp$' { 'image/webp' } default { 'image/jpeg' } }
    Send-HGBytes $ctx 200 $ct ([IO.File]::ReadAllBytes($p))
}
function Invoke-HGPhoneScript([string]$which) {
    $f = Join-Path $State.AppDir "phone\$which.ps1"
    if (-not (Test-Path -LiteralPath $f)) { return @{ ok = $false; message = 'The phone companion is not installed.' } }
    $r = Invoke-HGCapture (Get-HGPsExe) ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $f + '"') 60000
    $j = Get-HGLastJson $r.out
    if ($j) { return $j }
    Write-HGLog "$which : exit $($r.exit) no JSON"
    @{ ok = $false; message = 'The phone tool did not answer.' }
}
# ---- heavy read-only work in a short-lived child process (keeps the background helper small)
function Invoke-HGChild([string]$what, [int]$ms = 90000) {
    $r = Invoke-HGCapture (Get-HGPsExe) ('-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $State.AppDir 'run-child.ps1') + '" -What ' + $what) $ms
    if ($r.timedOut) { return @{ ok = $false; error = "$what timed out" } }
    try { return ($r.out | ConvertFrom-Json) } catch { Write-HGLog "child $what : bad output (exit $($r.exit))"; return @{ ok = $false; error = "$what failed" } }
}
# ---- stale-while-revalidate for slow child results: the last good result lives in app\cache\<what>.json.
# A request always gets the saved copy at once; when it is older than $freshSec a hidden child refreshes the file
# in the background (one at a time per kind). Only the very first call (no saved copy yet) waits for the child.
function Get-HGCacheDir { $d = Join-Path $State.AppDir 'cache'; if (-not [IO.Directory]::Exists($d)) { [void][IO.Directory]::CreateDirectory($d) }; $d }
function Start-HGChildBg([string]$what, [string]$outFile) {
    $k = "bg|$what"; $p = $State.Cache[$k]
    if ($p) { try { if (-not $p.HasExited -and ([DateTime]::Now - $p.StartTime).TotalMinutes -lt 10) { return $false } } catch { } }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = Get-HGPsExe
    $psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $State.AppDir 'run-child.ps1') + '" -What ' + $what + ' -OutFile "' + $outFile + '"'
    $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
    try { $State.Cache[$k] = [System.Diagnostics.Process]::Start($psi); return $true } catch { Write-HGLog "child bg $what : $($_.Exception.Message)"; return $false }
}
function Get-HGChildSWR([string]$what, [double]$freshSec, [int]$ms = 180000) {
    $file = Join-Path (Get-HGCacheDir) "$what.json"
    $fi = New-Object IO.FileInfo($file)
    if (-not $fi.Exists) {
        # first ever call: run now and keep the result (child writes the file itself, atomically)
        $r = Invoke-HGCapture (Get-HGPsExe) ('-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $State.AppDir 'run-child.ps1') + '" -What ' + $what + ' -OutFile "' + $file + '"') $ms
        $fi.Refresh()
        if (-not $fi.Exists) { if ($r.timedOut) { return @{ ok = $false; error = "$what timed out" } }; return @{ ok = $false; error = "$what failed" } }
    }
    $mk = "swr|$what"; $e = $State.Cache[$mk]
    if (-not $e -or $e.Ticks -ne $fi.LastWriteTimeUtc.Ticks) {
        $v = Read-HGJsonFile $file
        if ($null -eq $v) { return (Invoke-HGChild $what $ms) }
        $e = @{ Ticks = $fi.LastWriteTimeUtc.Ticks; V = $v }; $State.Cache[$mk] = $e
    }
    $age = ([DateTime]::UtcNow - $fi.LastWriteTimeUtc).TotalSeconds
    $refreshing = $false
    if ($age -gt $freshSec) { $refreshing = Start-HGChildBg $what $file; if (-not $refreshing) { $bp = $State.Cache["bg|$what"]; try { $refreshing = $bp -and -not $bp.HasExited } catch { } } }
    $v = $e.V
    if ($v -is [psobject] -and $v -isnot [array]) {
        $v | Add-Member -NotePropertyName cacheAgeSec -NotePropertyValue ([int]$age) -Force
        $v | Add-Member -NotePropertyName refreshing -NotePropertyValue ([bool]$refreshing) -Force
    }
    $v
}
function Invoke-HGStorageRoute($ctx) {
    $rf = (Get-HGQuery $ctx 'refresh') -eq '1'
    if ($rf) {
        # explicit "scan again": run now (waits) and save the result for everyone else
        $file = Join-Path (Get-HGCacheDir) 'storage.json'
        $r = Invoke-HGCapture (Get-HGPsExe) ('-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $State.AppDir 'run-child.ps1') + '" -What storage-refresh -OutFile "' + $file + '"') 180000
        if ($r.timedOut) { return @{ ok = $false; error = 'storage scan timed out' } }
    }
    # 60 s cap on the first-ever scan (a scan takes about 11 s); later calls answer from the saved copy at once
    $v = Get-HGChildSWR 'storage' 1800 60000
    if (-not $v -or -not $v.ok) { return $v }
    if ($v.PSObject.Properties['folders']) { try { $v | Add-Member -NotePropertyName folders -NotePropertyValue @(ConvertTo-HGNoTitleStorage $v.folders) -Force } catch { Write-HGLog "storage title scrub: $($_.Exception.Message)"; $v | Add-Member -NotePropertyName folders -NotePropertyValue @() -Force } }
    # drive free space and the daily history row are cheap: always live, never from the cached scan
    if (Get-Command Get-HGStorageDrives -ErrorAction SilentlyContinue) {
        try {
            $dr = @(Get-HGStorageDrives)
            if ($dr.Count) { $v | Add-Member -NotePropertyName drives -NotePropertyValue $dr -Force; $v | Add-Member -NotePropertyName history -NotePropertyValue @(Update-HGStorageHistory $dr) -Force }
        } catch { Write-HGLog "storage live drives: $($_.Exception.Message)" }
    }
    $v | Add-Member -NotePropertyName cached -NotePropertyValue (-not $rf) -Force
    $v
}
# read a file the collector may be writing (shared read/write/delete, never locks it)
function Read-HGShared([string]$path) {
    $fs = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
    try { $sr = New-Object IO.StreamReader($fs); $sr.ReadToEnd() } finally { $fs.Dispose() }
}