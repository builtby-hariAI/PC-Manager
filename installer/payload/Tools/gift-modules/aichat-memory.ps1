# {{AI_NAME}} memory step ("the loop"): learns durable facts from saved chats into 02 Areas\Me\Profile.md.
# Runs hidden. Started by:
#   - PC Manager helper after a saved chat:   -Mode AfterChat  (waits until the chat has been quiet for 5 min)
#   - task PCManager-Memory at 3:30 AM:        -Mode Nightly    (ingests Continue sessions first, then learns)
#   - by hand / tests:                         -Mode Learn [-TestRoot <folder>] [-ChatFile <file>]
# Skips while Game Mode is on or a fullscreen app/game runs. HARD RULE (Hari): this script NEVER starts Ollama and NEVER loads a model.
# It only runs while {{OWNER_PLAIN}}'s own use keeps the chat model loaded; otherwise it leaves state\pending-memory.json and exits quietly
# (AI\Launchers\Run-PendingAI.ps1 runs it again when they wake the AI). Test switch: env HG_AI_ASSUME_UNLOADED=1. Nothing leaves 127.0.0.1. All logic lives in aichat-server-snippet.ps1 (dot-sourced).
param(
    [ValidateSet('AfterChat', 'Nightly', 'Learn')][string]$Mode = 'Learn',
    [string]$TestRoot,       # test: profile, store, wiki\me, log, chats and state all live under this folder
    [string]$ChatFile,       # test: learn from this one file only
    [switch]$NoIngest
)
$ErrorActionPreference = 'Stop'
$Dev = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))   # gift-modules -> Tools -> Developer - Hari -> Developer
$AppDir = Join-Path $Dev 'Start Here\app'
$CacheDir = Join-Path $AppDir 'cache'
if (-not (Test-Path -LiteralPath $CacheDir)) { [void](New-Item -ItemType Directory -Path $CacheDir -Force) }

# minimal stand-ins for the helper's library, so the snippet's functions run here too
$ol = Join-Path $Dev 'AI\Ollama\Program\ollama.exe'; if (-not (Test-Path -LiteralPath $ol)) { $ol = $null }
$State = [hashtable]::Synchronized(@{ DevDir = $Dev; AppDir = $AppDir; Cache = [hashtable]::Synchronized(@{}); Launchers = (Join-Path $Dev 'AI\Launchers'); GameModePs1 = (Join-Path $Dev 'Game Mode\GameMode.ps1'); Ollama = $ol; Telemetry = (Join-Path $AppDir 'telemetry'); LogPath = (Join-Path $CacheDir 'aichat-memory.log') })
if ($TestRoot) { $State.LogPath = Join-Path $TestRoot 'aichat-memory.log' }
function Write-HGLog([string]$msg) {
    try {
        $p = $State.LogPath
        if ((Test-Path $p) -and ((Get-Item $p).Length -gt 300KB)) { Set-Content -Path $p -Value (Get-Content $p -Tail 200) -Encoding UTF8 }
        Add-Content -Path $p -Value ("{0:yyyy-MM-dd HH:mm:ss}  [{1}] {2}" -f (Get-Date), $Mode, $msg) -Encoding UTF8
    } catch { }
}
function Save-HGFileAtomic([string]$path, [string]$text) {
    $tmp = "$path.tmp-$PID"
    [IO.File]::WriteAllText($tmp, $text, (New-Object Text.UTF8Encoding($false)))
    try { if ([IO.File]::Exists($path)) { [IO.File]::Replace($tmp, $path, [NullString]::Value) } else { [IO.File]::Move($tmp, $path) } }
    catch { try { [IO.File]::Copy($tmp, $path, $true) } finally { try { [IO.File]::Delete($tmp) } catch { } } }
}
function Get-HGBoot { (Get-CimInstance Win32_OperatingSystem).LastBootUpTime }
function Get-HGLiveFresh {
    $f = Join-Path $State.Telemetry 'live.json'
    try { $fi = New-Object IO.FileInfo($f); if (-not $fi.Exists -or ([DateTime]::UtcNow - $fi.LastWriteTimeUtc).TotalSeconds -gt 10) { return $null }; [IO.File]::ReadAllText($f) | ConvertFrom-Json } catch { $null }
}
function Test-HGPort([int]$port, [int]$ms = 300) {
    $c = New-Object System.Net.Sockets.TcpClient
    try { $iar = $c.BeginConnect('127.0.0.1', $port, $null, $null); return ($iar.AsyncWaitHandle.WaitOne($ms) -and $c.Connected) } catch { return $false } finally { $c.Close() }
}
# ---- hard rule: never start Ollama or load a model; only use one {{OWNER_PLAIN}} already woke
$PendingDir = Join-Path $PSScriptRoot 'state'
$PendingFile = Join-Path $PendingDir 'pending-memory.json'
function Test-HGModelLoaded([string]$model) {
    if ($env:HG_AI_ASSUME_UNLOADED -eq '1') { return $false }
    if (-not (Test-HGPort 11434 400)) { return $false }
    try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/ps' -TimeoutSec 2 -UseBasicParsing; return (@($r.models | Where-Object { $_.name -eq $model -or $_.model -eq $model }).Count -gt 0) } catch { return $false }
}
function Set-HGMemPending([string]$why) {
    try {
        if (-not (Test-Path -LiteralPath $PendingDir)) { [void](New-Item -ItemType Directory -Path $PendingDir -Force) }
        [IO.File]::WriteAllText($PendingFile, (ConvertTo-Json -Compress -InputObject ([ordered]@{ mode = $Mode; markedAt = (Get-Date).ToString('s'); reason = $why })), (New-Object Text.UTF8Encoding($false)))
    } catch { }
    Write-HGLog "pending: $why (marker left, runs when {{OWNER_PLAIN}} wakes the AI)"
}
function Get-HGSettings {
    $d = [ordered]@{ ui = [ordered]@{} }
    try { $s = [IO.File]::ReadAllText((Join-Path $AppDir 'settings.json')) | ConvertFrom-Json; if ($s.ui) { foreach ($p in $s.ui.PSObject.Properties) { if ($null -ne $p.Value) { $d.ui[$p.Name] = $p.Value } } } } catch { }
    $d
}
function Get-HGCached([string]$key, [double]$ttl, [scriptblock]$make) { & $make }
function Get-HGPsExe { Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe' }
function Add-HGNet { }

$script:HGAIMemTestRoot = $null
if ($TestRoot) { $script:HGAIMemTestRoot = [IO.Path]::GetFullPath($TestRoot) }
. (Join-Path $PSScriptRoot 'aichat-server-snippet.ps1')

# one learner at a time
$mx = New-Object System.Threading.Mutex($false, 'Local\PCManagerMemoryLearner')
$have = $false; try { $have = $mx.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $have = $true }
if (-not $have) { Write-HGLog 'another learner is running, exiting'; exit 0 }

$P = Get-HGAIMemPaths
$set = Get-HGAIChatSettings
if (-not $set.memory -and -not $TestRoot) { Write-HGLog 'memory is off in Settings'; exit 0 }
try { Initialize-HGAIChatNative } catch { }

function Wait-HGQuiet {
    # AfterChat: wait until the last saved chat is 5 min old and nobody is gaming (give up after 3 h)
    $until = (Get-Date).AddHours(3)
    while ((Get-Date) -lt $until) {
        $last = $null; try { $last = [datetime]::Parse([IO.File]::ReadAllText($P.lastChat).Trim()) } catch { }
        $quiet = (-not $last) -or ((Get-Date) - $last).TotalSeconds -ge 300
        $g = Test-HGAIChatGaming
        if (-not (Test-HGModelLoaded $set.model)) { return $false }   # unloaded while waiting: never reload it
        if ($quiet -and -not $g) { return $true }
        Start-Sleep -Seconds $(if ($g) { 60 } else { 15 })
    }
    $false
}

# ---------- Continue (VS Code) sessions -> 00 Inbox\Chats (read-only copy, cleaned)
function Invoke-HGContinueIngest {
    $dir = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.continue\sessions'
    if (-not (Test-Path -LiteralPath $dir)) { return 0 }
    $stFile = $P.state; $mstate = @{}
    try { $o = [IO.File]::ReadAllText($stFile) | ConvertFrom-Json; foreach ($pp in $o.PSObject.Properties) { $mstate[$pp.Name] = $pp.Value } } catch { }
    $n = 0
    foreach ($f in Get-ChildItem -LiteralPath $dir -Filter *.json -File -ErrorAction SilentlyContinue) {
        if ($f.Name -ieq 'sessions.json' -or $f.Length -gt 20MB) { continue }
        $key = 'continue:' + $f.BaseName
        if ($mstate[$key] -and [long]$mstate[$key] -ge $f.LastWriteTimeUtc.Ticks) { continue }
        $j = $null; try { $j = [IO.File]::ReadAllText($f.FullName) | ConvertFrom-Json } catch { continue }
        $hist = @($j.history); if (-not $hist.Count) { $mstate[$key] = $f.LastWriteTimeUtc.Ticks; continue }
        $all = ''
        $sb = New-Object System.Text.StringBuilder
        foreach ($h in $hist) {
            $m = $h.message; if (-not $m) { $m = $h }
            $role = "$($m.role)"; if ($role -notin 'user', 'assistant') { continue }
            $c = $m.content
            if ($c -isnot [string]) { $c = (@($c) | ForEach-Object { if ($_.type -eq 'text') { $_.text } }) -join "`n" }
            $c = "$c"
            # cleaned: big code blocks dropped, long messages cut, secrets redacted
            $c = [regex]::Replace($c, '(?s)```[^\n]*\n(.{1500,}?)```', '```' + "`n[long code left out]`n" + '```')
            if ($c.Length -gt 4000) { $c = $c.Substring(0, 4000) + ' [...]' }
            $c = Protect-HGAIMemText $c
            $all += $c
            [void]$sb.Append($(if ($role -eq 'user') { "**{{OWNER_PLAIN}}**`n`n" } else { "**Continue (VS Code)**`n`n" })).Append($c.Trim()).Append("`n`n")
        }
        # work-confidential guard: skip sessions about their employer's systems entirely
        if ("$($j.workspaceDirectory) $all" -match '(?i)confidential|internal only|client data') { Write-HGLog "continue $($f.BaseName): skipped (looks work-related)"; $mstate[$key] = $f.LastWriteTimeUtc.Ticks; continue }
        $title = "$($j.title)"; if (-not $title -or $title -eq 'New Session') { $title = 'VS Code chat' }
        $slug = (($title.ToLower() -replace '[^a-z0-9]+', ' ').Trim() -split ' ' | Where-Object { $_ } | Select-Object -First 6) -join '-'
        $date = $f.LastWriteTime.ToString('yyyy-MM-dd')
        if (-not (Test-Path -LiteralPath $P.chats)) { [void](New-Item -ItemType Directory -Path $P.chats -Force) }
        $sid = ("$($j.sessionId)" -replace '[^A-Za-z0-9-]', ''); if (-not $sid) { $sid = $f.BaseName }
        $out = Join-Path $P.chats ("$date-continue-$slug.md")
        $existing = Get-ChildItem -LiteralPath $P.chats -Filter '*-continue-*.md' -File -ErrorAction SilentlyContinue | Where-Object { (Get-Content -LiteralPath $_.FullName -TotalCount 6) -match [regex]::Escape("continue_session: $sid") } | Select-Object -First 1
        if ($existing) { $out = $existing.FullName }
        $head = "---`ntags: [chat, continue]`ndate: $date`ncontinue_session: $sid`n---`n# VS Code chat: $(Protect-HGAIMemText $title)`n`n_Copied from Continue in VS Code (read-only copy, cleaned)._`n`n"
        Save-HGFileAtomic $out ($head + $sb.ToString())
        $mstate[$key] = $f.LastWriteTimeUtc.Ticks; $n++
    }
    Save-HGFileAtomic $stFile (ConvertTo-Json -InputObject $mstate -Depth 3)
    $n
}

# ---------- learn from chats that changed since the last run
function Invoke-HGLearn {
    $stFile = $P.state; $mstate = @{}
    try { $o = [IO.File]::ReadAllText($stFile) | ConvertFrom-Json; foreach ($pp in $o.PSObject.Properties) { $mstate[$pp.Name] = $pp.Value } } catch { }
    $files = @()
    if ($ChatFile) { $files = @(Get-Item -LiteralPath $ChatFile) }
    elseif (Test-Path -LiteralPath $P.chats) { $files = @(Get-ChildItem -LiteralPath $P.chats -Filter *.md -File | Sort-Object LastWriteTime | Select-Object -Last 40) }
    $tot = @{ added = 0; updated = 0; files = 0 }
    foreach ($f in $files) {
        $rel = $f.FullName; if ($rel.StartsWith($P.base + '\', [StringComparison]::OrdinalIgnoreCase)) { $rel = $rel.Substring($P.base.Length + 1) }
        $rel = $rel -replace '\\', '/'
        $text = [IO.File]::ReadAllText($f.FullName)
        $done = 0; if ($mstate['learn:' + $rel]) { $done = [int]$mstate['learn:' + $rel] }
        if ($done -gt $text.Length) { $done = 0 }
        if ($text.Length - $done -lt 20) { continue }
        $new = $text.Substring($done)
        # only what {{OWNER_PLAIN}} said; paragraphs they mark "don't remember" are dropped before the model sees them
        $parts = New-Object System.Collections.ArrayList; $who = $null
        foreach ($para in ($new -split "(?:\r?\n){2,}")) {
            if ($para -match '^\*\*{{OWNER_PLAIN}}\*\*') { $who = 'me'; continue }
            if ($para -match '^\*\*({{AI_NAME}}|Continue)') { $who = 'ai'; continue }
            if ($who -eq 'me' -and $para.Trim() -and $para -notmatch '(?i)don.?t (remember|save|store)|do not (remember|save|store)|forget (this|that)|off the record' -and $para.Trim() -ne '[forgotten]') { [void]$parts.Add($para.Trim()) }
        }
        # "Get to know me" rounds (vault skill): "- Q: ..." / "A: ..." lines instead of **{{OWNER_PLAIN}}** blocks
        if (-not $parts.Count -and $new -match '(?m)^\s*-?\s*Q::?\s') {
            $lq = $null
            foreach ($ln in ($new -split "`r?`n")) {
                if ($ln -match '^\s*-?\s*Q::?\s*(.+)$') { $lq = $Matches[1].Trim() }
                elseif ($ln -match '^\s*-?\s*A::?\s*(.+)$' -and $Matches[1].Trim() -and $Matches[1] -notmatch '(?i)don.?t (remember|save|store)|do not (remember|save|store)|off the record') { [void]$parts.Add("Question: $lq`nHis answer: $($Matches[1].Trim())") }
            }
        }
        $said = ($parts -join "`n`n")
        if ($said.Length -gt 12000) { $said = $said.Substring($said.Length - 12000) }
        $mstate['learn:' + $rel] = $text.Length
        if ($said.Length -lt 15) { continue }
        if (-not (Test-HGModelLoaded $set.model)) { $mstate.Remove('learn:' + $rel); Save-HGFileAtomic $stFile (ConvertTo-Json -InputObject $mstate -Depth 3); $script:HGMemUnloaded = $true; break }
        $facts = @()
        try { $facts = @(Invoke-HGAIMemExtract $said $set.model) } catch { Write-HGLog "extract $rel : $($_.Exception.Message)"; $mstate.Remove('learn:' + $rel); continue }
        $title = [IO.Path]::GetFileNameWithoutExtension($f.Name)
        $res = Invoke-HGAIMemLocked {
            $list = Read-HGAIMemFacts
            $r = Merge-HGAIMemFacts $list $facts $title $rel
            if ($r.added -or $r.updated) { Save-HGAIMemFacts $list; Write-HGAIMemOutputs $list }
            $r
        }
        Write-HGLog "learned from $rel : $($facts.Count) candidates, $($res.added) new, $($res.updated) updated, $($res.merged) merged, $($res.skipped) skipped"
        if ($res.added -or $res.updated) {
            Add-HGAIMemLog "learn | [[$title]]" ("Learned $($res.added) new and updated $($res.updated) fact(s) in [[Profile]]: " + (($res.texts | ForEach-Object { $_.TrimEnd('.') }) -join '; ') + '.')
        }
        $tot.added += $res.added; $tot.updated += $res.updated; $tot.files++
        Save-HGFileAtomic $stFile (ConvertTo-Json -InputObject $mstate -Depth 3)
    }
    Save-HGFileAtomic $stFile (ConvertTo-Json -InputObject $mstate -Depth 3)
    # Brain Questions: file their answers, then top the list back up to 5 questions aimed at profile gaps
    if (-not $ChatFile -and -not $script:HGMemUnloaded -and (Test-HGModelLoaded $set.model)) {
        try {
            $bq = Update-HGAIMemQuestions $set.model
            Write-HGLog "brain questions: $($bq.filed) answer(s) filed, $($bq.added) new fact(s), $($bq.asked) new question(s)"
            if ($bq.filed) {
                $bul = @("- Filed $($bq.filed) answer(s) from [[Brain Questions]] into [[Profile]] ($($bq.added) new, $($bq.updated) updated).")
                if ($bq.texts.Count) { $bul += '- Learned: ' + (($bq.texts | Select-Object -First 4 | ForEach-Object { $_.TrimEnd('.') }) -join '; ') + '.' }
                if ($bq.flagged.Count) { $bul += '- Flagged for {{OWNER_PLAIN}} (would change a standing fact, not applied): ' + (($bq.flagged | Select-Object -First 3) -join '; ') + '.' }
                Add-HGAIMemLog 'learn | Brain Questions answers' ($bul -join "`n")
            }
            $tot.added += $bq.added; $tot.updated += $bq.updated
        } catch { Write-HGLog "brain questions failed: $($_.Exception.Message)" }
    }
    # make sure Profile.md exists with its (possibly empty) auto section
    if (-not (Test-Path -LiteralPath $P.profile)) { Invoke-HGAIMemLocked { Write-HGAIMemOutputs (Read-HGAIMemFacts) } | Out-Null }
    $tot
}

try {
    Write-HGLog "start (test root: $([bool]$TestRoot))"
    if ($Mode -eq 'AfterChat') { if (-not (Wait-HGQuiet)) { if (-not (Test-HGModelLoaded $set.model)) { Set-HGMemPending 'the AI was turned off before the memory step could run' } else { Write-HGLog 'never got a quiet moment, will learn tonight' }; exit 0 } }
    elseif ($Mode -eq 'Nightly') { $g = Test-HGAIChatGaming; if ($g) { Set-HGMemPending "gaming: $g"; Write-HGLog "skipped: $g (left a marker, it runs when the AI is woken)"; exit 0 } }
    if ($Mode -eq 'Nightly' -and -not $NoIngest -and -not $TestRoot) { $n = Invoke-HGContinueIngest; Write-HGLog "continue sessions ingested: $n" }
    # HARD RULE: never start Ollama or load a model here. Not loaded by {{OWNER_PLAIN}} = leave a marker and stop.
    if (-not (Test-HGModelLoaded $set.model)) { Set-HGMemPending 'the AI is not on'; exit 0 }
    $r = Invoke-HGLearn
    if ($script:HGMemUnloaded) { Set-HGMemPending 'the AI was turned off part way through' } else { try { Remove-Item -LiteralPath $PendingFile -Force -ErrorAction SilentlyContinue } catch { } }
    Write-HGLog "done: $($r.files) chat(s), $($r.added) new, $($r.updated) updated"
} catch { Write-HGLog "failed: $($_.Exception.Message) at $($_.InvocationInfo.ScriptLineNumber): $($_.InvocationInfo.Line.Trim())"; exit 1 }
finally {
    try { $mx.ReleaseMutex() } catch { }
}
