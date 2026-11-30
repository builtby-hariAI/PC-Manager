# PC Manager add-on: "{{AI_NAME}}" chat (aichat.js). Talks ONLY to the local Ollama on 127.0.0.1:11434.
# Nothing leaves 127.0.0.1. Generation runs in its own background runspace (never in the helper's request pool),
# the page polls for tokens as they stream in.
#
# Routes (after the shell's token/origin checks, via Invoke-HGExtraRoute*):
#   GET  /api/ai/status                         -> { ok, ollama:'ready'|'starting'|'off'|'missing', warm, model, modelInstalled, enabled, saveChats, gaming }
#   POST /api/ai/start                          -> starts Ollama hidden (manual Start button)
#   POST /api/ai/warm                           -> auto: starts Ollama hidden and loads the model (keep_alive 30m); skipped while gaming
#   POST /api/ai/chat { messages:[{role,content}], mode:'chat'|'log', conv }   -> { ok, id, state }   (body under 4 KB)
#   POST /api/ai/chat { op:'begin' } / { op:'part', id, i, data } / { op:'end', id }   -> same, for long histories (1000-char parts)
#   POST /api/ai/chat { op:'stop', id }         -> stops a running answer
#   GET  /api/ai/chat/poll?id=&from=            -> { ok, state:'starting'|'running'|'done'|'stopped'|'error', text (new text since 'from'), len, sources, result (log mode), message }
#   POST /api/ai/open-note { path }             -> opens a vault .md note (Obsidian if installed, else the default app)
#   GET  /api/ai/memory/today                   -> { ok, enabled, review, count, facts:[{id,text,category,source,learnedAt,status}] } (learned in the last 24 h)
#   POST /api/ai/memory/keep {id} | /forget {id} | /edit {id,text} | /forget-all {confirm:'FORGET'}
# Settings (settings.json ui keys): ai.chat.enabled (true), ai.chat.model, ai.chat.saveChats (true), ai.memory.enabled (true), ai.memory.review (true).
# Saved chats: <vault>\00 Inbox\Chats\YYYY-MM-DD-<slug>.md (obvious secrets redacted). "The loop": after 5 min idle the
# memory step (aichat-memory.ps1, hidden child) learns facts into 02 Areas\Me\Profile.md; nightly via task PCManager-Memory.

function Get-HGAIChatVault { Join-Path $State.DevDir '{{AI_NAME}}' }
function Get-HGAIChatDefaultModel { '{{CHAT_MODEL}}' }

function Get-HGAIChatStore {
    $s = $State.Cache['aichat.store']
    if ($s) { return $s }
    [Threading.Monitor]::Enter($State.Cache.SyncRoot)
    try {
        $s = $State.Cache['aichat.store']
        if (-not $s) { $s = [hashtable]::Synchronized(@{ jobs = [hashtable]::Synchronized(@{}); uploads = [hashtable]::Synchronized(@{}); convs = [hashtable]::Synchronized(@{}); startAt = $null; warm = $null }); $State.Cache['aichat.store'] = $s }
    } finally { [Threading.Monitor]::Exit($State.Cache.SyncRoot) }
    $s
}

function Get-HGAIChatSettings {
    $ui = $null; try { $ui = (Get-HGSettings).ui } catch { }
    $get = { param($k, $d) if ($ui -and $ui.Contains($k) -and $null -ne $ui[$k]) { $ui[$k] } else { $d } }
    $model = "$(& $get 'ai.chat.model' (Get-HGAIChatDefaultModel))".Trim()
    if ($model -notmatch '^[A-Za-z0-9._:/-]{1,100}$') { $model = Get-HGAIChatDefaultModel }
    # "The loop" (spec, 30 Nov): chats are saved by default and the memory step learns from them
    [ordered]@{ enabled = -not ((& $get 'ai.chat.enabled' $true) -eq $false); model = $model; saveChats = -not ((& $get 'ai.chat.saveChats' $true) -eq $false)
        memory = -not ((& $get 'ai.memory.enabled' $true) -eq $false); review = -not ((& $get 'ai.memory.review' $true) -eq $false) }
}

# ---------------------------------------------------------------- gaming guard (never auto-start the model while gaming)

# ---------------------------------------------------------------- Ollama start / warm
function Test-HGAIChatUp { try { Test-HGPort 11434 300 } catch { $false } }

function Start-HGAIChatOllama {
    $st = Get-HGAIChatStore
    if (Test-HGAIChatUp) { return 'ready' }
    if ($st.startAt -and ((Get-Date) - $st.startAt).TotalSeconds -lt 60) { return 'starting' }
    $exe = $State.Ollama
    if (-not $exe -or -not (Test-Path -LiteralPath $exe)) { return 'missing' }
    # shared "start local AI" helper from the {{AI_NAME}} launcher (hidden, non-blocking, no-op if already up)
    $vbs = Join-Path $State.Launchers 'Start AI.vbs'
    if (Test-Path -LiteralPath $vbs) {
        try {
            Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList @(('"' + $vbs + '"'), '/ollamaonly', '/nowarm') -ErrorAction Stop
            $st.startAt = Get-Date; $st.startedByGift = $true
            Write-HGLog 'aichat: asked the {{AI_NAME}} launcher to start Ollama (hidden)'
            return 'starting'
        } catch { Write-HGLog "aichat launcher: $($_.Exception.Message)" }
    }
    # fallback: start it ourselves the same way
    try {
        # same settings as Launchers\AI Chat (Ollama).cmd; hidden, no window, no tray app
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $exe; $psi.Arguments = 'serve'; $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
        $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
        $psi.WorkingDirectory = Split-Path -Parent $exe
        $psi.EnvironmentVariables['OLLAMA_HOST'] = '127.0.0.1:11434'
        $psi.EnvironmentVariables['OLLAMA_MODELS'] = Join-Path $State.DevDir 'AI\Ollama\Models'
        foreach ($kv in @(@('OLLAMA_FLASH_ATTENTION', '1'), @('OLLAMA_KV_CACHE_TYPE', 'q8_0'))) {
            $v = [Environment]::GetEnvironmentVariable($kv[0], 'User'); if (-not $v) { $v = $kv[1] }
            $psi.EnvironmentVariables[$kv[0]] = $v
        }
        [void][System.Diagnostics.Process]::Start($psi)
        $st.startAt = Get-Date; $st.startedByGift = $true
        Write-HGLog 'aichat: started ollama serve (hidden)'
        try { Add-HGNet '127.0.0.1:11434' 'ai chat start' } catch { }
        return 'starting'
    } catch { Write-HGLog "aichat start ollama: $($_.Exception.Message)"; return 'off' }
}

function Get-HGAIChatStatus {
    $set = Get-HGAIChatSettings; $st = Get-HGAIChatStore
    $up = Test-HGAIChatUp
    $ost = 'off'
    if ($up) { $ost = 'ready' } elseif ($st.startAt -and ((Get-Date) - $st.startAt).TotalSeconds -lt 90) { $ost = 'starting' } elseif (-not $State.Ollama) { $ost = 'missing' }
    $warm = $false; $installed = $null
    if ($up) {
        try { $ai = Get-HGAiStatus; foreach ($m in @($ai.models)) { if ("$($m.name)" -eq $set.model -or "$($m.name)" -eq "$($set.model):latest") { $warm = $true } } } catch { }
        $installed = Get-HGCached 'aichat.tags' 60 {
            $names = @(); try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 2 -UseBasicParsing; $names = @($r.models | ForEach-Object { "$($_.name)" }) } catch { }
            , $names
        }
        if ($st.warm -and $st.warm.state -in 'starting', 'running' -and -not $warm) { $ost = 'starting' }
    }
    $modelOk = $null; if ($installed) { $modelOk = [bool](@($installed) | Where-Object { $_ -eq $set.model -or $_ -eq "$($set.model):latest" }) }
    $gaming = Get-HGAIChatGamingReason
    $lightNow = [bool]($st.lastModel -and ($st.lastModel -ne $set.model -or [int]$st.lastCtx -lt 32768))
    $inGameUse = [bool]($gaming -and $st.lastUserAt -and $st.gameSince -and $st.lastUserAt -gt $st.gameSince)
    # simple state for headers: ready | starting | off | paused (gaming and not running: we won't auto-start it)
    $simple = switch ($ost) { 'ready' { 'ready' } 'starting' { 'starting' } default { if ($gaming) { 'paused' } else { 'off' } } }
    [ordered]@{ ok = $true; state = $simple; ollama = $ost; warm = $warm; model = $set.model; modelInstalled = $modelOk; enabled = $set.enabled; saveChats = $set.saveChats; memory = $set.memory; gaming = $gaming; gameMode = [bool]$gaming; mode = $(if ($lightNow) { 'light' } else { 'normal' }); activeModel = $st.lastModel; ctx = $st.lastCtx; note = $(if ($inGameUse -and $up) { 'Running while you game' } elseif ($lightNow -and $up) { 'Light mode while you game' } else { $null }) }
}

# Background runspace runner: never blocks the helper's 2-runspace request pool, survives pool recycling.
function Start-HGAIChatBg($job, [string]$script, [object[]]$argList) {
    $rs = [runspacefactory]::CreateRunspace(); $rs.ApartmentState = 'MTA'; $rs.Open()
    $ps = [powershell]::Create(); $ps.Runspace = $rs
    [void]$ps.AddScript($script)
    foreach ($a in $argList) { [void]$ps.AddArgument($a) }
    $job.ps = $ps; $job.rs = $rs
    $job.handle = $ps.BeginInvoke()
}

# Shared by warm and chat: wait for Ollama to listen (up to 120 s) then POST one streaming request.
function Get-HGAIChatBgScript { @'
param($job, [string]$bodyJson, [string]$logPath)
$ErrorActionPreference = 'Stop'
function L([string]$m) { try { Add-Content -Path $logPath -Value ("{0:yyyy-MM-dd HH:mm:ss}  aichat: {1}" -f (Get-Date), $m) -Encoding UTF8 } catch { } }
try {
    $deadline = (Get-Date).AddSeconds(120)
    while ($true) {
        if ($job.cancel) { $job.state = 'stopped'; return }
        $c = New-Object System.Net.Sockets.TcpClient
        $ok = $false
        try { $iar = $c.BeginConnect('127.0.0.1', 11434, $null, $null); if ($iar.AsyncWaitHandle.WaitOne(400) -and $c.Connected) { $ok = $true } } catch { } finally { $c.Close() }
        if ($ok) { break }
        if ((Get-Date) -gt $deadline) { $job.state = 'error'; $job.message = "Your AI didn't start. Try the Start button."; return }
        Start-Sleep -Milliseconds 400
    }
    $job.state = 'running'; $job.runAt = Get-Date
    $req = [System.Net.HttpWebRequest]::Create($job.url)
    $req.Method = 'POST'; $req.ContentType = 'application/json'; $req.Timeout = 600000; $req.ReadWriteTimeout = 600000; $req.Proxy = $null
    $job.req = $req
    $bytes = [Text.Encoding]::UTF8.GetBytes($bodyJson)
    $req.ContentLength = $bytes.Length
    $rq = $req.GetRequestStream(); $rq.Write($bytes, 0, $bytes.Length); $rq.Close()
    $resp = $null
    try { $resp = $req.GetResponse() } catch [System.Net.WebException] {
        $er = $_.Exception.Response; $msg = $_.Exception.Message
        if ($er) { try { $msg = (New-Object IO.StreamReader($er.GetResponseStream())).ReadToEnd() } catch { } }
        if ($job.cancel) { $job.state = 'stopped'; return }
        L "ollama error: $msg"
        if ($msg -match 'not found') { $job.message = 'That model is not installed. Pick another one in Settings.' } else { $job.message = 'Your AI hit a problem. Try again in a moment.' }
        $job.state = 'error'; return
    }
    $sr = New-Object IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8)
    $sb = $job.sb
    while ($true) {
        if ($job.cancel) { try { $req.Abort() } catch { }; $job.state = 'stopped'; break }
        $line = $sr.ReadLine()
        if ($null -eq $line) { break }
        if (-not $line.Trim()) { continue }
        $o = $line | ConvertFrom-Json
        if ($o.error) { L "ollama stream error: $($o.error)"; $job.message = 'Your AI hit a problem. Try again in a moment.'; $job.state = 'error'; break }
        $piece = $null
        if ($o.message) { $piece = $o.message.content } elseif ($null -ne $o.response) { $piece = $o.response }
        if ($piece) { [Threading.Monitor]::Enter($sb); try { [void]$sb.Append($piece) } finally { [Threading.Monitor]::Exit($sb) }; $job.len = $sb.Length; if (-not $job.firstAt) { $job.firstAt = Get-Date } }
        if ($o.done) { $job.stats = @{ tokens = $o.eval_count; evalMs = [long]([double]$o.eval_duration / 1e6); loadMs = [long]([double]$o.load_duration / 1e6) }; break }
    }
    try { $sr.Close(); $resp.Close() } catch { }
    if ($job.state -eq 'running') { $job.state = 'done' }
} catch {
    if ($job.cancel) { $job.state = 'stopped' } else { L "bg: $($_.Exception.Message)"; $job.message = 'Your AI stopped answering. Try again.'; $job.state = 'error' }
} finally { $job.endAt = Get-Date }
'@ }

function New-HGAIChatJob([string]$kind) {
    $id = [guid]::NewGuid().ToString('N').Substring(0, 16)
    $job = [hashtable]::Synchronized(@{ id = $id; kind = $kind; state = 'starting'; sb = (New-Object System.Text.StringBuilder); len = 0; cancel = $false; at = Get-Date; url = 'http://127.0.0.1:11434/api/chat' })
    $job
}

function Remove-HGAIChatOld {
    $st = Get-HGAIChatStore
    foreach ($k in @($st.jobs.Keys)) {
        $j = $st.jobs[$k]
        $fin = $j.state -in 'done', 'stopped', 'error'
        $age = ((Get-Date) - $j.at).TotalMinutes
        if (($fin -and $age -gt 15) -or $age -gt 60) {
            if (-not $fin) { $j.cancel = $true; try { if ($j.req) { $j.req.Abort() } } catch { } }
            if ($j.kind -eq 'chat' -and $j.state -eq 'done') { try { Save-HGAIChatTurn $j } catch { } }
            try { if ($j.ps) { $j.ps.Dispose() }; if ($j.rs) { $j.rs.Dispose() } } catch { }
            $st.jobs.Remove($k)
        }
    }
    foreach ($k in @($st.uploads.Keys)) { if (((Get-Date) - $st.uploads[$k].at).TotalMinutes -gt 5) { $st.uploads.Remove($k) } }
    $w = $st.warm
    if ($w -and $w.state -in 'done', 'stopped', 'error' -and $w.ps) { try { $w.ps.Dispose(); $w.rs.Dispose() } catch { }; $w.ps = $null }
}

function Invoke-HGAIChatWarm([switch]$Auto) {
    $set = Get-HGAIChatSettings; $st = Get-HGAIChatStore
    if (-not $set.enabled) { return [ordered]@{ ok = $true; state = 'off'; skipped = 'off'; message = 'AI chat is off in Settings.' } }
    # HARD RULE (Hari, 30 Nov): the AI never starts on its own. Only a tap, a message or Wake may start or load it.
    if ($Auto) { return [ordered]@{ ok = $true; state = 'idle'; skipped = 'manual only'; message = 'Your AI wakes when you tap the orb or press Wake.' } }
    # gaming rule: automatic warms are refused while they games; an explicit request (Wake button, orb click) is allowed in light mode
    if ($Auto) { Initialize-HGAIChatNative; $g = Get-HGAIChatGamingReason; if ($g) { return [ordered]@{ ok = $true; state = 'paused'; skipped = 'gaming'; message = "Not warming your AI while $g." } } }
    else {
        $st.lastUserAt = Get-Date
        # they woke the AI: run anything that waited (weekly note, overnight learning). Run-PendingAI exits at once if nothing is pending, never starts or loads a model itself.
        try { if (-not $State.Cache['pendingAI'] -or ((Get-Date) - $State.Cache['pendingAI']).TotalMinutes -gt 10) { $State.Cache['pendingAI'] = Get-Date; $rp = Join-Path $State.Launchers 'Run-PendingAI.ps1'; if (Test-Path -LiteralPath $rp) { Start-Process -FilePath (Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $rp + '"') -WindowStyle Hidden | Out-Null } } } catch { }
    }
    Remove-HGAIChatOld
    $pick = Get-HGAIChatPick
    $w = $st.warm
    # one warm at a time; refresh keep_alive at most every 5 min
    if ($w -and ($w.state -in 'starting', 'running' -or ($w.state -eq 'done' -and ((Get-Date) - $w.at).TotalMinutes -lt 5 -and "$($w.model)" -eq $pick.model -and [int]$w.ctx -eq [int]$pick.ctx))) { return [ordered]@{ ok = $true; state = $w.state; model = $pick.model; ctx = $pick.ctx; light = [bool]$pick.light } }
    $s = Start-HGAIChatOllama
    if ($s -eq 'missing') { return [ordered]@{ ok = $false; message = 'Ollama is not installed on this PC.' } }
    try { $null = Get-HGAIChatIndex } catch { }   # warm the note index too
    $job = New-HGAIChatJob 'warm'; $job.url = 'http://127.0.0.1:11434/api/generate'; $job.model = $pick.model; $job.ctx = $pick.ctx
    $st.lastModel = $pick.model; $st.lastCtx = $pick.ctx
    $body = ConvertTo-Json -Compress -Depth 6 -InputObject ([ordered]@{ model = $pick.model; prompt = ''; keep_alive = '30m'; options = [ordered]@{ num_ctx = $pick.ctx } })
    $st.warm = $job; $job.state = 'starting'
    Start-HGAIChatBg $job (Get-HGAIChatBgScript) @($job, $body, $State.LogPath)
    [ordered]@{ ok = $true; state = 'starting'; model = $pick.model; ctx = $pick.ctx; light = [bool]$pick.light }
}
# ---------------------------------------------------------------- context: persona, life, PC, notes
function Read-HGAIChatFrontMatter([string]$text) {
    $o = [ordered]@{}
    $m = [regex]::Match($text, '^\uFEFF?\s*---\r?\n(.*?)\r?\n---', 'Singleline')
    if (-not $m.Success) { return $o }
    $last = $null
    foreach ($l in ($m.Groups[1].Value -split "`r?`n")) {
        if ($l -match '^([A-Za-z0-9_]+)\s*:\s*(.*)$') { $last = $Matches[1]; $v = $Matches[2].Trim(); if ($v -ne '') { $o[$last] = $v.Trim('"', "'") } else { $o[$last] = $null } }
        elseif ($last -and $l -match '^\s*-\s+(.+)$') { $cur = @(); if ($o[$last]) { $cur = @($o[$last]) }; $o[$last] = @($cur + $Matches[1].Trim().Trim('"', "'")) }
    }
    $o
}

function Get-HGAIChatDayProps([datetime]$d) {
    $f = Join-Path (Get-HGAIChatVault) ('05 Daily\' + $d.ToString('yyyy-MM-dd') + '.md')
    if (-not (Test-Path -LiteralPath $f)) { return $null }
    $fm = Read-HGAIChatFrontMatter ([IO.File]::ReadAllText($f))
    $parts = @()
    foreach ($k in @('mood', 'energy', 'sleep_hours', 'habits_done', 'workout', 'workout_minutes', 'weight_lb', 'steps', 'work_win', 'learned', 'study_minutes', 'gaming_minutes')) {
        if (-not $fm.Contains($k) -or $null -eq $fm[$k] -or "$($fm[$k])" -eq '' -or "$($fm[$k])" -eq '[]') { continue }
        $v = $fm[$k]; if ($v -is [array]) { $v = $v -join ', ' }
        $v = "$v"; if ($v.Length -gt 120) { $v = $v.Substring(0, 120) + '...' }
        $parts += "$k $v"
    }
    , $parts
}

function Get-HGAIChatLifeText {
    $today = (Get-Date).Date
    $L = New-Object System.Collections.ArrayList
    $tp = Get-HGAIChatDayProps $today
    if ($null -eq $tp) { [void]$L.Add("- Today ($($today.ToString('yyyy-MM-dd'))): nothing logged yet.") }
    elseif (-not @($tp).Count) { [void]$L.Add("- Today ($($today.ToString('yyyy-MM-dd'))): daily note exists, nothing logged in it yet.") }
    else { [void]$L.Add("- Today ($($today.ToString('yyyy-MM-dd'))): " + (@($tp) -join '; ')) }
    $n = 0
    for ($i = 1; $i -le 7; $i++) {
        $d = $today.AddDays(-$i); $p = Get-HGAIChatDayProps $d
        if ($p -and @($p).Count) { [void]$L.Add("- $($d.ToString('ddd yyyy-MM-dd')): " + (@($p) -join '; ')); $n++ }
    }
    if (-not $n) { [void]$L.Add('- Last 7 days: nothing logged yet (they just started tracking).') }
    $L -join "`n"
}

function Get-HGAIChatPcText {
    $s = $null; try { $s = Get-HGStatus } catch { }
    if (-not $s) { return '- PC status not available right now.' }
    $L = @()
    if ($s.cpu) { $L += "- Processor (processor): $($s.cpu.loadPct)% busy" + $(if ($s.cpu.tempC) { ", $($s.cpu.tempC) °C / $([math]::Round([double]$s.cpu.tempC * 9 / 5 + 32)) °F" } else { '' }) }
    if ($s.gpu) { $L += "- Graphics (graphics card): " + $(if ($null -ne $s.gpu.utilPct) { "$($s.gpu.utilPct)% busy" } else { 'load unknown' }) + $(if ($s.gpu.tempC) { ", $($s.gpu.tempC) °C / $([math]::Round([double]$s.gpu.tempC * 9 / 5 + 32)) °F" } else { '' }) + $(if ($s.gpu.vramTotalMB) { ", video memory $($s.gpu.vramUsedMB) of $($s.gpu.vramTotalMB) MB" } else { '' }) }
    if ($s.ram) { $L += "- Memory: $($s.ram.usedGB) of $($s.ram.totalGB) GB used" }
    foreach ($d in @($s.drives)) { if ($d) { $L += "- Drive $($d.letter): $($d.freeGB) GB free of $($d.totalGB) GB" } }
    if ($s.uptime) { $L += "- On for $($s.uptime) since the last restart" }
    try {
        $h = $State.Cache['health']
        if ($h -and $h.V -and $h.V.checks) {
            $bad = @($h.V.checks | Where-Object { $_.status -in 'warn', 'fail' })
            $L += "- Health check: $(@($h.V.checks).Count) checks, $($bad.Count) need attention" + $(if ($bad.Count) { ': ' + (($bad | Select-Object -First 5 | ForEach-Object { "$($_.name) ($($_.value))" }) -join '; ') } else { '' })
        }
    } catch { }
    $L -join "`n"
}

function Get-HGAIChatPersona {
    Get-HGCached 'aichat.persona' 300 {
        $t = $null
        try { $t = [IO.File]::ReadAllText((Join-Path (Get-HGAIChatVault) '10 Wiki\AGENTS.md')) } catch { }
        $p = $null
        if ($t) { $m = [regex]::Match($t, '(?ms)^## Persona\s*\r?\n(.*?)(?=^## )'); if ($m.Success) { $p = $m.Groups[1].Value.Trim() } }
        if (-not $p) { $p = 'You are {{AI_NAME}}, the personal assistant of {{OWNER_PLAIN}}. You run 100% locally on their PC. Talk like a chill friend: short, casual, lead with the answer. Code in fenced blocks. Never make up facts about them. Call them {{OWNER_PLAIN}}, exactly as written. No em or en dashes.' }
        # the line about wiki work does not apply inside the app
        $p = $p -replace '\s*\("{{OWNER_PLAIN}}"\)', '' -replace '\bAlex\b', '{{OWNER_PLAIN}}'
        ($p -replace '(?m)^When you work on the wiki.*$', '').Trim()
    }
}

# Note index: titles, headings, index.md lines and a lowercased body, kept in memory. A FileSystemWatcher (C#, no PS
# event handlers, so pool recycling can't break it) marks it dirty; only changed files are re-read.
function Initialize-HGAIChatNative {
    if ($State.Cache['aichat.watchTried']) { return }
    $State.Cache['aichat.watchTried'] = $true
    try {
        if (-not ('HGAIChatNative' -as [type])) {
            Add-Type -TypeDefinition @'
using System; using System.IO; using System.Runtime.InteropServices;
public static class HGAIChatNative {
    [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
    public static int Quns() { int s = 0; try { if (SHQueryUserNotificationState(out s) != 0) return 0; } catch { return 0; } return s; }
    static FileSystemWatcher w; public static volatile bool Dirty = true; public static volatile bool On = false;
    public static void Start(string path) {
        if (w != null) return;
        w = new FileSystemWatcher(path, "*.md"); w.IncludeSubdirectories = true;
        w.NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite | NotifyFilters.DirectoryName;
        FileSystemEventHandler h = delegate(object s, FileSystemEventArgs e) { Dirty = true; };
        w.Changed += h; w.Created += h; w.Deleted += h;
        w.Renamed += delegate(object s, RenamedEventArgs e) { Dirty = true; };
        w.Error += delegate(object s, ErrorEventArgs e) { Dirty = true; };
        w.InternalBufferSize = 32768; w.EnableRaisingEvents = true; On = true;
    }
}
'@ -ErrorAction Stop
        }
        [HGAIChatNative]::Start((Get-HGAIChatVault))
    } catch { Write-HGLog "aichat watch: $($_.Exception.Message)" }
}

function Get-HGAIChatIndex {
    Initialize-HGAIChatNative
    $idx = $State.Cache['aichat.idx']
    $watchOn = $false; try { $watchOn = [HGAIChatNative]::On } catch { }
    $dirty = $true
    if ($idx) {
        if ($watchOn) { $dirty = [HGAIChatNative]::Dirty } else { $dirty = ((Get-Date) - $idx.at).TotalSeconds -gt 30 }
    }
    if (-not $dirty) { return $idx }
    [Threading.Monitor]::Enter($State.Cache.SyncRoot)
    try {
        if ($watchOn) { [HGAIChatNative]::Dirty = $false }
        $vault = Get-HGAIChatVault
        $old = @{}; if ($idx) { $old = $idx.notes }
        $notes = @{}
        if (Test-Path -LiteralPath $vault) {
            foreach ($f in [IO.Directory]::EnumerateFiles($vault, '*.md', [IO.SearchOption]::AllDirectories)) {
                $rel = $f.Substring($vault.Length + 1)
                if ($rel -match '^(\.|Templates\\|Attachments\\|00 Inbox\\Chats\\|00 Inbox\\Imports\\)') { continue }
                $fi = New-Object IO.FileInfo($f)
                if ($fi.Length -gt 400KB) { continue }
                $o = $old[$rel]
                if ($o -and $o.mt -eq $fi.LastWriteTimeUtc.Ticks) { $notes[$rel] = $o; continue }
                $t = ''; try { $t = [IO.File]::ReadAllText($f) } catch { continue }
                $heads = (@([regex]::Matches($t, '(?m)^#{1,4}\s+(.+)$') | ForEach-Object { $_.Groups[1].Value }) -join ' | ')
                $body = $t; if ($body.Length -gt 30000) { $body = $body.Substring(0, 30000) }
                $notes[$rel] = @{ rel = ($rel -replace '\\', '/'); title = [IO.Path]::GetFileNameWithoutExtension($f); tl = [IO.Path]::GetFileNameWithoutExtension($f).ToLower(); heads = $heads.ToLower(); body = $body.ToLower(); mt = $fi.LastWriteTimeUtc.Ticks; full = $f }
            }
        }
        $ix = @{}
        $it = $notes['10 Wiki\index.md']
        if ($it) {
            foreach ($l in ($it.body -split "`n")) { foreach ($m in [regex]::Matches($l, '\[\[([^\]|#]+)')) { $k = $m.Groups[1].Value.Trim(); if (-not $ix.ContainsKey($k)) { $ix[$k] = $l } } }
        }
        $idx = @{ notes = $notes; index = $ix; at = Get-Date }
        $State.Cache['aichat.idx'] = $idx
    } finally { [Threading.Monitor]::Exit($State.Cache.SyncRoot) }
    $idx
}

function Get-HGAIChatStopWords { @('the', 'and', 'for', 'you', 'your', 'with', 'what', 'how', 'can', 'are', 'was', 'this', 'that', 'have', 'has', 'about', 'from', 'into', 'make', 'want', 'need', 'help', 'please', 'tell', 'give', 'some', 'any', 'like', 'just', 'get', 'should', 'would', 'could', 'does', 'did', 'not', 'but', 'its', 'it''s', 'i''m', 'me', 'my', 'mine', 'our', 'then', 'than', 'also', 'one', 'more', 'most', 'all', 'out', 'use', 'using', 'why', 'when', 'where', 'who', 'which', 'there', 'here', 'they', 'them', 'him', 'her', 'his', 'will', 'let', 'say', 'know', 'think', 'thing', 'things', 'today', 'right', 'now', 'good', 'new') }
function Get-HGAIChatShortWords { @('pc', 'ai', 'gpu', 'cpu', 'ram', 'cs', 'ssd', 'os', 'ui', 'db', 'js', 'py', 'vs', 'rag') }

function Find-HGAIChatNotes([string]$q, [int]$max = 5) {
    $sw = Get-HGAIChatStopWords; $sh = Get-HGAIChatShortWords
    $words = @(([regex]::Split($q.ToLower(), '[^a-z0-9+#]+')) | Where-Object { ($_.Length -ge 3 -and $_ -notin $sw) -or $_ -in $sh } | Select-Object -Unique)
    if (-not $words.Count) { return @() }
    $idx = Get-HGAIChatIndex
    $scored = New-Object System.Collections.ArrayList
    foreach ($n in $idx.notes.Values) {
        if ($n.rel -in '10 Wiki/AGENTS.md', '10 Wiki/index.md', '10 Wiki/log.md') { continue }
        $s = 0.0
        $il = $idx.index[$n.title]; if ($il) { $il = $il.ToLower() }
        foreach ($w in $words) {
            if ($n.tl.Contains($w)) { $s += 6 }
            if ($n.heads.Contains($w)) { $s += 2 }
            if ($il -and $il.Contains($w)) { $s += 3 }
            $c = 0; $p = 0
            while ($c -lt 6) { $p = $n.body.IndexOf($w, $p); if ($p -lt 0) { break }; $c++; $p += $w.Length }
            $s += 0.4 * $c
        }
        if ($n.rel -like '04 Archive/*') { $s *= 0.5 }
        if ($s -ge 3) { [void]$scored.Add(@{ n = $n; s = $s }) }
    }
    @($scored | Sort-Object { $_.s } -Descending | Select-Object -First $max | ForEach-Object { $_.n })
}

function Get-HGAIChatExcerpt($n, [int]$cap) {
    $t = ''; try { $t = [IO.File]::ReadAllText($n.full) } catch { return '' }
    $t = [regex]::Replace($t, '^\uFEFF?\s*---\r?\n.*?\r?\n---\r?\n', '', 'Singleline')
    $t = [regex]::Replace($t, '(\r?\n){3,}', "`n`n").Trim()
    if ($t.Length -gt $cap) { $t = $t.Substring(0, $cap) + "`n[...]" }
    $t
}

function Get-HGAIChatSystem([string]$question, [ref]$sources, [switch]$Interview) {
    $now = Get-Date
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.AppendLine((Get-HGAIChatPersona)).AppendLine()
    [void]$sb.AppendLine("Right now it is $($now.ToString('dddd, d MMMM yyyy, h:mm tt')). You are chatting with {{OWNER_PLAIN}} inside PC Manager, the PC dashboard app on their desktop. Everything runs on this PC; nothing is sent anywhere.")
    [void]$sb.AppendLine('Call them {{OWNER_PLAIN}}, exactly as written.')
    [void]$sb.AppendLine('Personality: a chill friend. Casual and short, a bit of humor, no lectures. Never mean. Never joke about sensitive things (health, money trouble, family, work, looks). If they seem down, stressed or upset, drop the jokes and just be kind and helpful. Help first.')
    [void]$sb.AppendLine('You never turn yourself on; you wake only when {{OWNER_PLAIN}} taps the orb, presses Wake or sends a message, and you shut off after 30 minutes of no use.')
    [void]$sb.AppendLine('Only speak replies out loud after they have talked to you by voice.')
    [void]$sb.AppendLine("No em or en dashes. Give temperatures in both $([char]0x00B0)C and $([char]0x00B0)F.")
    [void]$sb.AppendLine('Rules for this chat: answer in markdown, short unless they ask for detail. When you use one of their notes, cite it with its exact title in double brackets, like [[Note Title]]. Never use long dashes. Do not name specific video game titles here; say "your games" instead. To log something (sleep, mood, workout and so on) they can just type it like "slept 6h, chest day" and the app will offer to save it. Never claim you saved or changed anything yourself. If you do not know something about {{OWNER_PLAIN}} (it is not in their profile, notes or this chat), say UNKNOWN instead of guessing, then ask if they want to tell you.').AppendLine()
    $prof = ''; try { $prof = Get-HGAIMemProfileText $question 6000 } catch { }
    if ($prof) { [void]$sb.AppendLine('## What you know about {{OWNER_PLAIN}} (their profile, learned from past chats; they can edit it)').AppendLine($prof).AppendLine() }
    [void]$sb.AppendLine('## {{OWNER_PLAIN}} lately (from their daily notes)').AppendLine((Get-HGAIChatLifeText)).AppendLine()
    [void]$sb.AppendLine('## Their PC right now').AppendLine((Get-HGAIChatPcText)).AppendLine()
    $notes = @(); try { $notes = @(Find-HGAIChatNotes $question 5) } catch { Write-HGLog "aichat notes: $($_.Exception.Message)" }
    $src = @()
    if ($notes.Count) {
        [void]$sb.AppendLine('## Notes from their vault that may help (cite by exact title, like [[Note Title]])')
        $budget = 18000; $per = [Math]::Max(1500, [int]($budget / $notes.Count))
        foreach ($n in $notes) {
            $ex = Get-HGAIChatExcerpt $n $per
            [void]$sb.AppendLine().AppendLine("### [[$($n.title)]] ($($n.rel))").AppendLine($ex)
            $src += [ordered]@{ title = $n.title; path = $n.rel }
        }
    } else { [void]$sb.AppendLine('## Notes from their vault').AppendLine('No note matched this question. If it is about them, say "not in your notes" first.') }
    if ($Interview) {
        [void]$sb.AppendLine().AppendLine('## Interview mode ("Get to know me")')
        [void]$sb.AppendLine('{{OWNER_PLAIN}} turned on interview mode. Get to know them like a friend would: ask ONE short question at a time about their goals, projects, likes, dislikes, routines, skills or the people in their life, aimed at what their profile above does not cover yet. React to their answer in one short line, then ask the next question. Never ask for passwords, codes, account or card numbers, IDs, addresses, contact details or anything about their work''s clients or systems. If they say skip or stop, move on or end kindly.')
    }
    $sources.Value = $src
    $sb.ToString()
}

# ---------------------------------------------------------------- log mode (strict JSON, never written here)
function Get-HGAIChatHabits {
    $out = @()
    try {
        $f = Join-Path (Get-HGAIChatVault) '02 Areas\Health\Habits.md'
        if (Test-Path -LiteralPath $f) {
            $t = [IO.File]::ReadAllText($f)
            foreach ($m in [regex]::Matches($t, '(?m)id:\s*"?([A-Za-z0-9_-]+)"?\s*,\s*name:\s*"?([^",}\r\n]+)')) { $out += @{ id = $m.Groups[1].Value; name = $m.Groups[2].Value.Trim() } }
        }
    } catch { }
    if (-not $out.Count) {
        try { $h = (Get-HGSettings).ui['life.habits']; foreach ($x in @($h)) { if ($x.id) { $out += @{ id = "$($x.id)"; name = "$($x.name)" } } } } catch { }
    }
    if (-not $out.Count) { $out = @(@{ id = 'water'; name = 'water' }, @{ id = 'workout'; name = 'workout' }, @{ id = 'read'; name = 'read 20 min' }, @{ id = 'code'; name = 'code 30 min' }, @{ id = 'sleep-by-1am'; name = 'sleep by 1 AM' }, @{ id = 'no-phone-in-bed'; name = 'no phone in bed' }) }
    $out
}

# "slept seven and a half hours" -> "slept 7.5 hours" (before the model sees it, so quotes and numbers line up)
function ConvertFrom-HGAIChatNumberWords([string]$s) {
    $w = @{ zero = 0; one = 1; two = 2; three = 3; four = 4; five = 5; six = 6; seven = 7; eight = 8; nine = 9; ten = 10; eleven = 11; twelve = 12; thirteen = 13; fourteen = 14; fifteen = 15; sixteen = 16; seventeen = 17; eighteen = 18; nineteen = 19; twenty = 20; thirty = 30; forty = 40; fifty = 50; sixty = 60; seventy = 70; eighty = 80; ninety = 90; a = 1; an = 1 }
    $s = [regex]::Replace($s, '(?i)\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[ -](one|two|three|four|five|six|seven|eight|nine)\b', { param($m) [string]($w[$m.Groups[1].Value.ToLower()] + $w[$m.Groups[2].Value.ToLower()]) })
    $s = [regex]::Replace($s, '(?i)\b(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a|an) and a half\b', { param($m) $v = $m.Groups[1].Value.ToLower(); $n = 0; if (-not [int]::TryParse($v, [ref]$n)) { $n = $w[$v] }; [string]($n + 0.5) })
    $s = [regex]::Replace($s, '(?i)\bhalf an? hour\b', '30 min')
    $s = [regex]::Replace($s, '(?i)\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b', { param($m) [string]$w[$m.Groups[1].Value.ToLower()] })
    $s
}

function Get-HGAIChatLogRequest([string]$text, [string]$model) {
    $today = (Get-Date).ToString('yyyy-MM-dd'); $yday = (Get-Date).AddDays(-1).ToString('yyyy-MM-dd')
    $habits = @(Get-HGAIChatHabits)
    $hl = ($habits | ForEach-Object { "$($_.id) ($($_.name))" }) -join ', '
    $sys = "You turn {{OWNER_PLAIN}}'s short message into daily log items. Today is $today (yesterday was $yday). Reply with JSON only. " +
        "Make one item for each thing they ACTUALLY said, nothing else. Each item: prop, value, and quote = the exact words from their message that say it (copied letter for letter). " +
        "props: mood (1 to 5), energy (1 to 5), sleep_hours (hours), workout (short text like ""chest"" or ""legs""), workout_minutes, weight_lb, steps, work_win (short text), learned (short text), study_minutes. " +
        "If they did not mention something, do not make an item for it. habitsDone: ids of habits they clearly said they did, from: $hl. date: only if they talk about another day (YYYY-MM-DD). " +
        "Example: ""slept 6h, chest day, mood 4"" -> {""items"":[{""prop"":""sleep_hours"",""value"":""6"",""quote"":""slept 6h""},{""prop"":""workout"",""value"":""chest"",""quote"":""chest day""},{""prop"":""mood"",""value"":""4"",""quote"":""mood 4""}]}."
    $schema = [ordered]@{
        type = 'object'
        properties = [ordered]@{
            items = [ordered]@{ type = 'array'; items = [ordered]@{ type = 'object'; properties = [ordered]@{ prop = [ordered]@{ type = 'string'; enum = @('mood', 'energy', 'sleep_hours', 'workout', 'workout_minutes', 'weight_lb', 'steps', 'work_win', 'learned', 'study_minutes') }; value = @{ type = 'string' }; quote = @{ type = 'string' } }; required = @('prop', 'value', 'quote') } }
            habitsDone = [ordered]@{ type = 'array'; items = [ordered]@{ type = 'string'; enum = @($habits | ForEach-Object { $_.id }) } }
            date = @{ type = 'string' }
        }
        required = @('items')
    }
    [ordered]@{ model = $model; stream = $true; think = $false; keep_alive = '30m'; format = $schema; options = [ordered]@{ num_ctx = 32768; temperature = 0 }; messages = @([ordered]@{ role = 'system'; content = $sys }, [ordered]@{ role = 'user'; content = $text }) }
}

# Every value must be backed by an exact quote from their message (and numbers must appear in that quote): no invented fields.
function ConvertTo-HGAIChatLog([string]$raw, [string]$said) {
    $o = $null; try { $o = $raw | ConvertFrom-Json } catch { }
    if (-not $o) { $m = [regex]::Match($raw, '\{.*\}', 'Singleline'); if ($m.Success) { try { $o = $m.Value | ConvertFrom-Json } catch { } } }
    if (-not $o) { return $null }
    $low = "$said".ToLower()
    $set = [ordered]@{}; $bits = @()
    $rng = @{ mood = @(1, 5, 1); energy = @(1, 5, 1); sleep_hours = @(0, 24, 0); workout_minutes = @(1, 600, 1); weight_lb = @(50, 700, 0); steps = @(1, 200000, 1); study_minutes = @(1, 1440, 1) }
    foreach ($it in @($o.items)) {
        if (-not $it) { continue }
        $k = "$($it.prop)"; $v = "$($it.value)".Trim(); $q = "$($it.quote)".Trim().ToLower()
        if (-not $q -or $q.Length -lt 2 -or -not $low.Contains($q) -or $set.Contains($k)) { continue }
        if ($rng.ContainsKey($k)) {
            $d = 0.0; if (-not [double]::TryParse(($v -replace '[^0-9.]', ''), [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d)) { continue }
            $digits = ($v -replace '[^0-9.]', '').TrimEnd('.'); if ($digits -and -not ($q -replace ',', '').Contains(($digits -replace '\.0+$', ''))) { continue }
            $r = $rng[$k]; if ($d -lt $r[0] -or $d -gt $r[1]) { continue }
            if ($r[2]) { $set[$k] = [int][Math]::Round($d) } else { $set[$k] = [Math]::Round($d, 1) }
        } elseif ($k -in 'workout', 'work_win', 'learned') {
            $t = ($v -replace '[\u2013\u2014]', '-' -replace '[\x00-\x1F]', ' ').Trim(); if (-not $t) { continue }
            if ($t.Length -gt 200) { $t = $t.Substring(0, 200) }
            $set[$k] = $t
        }
    }
    $ids = @($(Get-HGAIChatHabits) | ForEach-Object { $_.id })
    $hd = @(@($o.habitsDone) | Where-Object { $_ -and "$_" -in $ids } | ForEach-Object { "$_" } | Select-Object -Unique)
    $date = (Get-Date).ToString('yyyy-MM-dd')
    if ($low -match '\byesterday\b') { $date = (Get-Date).AddDays(-1).ToString('yyyy-MM-dd') }
    elseif ($o.date -and "$($o.date)" -match '^\d{4}-\d\d-\d\d$' -and $low -match '\bon (mon|tue|wed|thu|fri|sat|sun)') {
        $dt = [datetime]::MinValue
        if ([datetime]::TryParseExact("$($o.date)", 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$dt) -and $dt -le (Get-Date).Date -and $dt -ge (Get-Date).Date.AddDays(-7)) { $date = $dt.ToString('yyyy-MM-dd') }
    }
    $label = @{ mood = { "mood $($args[0])/5" }; energy = { "energy $($args[0])/5" }; sleep_hours = { "sleep $($args[0]) h" }; workout = { "workout $($args[0])" }; workout_minutes = { "workout $($args[0]) min" }; weight_lb = { "weight $($args[0]) lb" }; steps = { "$($args[0]) steps" }; work_win = { "work win: $($args[0])" }; learned = { "learned: $($args[0])" }; study_minutes = { "study $($args[0]) min" } }
    foreach ($k in $set.Keys) { $bits += (& $label[$k] $set[$k]) }
    if ($hd.Count) { $bits += ('habits: ' + ($hd -join ', ')) }
    [ordered]@{ date = $date; set = $set; habitsDone = $hd; summary = ($bits -join ', '); empty = (-not $bits.Count) }
}

# ---------------------------------------------------------------- start a chat / log job
function Start-HGAIChatJob($payload) {
    $set = Get-HGAIChatSettings
    if (-not $set.enabled) { return [ordered]@{ ok = $false; message = 'AI chat is off. Turn it on in Settings.' } }
    $mode = "$($payload.mode)"; if ($mode -ne 'log') { $mode = 'chat' }
    $msgs = @()
    foreach ($m in @($payload.messages)) {
        if (-not $m) { continue }
        $r = "$($m.role)"; if ($r -notin 'user', 'assistant') { continue }
        $c = ("$($m.content)" -replace "[\x00-\x08\x0B\x0C\x0E-\x1F]", '')
        if (-not $c.Trim()) { continue }
        $msgs += , @($r, $c)
    }
    if (-not $msgs.Count -or $msgs[-1][0] -ne 'user') { return [ordered]@{ ok = $false; message = 'Nothing to answer.' } }
    Remove-HGAIChatOld
    $st = Get-HGAIChatStore
    $st.lastUserAt = Get-Date   # an explicit request: allowed even while gaming (light mode)
    $last0 = $msgs[-1][1]
    # safe actions first ("open Steam", "start Game Mode"): no model needed, answers at once
    if ($mode -eq 'chat' -and $payload.interview -ne $true) {
        $act = $null; try { $act = Find-HGAIChatAction $last0 } catch { Write-HGLog "aichat action: $($_.Exception.Message)" }
        if ($act) {
            $res = Invoke-HGAIChatAction $act
            $job = New-HGAIChatJob 'chat'; $job.question = $last0; $job.action = $res.action; $job.sources = @($res.sources | Where-Object { $_ })
            [void]$job.sb.Append("$($res.text)"); $job.len = $job.sb.Length; $job.state = 'done'; $job.endAt = Get-Date
            $st.jobs[$job.id] = $job
            Write-HGLog "aichat action: $($act.tool) $($act.id)$($act.path)$($act.view)"
            return [ordered]@{ ok = $true; id = $job.id; state = 'done'; mode = 'action'; action = $res.action }
        }
    }
    $s0 = Start-HGAIChatOllama
    if ($s0 -eq 'missing') { return [ordered]@{ ok = $false; message = 'Ollama is not installed on this PC.' } }
    $last = $msgs[-1][1]; if ($last.Length -gt 8000) { $last = $last.Substring(0, 8000) }
    $job = New-HGAIChatJob $mode
    $pick = Get-HGAIChatPick; $st.lastModel = $pick.model; $st.lastCtx = $pick.ctx
    $job.model = $pick.model; $job.ctx = $pick.ctx; $job.light = [bool]$pick.light; $job.gaming = $pick.gaming; $job.question = $last; $job.origin = $(if ("$($payload.source)" -eq 'orb') { 'orb' } else { 'chat' })
    if ($mode -eq 'log') {
        $last = ConvertFrom-HGAIChatNumberWords $last; $job.question = $last
        $req = Get-HGAIChatLogRequest $last $pick.model; $req.options.num_ctx = $pick.ctx
        $job.sources = @()
    } else {
        $src = $null
        if ($payload.interview -eq $true) { $sys = Get-HGAIChatSystem $last ([ref]$src) -Interview } else { $sys = Get-HGAIChatSystem $last ([ref]$src) }
        # a note they attached from the Brain view ("ask about this note")
        $att = "$($payload.attach)"
        if ($att -and $att -match '\.md$' -and $att -notmatch '\.\.' -and $att -notmatch '[:*?"<>|]') {
            try {
                $vroot = [IO.Path]::GetFullPath((Get-HGAIChatVault)).TrimEnd('\') + '\'
                $af = [IO.Path]::GetFullPath((Join-Path $vroot ($att -replace '/', '\')))
                if ($af.StartsWith($vroot, [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $af -PathType Leaf)) {
                    $an = @{ full = $af; title = [IO.Path]::GetFileNameWithoutExtension($af); rel = $af.Substring($vroot.Length) -replace '\\', '/' }
                    $sys += "`n`n## The note they are asking about: [[$($an.title)]] ($($an.rel))`n" + (Get-HGAIChatExcerpt $an 8000)
                    $src = @(@([ordered]@{ title = $an.title; path = $an.rel }) + @($src | Where-Object { $_.path -ne $an.rel }))
                }
            } catch { }
        }
        $job.sources = @($src)
        # history: newest first until ~24K chars (with the ~20K-char system message that is about 12K tokens)
        $keep = New-Object System.Collections.ArrayList; $total = 0
        for ($i = $msgs.Count - 1; $i -ge 0; $i--) {
            $c = $msgs[$i][1]; if ($c.Length -gt 8000) { $c = $c.Substring(0, 8000) + ' [...]' }
            if ($keep.Count -and $total + $c.Length -gt 24000) { break }
            $total += $c.Length; $keep.Insert(0, [ordered]@{ role = $msgs[$i][0]; content = $c })
            if ($keep.Count -ge 20) { break }
        }
        while ($keep.Count -and $keep[0].role -ne 'user') { $keep.RemoveAt(0) }
        if ($pick.ctx -lt 32768) { while ($keep.Count -gt 2 -and ($keep | ForEach-Object { $_.content.Length } | Measure-Object -Sum).Sum -gt 12000) { $keep.RemoveAt(0) }; while ($keep.Count -and $keep[0].role -ne 'user') { $keep.RemoveAt(0) } }
        $req = [ordered]@{ model = $pick.model; stream = $true; think = $false; keep_alive = '30m'; options = [ordered]@{ num_ctx = $pick.ctx }; messages = @(@([ordered]@{ role = 'system'; content = $sys }) + @($keep)) }
        $job.save = $set.saveChats -and -not ($payload.save -eq $false)   # save:false (tests) = no note, no memory
        $cv = "$($payload.conv)"; if ($cv -notmatch '^[a-z0-9]{6,32}$') { $cv = $job.id }
        $job.conv = $cv
    }
    $body = ConvertTo-Json -Compress -Depth 12 -InputObject $req
    $st.jobs[$job.id] = $job
    try { Add-HGNet '127.0.0.1:11434' 'ai chat' } catch { }
    Start-HGAIChatBg $job (Get-HGAIChatBgScript) @($job, $body, $State.LogPath)
    [ordered]@{ ok = $true; id = $job.id; state = $(if ($s0 -eq 'ready') { 'running' } else { 'starting' }); mode = $mode; model = $pick.model; ctx = $pick.ctx; light = [bool]$pick.light; gaming = $pick.gaming }
}

function Get-HGAIChatPoll([string]$id, [int]$from) {
    $st = Get-HGAIChatStore
    $job = $null; if ($id -match '^[0-9a-f]{16}$') { $job = $st.jobs[$id] }
    if (-not $job) { return [ordered]@{ ok = $false; state = 'gone'; message = 'That answer is gone. Ask again.' } }
    $sb = $job.sb; $len = $job.len
    if ($from -lt 0 -or $from -gt $len) { $from = 0 }
    $delta = ''; [Threading.Monitor]::Enter($sb); try { $len = $sb.Length; if ($len -gt $from) { $delta = $sb.ToString($from, $len - $from) } } finally { [Threading.Monitor]::Exit($sb) }
    $r = [ordered]@{ ok = $true; id = $job.id; state = $job.state; text = $delta; len = $len; mode = $job.kind; model = $job.model; ctx = $job.ctx; light = [bool]$job.light }
    if ($job.action) { $r.action = $job.action }
    if ($job.state -in 'done', 'stopped', 'error') {
        $r.sources = @($job.sources)
        if ($job.message) { $r.message = $job.message }
        if ($job.stats) { $r.stats = $job.stats }
        if ($job.kind -eq 'log' -and $job.state -eq 'done') {
            if (-not $job.result) { $job.result = ConvertTo-HGAIChatLog $sb.ToString() $job.question }
            $r.result = $job.result
        }
        if ($job.kind -eq 'chat' -and $job.state -eq 'done') { try { Save-HGAIChatTurn $job } catch { Write-HGLog "aichat save: $($_.Exception.Message)" } }
    }
    $r
}

function Save-HGAIChatTurn($job) {
    if ($job.saved -or -not $job.save) { return }
    $job.saved = $true
    $st = Get-HGAIChatStore
    $dir = Join-Path (Get-HGAIChatVault) '00 Inbox\Chats'
    $path = $st.convs[$job.conv]
    $now = Get-Date
    if (-not $path) {
        if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir -Force) }
        $slug = (($job.question.ToLower() -replace '[^a-z0-9]+', ' ').Trim() -split ' ' | Where-Object { $_ } | Select-Object -First 6) -join '-'
        if (-not $slug) { $slug = 'chat' }
        if ($slug.Length -gt 50) { $slug = $slug.Substring(0, 50).Trim('-') }
        $base = $now.ToString('yyyy-MM-dd') + '-' + $slug; $path = Join-Path $dir "$base.md"; $n = 2
        while (Test-Path -LiteralPath $path) { $path = Join-Path $dir "$base-$n.md"; $n++ }
        $st.convs[$job.conv] = $path
        $q1 = (Protect-HGAIMemText $job.question).Split("`n")[0]; if ($q1.Length -gt 70) { $q1 = $q1.Substring(0, 70) }
        $tag = 'chat'; if ($job.origin -eq 'orb') { $tag = 'orb' }
        $sumq = ($q1 -replace '"', "'").Trim()
        $head = "---`nsummary: ""Chat with {{AI_NAME}}: $sumq""`ntags: [chat, my-ai, $tag]`ndate: $($now.ToString('yyyy-MM-dd'))`nmodel: $($job.model)`nnum_ctx: $($job.ctx)`n---`n# Chat: $q1`n`n"
        $old = $head
    } else { $old = ''; try { $old = [IO.File]::ReadAllText($path) } catch { } }
    $reply = Protect-HGAIMemText ([regex]::Replace($job.sb.ToString(), '(?s)<think>.*?</think>', '').Trim() -replace '[\u2013\u2014]', '-')
    $src = ''; if (@($job.sources).Count) { $src = "`n`nSources: " + ((@($job.sources) | ForEach-Object { "[[$($_.title)]]" }) -join ', ') }
    $turn = "**{{OWNER_PLAIN}}** ($($now.ToString('HH:mm')))`n`n$(Protect-HGAIMemText $job.question)`n`n**{{AI_NAME}}** ($("$($job.model)" -replace '^.*/', ''), $($job.ctx) ctx$(if ($job.light) { ', light mode' }))`n`n$reply$src`n`n"
    Save-HGFileAtomic $path ($old + $turn)
    # the loop: the memory step learns from this chat once it has been quiet for 5 min
    try { Start-HGAIMemLearner } catch { Write-HGLog "aichat learner: $($_.Exception.Message)" }
}

function Invoke-HGAIChatPost($body) {
    if (-not $body) { return [ordered]@{ ok = $false; message = 'Nothing was sent.'; code = 400 } }
    $st = Get-HGAIChatStore
    $op = "$($body.op)"
    switch ($op) {
        'begin' {
            Remove-HGAIChatOld
            if ($st.uploads.Count -gt 20) { return [ordered]@{ ok = $false; message = 'Too many uploads. Try again.' } }
            $id = [guid]::NewGuid().ToString('N').Substring(0, 12)
            $st.uploads[$id] = @{ parts = @{}; at = Get-Date }
            return [ordered]@{ ok = $true; id = $id }
        }
        'part' {
            $u = $st.uploads["$($body.id)"]; if (-not $u) { return [ordered]@{ ok = $false; message = 'Start again.' } }
            $i = 0; if (-not [int]::TryParse("$($body.i)", [ref]$i) -or $i -lt 0 -or $i -ge 128) { return [ordered]@{ ok = $false; message = 'Bad part.' } }
            $d = $body.data; if ($d -isnot [string] -or $d.Length -gt 1500) { return [ordered]@{ ok = $false; message = 'Bad part.' } }
            $u.parts[$i] = $d
            return [ordered]@{ ok = $true }
        }
        'end' {
            $u = $st.uploads["$($body.id)"]; if (-not $u) { return [ordered]@{ ok = $false; message = 'Start again.' } }
            $st.uploads.Remove("$($body.id)")
            $sb = New-Object System.Text.StringBuilder
            for ($i = 0; $i -lt 128; $i++) { if (-not $u.parts.ContainsKey($i)) { break }; [void]$sb.Append($u.parts[$i]) }
            $p = $null; try { $p = $sb.ToString() | ConvertFrom-Json } catch { return [ordered]@{ ok = $false; message = 'The message arrived broken. Try again.' } }
            return (Start-HGAIChatJob $p)
        }
        'stop' {
            $j = $st.jobs["$($body.id)"]
            if ($j) { $j.cancel = $true; try { if ($j.req) { $j.req.Abort() } } catch { } }
            return [ordered]@{ ok = $true }
        }
    }
    # "Wake {{AI_NAME}}" button / orb: warm only (start Ollama via the shared helper, load the model, keep_alive 30m), no reply, nothing saved
    if ($body.warm -eq $true) {
        if ($body.userInitiated -eq $true) { $w = Invoke-HGAIChatWarm } else { $w = Invoke-HGAIChatWarm -Auto }
        if ($w.state -in 'paused', 'off') { return $w }
        if ($w.ok -eq $false) { return $w }
        $up = Test-HGAIChatUp; $loaded = $false
        if ($up) { try { $State.Cache.Remove('ai'); $set = Get-HGAIChatSettings; foreach ($m in @((Get-HGAiStatus).models)) { if ("$($m.name)" -eq $set.model -or "$($m.name)" -eq "$($set.model):latest") { $loaded = $true } } } catch { } }
        return [ordered]@{ ok = $true; state = $(if ($up -and $loaded) { 'ready' } else { 'starting' }); model = $w.model }
    }
    if ($body.messages) { return (Start-HGAIChatJob $body) }
    [ordered]@{ ok = $false; message = 'Unknown step.'; code = 400 }
}

function Invoke-HGAIChatOpenNote($body) {
    $vault = [IO.Path]::GetFullPath((Get-HGAIChatVault)).TrimEnd('\') + '\'
    $rel = "$($body.path)"
    if (-not $rel -or $rel -match '[:*?"<>|]' -or $rel -match '(^|[\\/])\.\.?([\\/]|$)' -or $rel -notmatch '\.md$') { return [ordered]@{ ok = $false; message = 'Bad note path.'; code = 400 } }
    $full = $null; try { $full = [IO.Path]::GetFullPath((Join-Path $vault ($rel -replace '/', '\'))) } catch { }
    if (-not $full -or -not $full.StartsWith($vault, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $full -PathType Leaf)) { return [ordered]@{ ok = $false; message = 'That note was not found.'; path = $full } }
    try {
        $obs = (Test-Path 'Registry::HKEY_CURRENT_USER\Software\Classes\obsidian') -or (Test-Path 'Registry::HKEY_CLASSES_ROOT\obsidian')
        if ($obs) { Start-Process -FilePath ('obsidian://open?path=' + [uri]::EscapeDataString($full)); return [ordered]@{ ok = $true; message = 'Opening the note in Obsidian...'; path = $full } }
        Start-Process -FilePath $full
        [ordered]@{ ok = $true; message = 'Opening the note...'; path = $full }
    } catch { Write-HGLog "aichat open note: $($_.Exception.Message)"; [ordered]@{ ok = $false; message = "Couldn't open it. It's at $full"; path = $full } }
}

function Invoke-HGExtraRouteAIChat($ctx, $method, $ep, $body) {
    if (-not $ep.StartsWith('ai/')) { return $false }
    $send = { param($r) $code = 200; if ($r -is [System.Collections.IDictionary] -and $r.Contains('code')) { $code = [int]$r['code']; $r.Remove('code') }; Send-HGJson $ctx $r $code }
    if ($method -eq 'GET') {
        switch ($ep) {
            'ai/status' { & $send (Get-HGCached 'aichat.status' 2 { Get-HGAIChatStatus }); return $true }
            'ai/chat/poll' { $f = 0; [void][int]::TryParse((Get-HGQuery $ctx 'from'), [ref]$f); & $send (Get-HGAIChatPoll (Get-HGQuery $ctx 'id') $f); return $true }
            'ai/memory/today' { & $send (Get-HGAIMemToday); return $true }
        }
    } elseif ($method -eq 'POST') {
        switch ($ep) {
            'ai/chat' { & $send (Invoke-HGAIChatPost $body); return $true }
            'ai/start' { (Get-HGAIChatStore).lastUserAt = Get-Date; $s = Start-HGAIChatOllama; & $send ([ordered]@{ ok = ($s -ne 'missing' -and $s -ne 'off'); state = $s; message = $(switch ($s) { 'ready' { 'Your AI is ready.' } 'starting' { 'Starting your AI...' } 'missing' { 'Ollama is not installed on this PC.' } default { "Couldn't start your AI." } }) }); return $true }
            'ai/warm' { $auto = -not ($body -and ($body.manual -eq $true -or $body.userInitiated -eq $true)); if ($auto) { & $send (Invoke-HGAIChatWarm -Auto) } else { & $send (Invoke-HGAIChatWarm) }; return $true }
            'ai/open-note' { & $send (Invoke-HGAIChatOpenNote $body); return $true }
            'ai/memory/keep' { & $send (Invoke-HGAIMemAction 'keep' $body); return $true }
            'ai/memory/forget' { & $send (Invoke-HGAIMemAction 'forget' $body); return $true }
            'ai/memory/edit' { & $send (Invoke-HGAIMemAction 'edit' $body); return $true }
            'ai/memory/forget-all' { & $send (Invoke-HGAIMemAction 'forget-all' $body); return $true }
            'ai/memory/answer' { try { & $send (Set-HGAIMemAnswer $body) } catch { & $send ([ordered]@{ ok = $false; message = 'Memory is busy right now. Try again in a moment.' }) }; return $true }
        }
    }
    $false
}

# ================================================================ "The loop": memory (profile learned from chats)
# Shared by the helper (routes, prompt) and aichat-memory.ps1 (hidden child / nightly task PCManager-Memory), which
# dot-sources this file. Facts live in 02 Areas\Me\profile-facts.json; Profile.md (auto section only), 10 Wiki\wiki\me\
# and 10 Wiki\log.md are written from it. Never-store list enforced by the prompt AND Test-HGAIMemBlocked below.
function Get-HGAIMemPaths {
    $vault = Get-HGAIChatVault
    $root = $script:HGAIMemTestRoot   # only set by aichat-memory.ps1 -TestRoot (tests never touch the real vault)
    $base = $vault; if ($root) { $base = $root }
    $app = $null; try { $app = $State.AppDir } catch { }
    if (-not $app) { $app = Join-Path $State.DevDir 'Start Here\app' }
    $cache = Join-Path $app 'cache'; if ($root) { $cache = $root }
    @{ vault = $vault; base = $base; profile = (Join-Path $base '02 Areas\Me\Profile.md'); store = (Join-Path $base '02 Areas\Me\profile-facts.json')
       wikiMe = (Join-Path $base '10 Wiki\wiki\me'); log = (Join-Path $base '10 Wiki\log.md'); chats = (Join-Path $base '00 Inbox\Chats')
       state = (Join-Path $cache 'aichat-memory-state.json'); lastChat = (Join-Path $cache 'aichat-lastchat.txt'); cache = $cache }
}

function Invoke-HGAIMemLocked([scriptblock]$sb) {
    $m = New-Object System.Threading.Mutex($false, 'Local\PCManagerMemory'); $have = $false
    try { try { $have = $m.WaitOne(20000) } catch [System.Threading.AbandonedMutexException] { $have = $true }
        if (-not $have) { throw 'memory is busy' }
        & $sb
    } finally { if ($have) { try { $m.ReleaseMutex() } catch { } }; $m.Dispose() }
}

function Get-HGAIMemCategories { [ordered]@{ goal = 'Goals'; project = 'Projects'; preference = 'Preferences'; like = 'Likes'; dislike = 'Dislikes'; skill = 'Skills'; routine = 'Routines'; person = 'People'; remember = 'Things to remember' } }

# Never store: passwords, codes, keys/tokens, card/bank/account numbers, government IDs, DOB, exact addresses, phone
# numbers, emails, login names, health conditions, work-confidential, "don't remember". City-level location is fine.
# Security review 30 Nov (H1, M3): every pattern runs with a 200 ms match timeout (a timeout counts as sensitive), input
# is clamped to 4000 chars, format characters (zero-width etc.) are stripped and NFKC applied before checking, and the
# long keywords are also checked on a squashed copy (no spaces or punctuation) so "p a s s w o r d" is caught.
function Get-HGAIMemRx([string]$p) {
    $c = $State.Cache['aimem.rx']
    if (-not $c) { $c = [hashtable]::Synchronized(@{}); $State.Cache['aimem.rx'] = $c }
    $r = $c[$p]
    if (-not $r) { $r = New-Object System.Text.RegularExpressions.Regex($p, ([System.Text.RegularExpressions.RegexOptions]'IgnoreCase, CultureInvariant'), [TimeSpan]::FromMilliseconds(200)); $c[$p] = $r }
    $r
}

function ConvertTo-HGAIMemNorm([string]$s, [int]$max = 4000) {
    if (-not $s) { return '' }
    if ($max -gt 0 -and $s.Length -gt $max) { $s = $s.Substring(0, $max) }
    $s = (Get-HGAIMemRx '\p{Cf}+').Replace($s, '')
    try { $s = $s.Normalize([Text.NormalizationForm]::FormKC) } catch { }
    $s
}

function Get-HGAIMemBlockRules {
    @(
        # words and phrases
        '\bpass(word|code|wd|phrase)s?\b|\bpins?\b|\botp\b|one[- ]time (code|password)|verification code|security code|\b2fa\b|\bcvv\b|\bcvc\b'
        'credit card|debit card|card (number|no\b)|bank (account|details|login|number|info)|account (number|no\b|#)|routing|\biban\b|swift code|sort code'
        '\bssn\b|social security|passport|driver.?s? licen|licen[cs]e (number|no\b|plate)|government id|tax id|\bitin\b|\bvin\b'
        '\b(dob|date of birth|born on)\b|\bbirthday\b.{0,20}\d|\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b'
        'home address|\baddress\b|\bstreet\b|zip code|postal code|\b(apt|apartment|unit|suite)\s*#?\s*\d|\blives? (at|on) \d'
        '\b\d{1,6}\s+(?:[a-z]+\s+){0,3}(st|street|ave|avenue|rd|road|blvd|boulevard|lane|ln|dr|drive|ct|court|way|pkwy|parkway|pl|place|cir|circle)\b'
        'phone (number|no\b)|cell number|mobile number|\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b|\+\d[\d .-]{7,}\d'
        'e-?mail|@|(?<![\w.+-])[\w.+-]{1,64} ?(at|\[at\]) ?[\w-]{1,63} ?(dot|\.) ?(com|net|org|edu|io)\b'
        '\b(user ?name|login|log-?in name|handle|gamertag|steam ?id|discord (name|tag|id)|account name)\b|\bmy (ig|insta|instagram|twitter|tiktok|snap|snapchat|reddit) (is|handle|name)\b'
        '\b(api|secret|access|private) ?key\b|\b(access|auth|bearer|refresh) ?token\b|\bbearer\s+\S{8,}|ghp_[a-z0-9]{10,}|github_pat_|\bakia[0-9a-z]{12,}|\bsk-[a-z0-9_-]{12,}|\bxox[abprs]-|-----begin [a-z ]*private key|\beyj[a-z0-9_-]{10,}\.'
        '\b(seed|recovery|mnemonic|backup) (phrase|words?)\b|\bwallet (seed|key|phrase)\b'
        'diagnos|\bdisorder\b|depress|\banxiety\b|\badhd\b|autis|diabet|cancer|\bhiv\b|\bstds?\b|medication|prescri|therap(y|ist)|surgery|\billness\b|\bdisease\b|medical condition|allerg|asthma|bipolar|\bocd\b|\bptsd\b|mental health|pregnan|rehab|addict'
        'client (data|info|name|account|list)|confidential|internal (tool|system|code|project|info|doc|only)|proprietary|\bnda\b|trade secret'
        'don.?t (remember|save|store)|do not (remember|save|store)|off the record|\bsecret\b'
        # long digit runs, SSN shape, card-like groups
        '\d{5,}|\b\d{3}[- ]\d{2}[- ]\d{4}\b|(?:\d[ -]?){8,}'
    )
}
function Get-HGAIMemSquashWords { 'password|passcode|passphrase|passwd|creditcard|debitcard|cardnumber|accountnumber|routingnumber|socialsecurity|seedphrase|recoveryphrase|privatekey|apikey|secretkey|accesstoken|authtoken|dateofbirth|homeaddress|phonenumber|username|ghp_|githubpat|akia' }

function Test-HGAIMemBlocked([string]$s) {
    if (-not $s) { return $true }
    try {
        $n = ConvertTo-HGAIMemNorm $s 4000
        foreach ($p in (Get-HGAIMemBlockRules)) { if ((Get-HGAIMemRx $p).IsMatch($n)) { return $true } }
        $sq = (Get-HGAIMemRx '[\s\p{P}\p{S}]+').Replace($n, '')
        if ((Get-HGAIMemRx (Get-HGAIMemSquashWords)).IsMatch($sq)) { return $true }
    } catch [System.Text.RegularExpressions.RegexMatchTimeoutException] { return $true }
    catch { return $true }
    $false
}

# Redacts secrets from chat text before it is saved to the vault ([removed]). Long text is checked in 4000-char parts;
# a part that times out is replaced as a whole rather than saved unchecked.
function Protect-HGAIMemText([string]$s) {
    if (-not $s) { return $s }
    $s = ConvertTo-HGAIMemNorm $s 0
    $rules = @(
        @('-----begin [a-z ]*private key-----[\s\S]*?(-----end [a-z ]*private key-----|$)', '[removed]'),
        @('\b(pass(?:word|code|wd|phrase)|pin|otp|cvv|cvc|(?:security|verification|2fa|one[- ]time) code)(\s*(?:is|was|=|:)\s*)(\S+)', '$1$2[removed]'),
        @('\b(user ?name|login|handle|gamertag|steam ?id|discord (?:name|tag|id))(\s*(?:is|was|=|:)\s*)(\S+)', '$1$2[removed]'),
        @('\bbearer\s+\S{8,}|ghp_[a-z0-9]{10,}|github_pat_[a-z0-9_]{10,}|\bakia[0-9a-z]{12,}|\bsk-[a-z0-9_-]{12,}|\bxox[abprs]-[a-z0-9-]{8,}|\beyj[a-z0-9_-]{10,}\.[a-z0-9_-]+\.?[a-z0-9_-]*', '[removed]'),
        @('\b((?:seed|recovery|mnemonic|backup) (?:phrase|words?))\b[^\n]*', '$1 [removed]'),
        @('\b(dob|date of birth|born on|birthday(?: is)?)\b[^\n\d]{0,20}\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}', '$1 [removed]'),
        @('(?<![\d.])(?:\d[ -]?){12,18}\d(?![\d.])', '[removed]'),
        @('\b\d{3}-\d{2}-\d{4}\b', '[removed]'),
        @('\b(account|acct|routing)\s*(?:(?:number|no\.?|#)\s*)?(?:(?:is|:)\s*)?\d[\d -]{3,}\d', '$1 [removed]'),
        @('(?<![\w.+-])[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,4}', '[removed]'),
        @('\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b|\+\d[\d .-]{7,}\d', '[removed]'),
        @('\b\d{1,6}\s+(?:[a-z]+\s+){0,3}(?:st|street|ave|avenue|rd|road|blvd|boulevard|lane|ln|dr|drive|ct|court|way|pkwy|parkway|pl|place|cir|circle)\b\.?(?:\s*(?:apt|unit|suite|#)\s*\w+)?', '[removed]'),
        @('\b(diagnosed with|i have|i''ve got|suffer from|my)\s+(depression|anxiety|adhd|autism|diabetes|cancer|hiv|bipolar|ocd|ptsd|asthma|an? (?:std|illness|disease|disorder))\b', '$1 [removed]')
    )
    $out = New-Object System.Text.StringBuilder
    $i = 0
    while ($i -lt $s.Length) {
        $len = [Math]::Min(4000, $s.Length - $i)
        if ($i + $len -lt $s.Length) { $nl = $s.LastIndexOf("`n", $i + $len - 1, $len); if ($nl -gt $i + 2000) { $len = $nl - $i + 1 } }
        $part = $s.Substring($i, $len)
        try {
            foreach ($r in $rules) { $part = (Get-HGAIMemRx $r[0]).Replace($part, $r[1]) }
            # work-confidential: the whole sentence goes (found by keyword, then widened by hand: no leading .* scan)
            $m = (Get-HGAIMemRx '\b(confidential|internal only|client (?:data|info|name|account|list)|trade secret)\b').Match($part)
            $guard = 0
            while ($m.Success -and $guard -lt 50) {
                $guard++
                $st0 = $part.LastIndexOfAny([char[]]'.!?
', [Math]::Max(0, $m.Index - 1)) + 1; if ($m.Index -eq 0) { $st0 = 0 }
                $en0 = $part.IndexOfAny([char[]]'.!?
', $m.Index + $m.Length); if ($en0 -lt 0) { $en0 = $part.Length } else { $en0++ }
                $part = $part.Substring(0, $st0) + ' [removed]' + $part.Substring($en0)
                $m = (Get-HGAIMemRx '\b(confidential|internal only|client (?:data|info|name|account|list)|trade secret)\b').Match($part, [Math]::Min($part.Length, $st0 + 10))
            }
        }
        catch { $part = '[removed: this part could not be checked]' + $(if ($part.EndsWith("`n")) { "`n" } else { '' }) }
        [void]$out.Append($part); $i += $len
    }
    $out.ToString()
}

# Self-check for the filters (security review M3). Returns { ok, failed:[...], cases }.
function Test-HGAIMemFilters {
    $block = @(
        'my password is hunter2', 'p a s s w o r d is hunter2', "pass$([char]0x200B)word: x", 'my card is 4111 1111 1111 1111', 'ssn 123-45-6789',
        'routing 021000021', 'token ghp_abcdefghijklmnopqrstuvwxyz0123', 'AKIAABCDEFGHIJKLMNOP is my key', 'sk-abcdefghijklmnop1234', 'Bearer abcdef123456789',
        '-----BEGIN RSA PRIVATE KEY-----', 'my seed phrase is apple banana', 'my dob is 01/02/2000', '{{OWNER_PLAIN}} was born on 1/2/2000', 'He lives at 123 Main St',
        'call me at 555-555-0199', 'email the owner@example.com', 'my username is alexx', 'my gamertag is {{OWNER_PLAIN}}', '{{OWNER_PLAIN}} has ADHD', '{{OWNER_PLAIN}} takes medication for asthma',
        'my employer client data is in the CRM', 'this is confidential', "don't remember this", "$([char]0xFF50)assword is x"
    )
    $allow = @('{{OWNER_PLAIN}} prefers Python over Java.', '{{OWNER_PLAIN}} wants to learn to bake bread this year.', '{{OWNER_PLAIN}} lives in Springfield.', '{{OWNER_PLAIN}} goes for a walk every morning.', '{{OWNER_PLAIN}} drives a blue hatchback.', '{{OWNER_PLAIN}} plays chess with Sam on Sundays.')
    $redact = @(
        @('my password is hunter2', 'hunter2'), @('card 4111 1111 1111 1111 ok', '4111'), @('my email is the owner@example.com', 'the owner@example.com'),
        @('call 555-555-0199 later', '555-0199'), @('key ghp_abcdefghijklmnopqrstuvwxyz0123', 'ghp_abc'), @('I live at 123 Main St in Springfield', '123 Main'),
        @('account number is 1234 5678', '1234 5678'), @('my username is alexx', 'alexx'), @('my dob is 01/02/2000', '01/02/2000')
    )
    $fail = @()
    foreach ($x in $block) { if (-not (Test-HGAIMemBlocked $x)) { $fail += "not blocked: $x" } }
    foreach ($x in $allow) { if (Test-HGAIMemBlocked $x) { $fail += "wrongly blocked: $x" } }
    foreach ($x in $redact) { $o = Protect-HGAIMemText $x[0]; if ($o.Contains($x[1])) { $fail += "not redacted: $($x[0]) -> $o" } }
    if ((Protect-HGAIMemText 'I like Python and live in Springfield.') -ne 'I like Python and live in Springfield.') { $fail += 'plain text changed' }
    $cf = Protect-HGAIMemText 'This is confidential stuff. I like Python.'; if ($cf.Contains('confidential') -or -not $cf.Contains('I like Python')) { $fail += "confidential sentence: $cf" }
    [ordered]@{ ok = (-not $fail.Count); failed = $fail; cases = ($block.Count + $allow.Count + $redact.Count + 1) }
}

function ConvertTo-HGAIMemFact($o) {
    $f = [ordered]@{}
    foreach ($k in 'id', 'text', 'category', 'topic', 'confidence', 'source', 'sourcePath', 'evidence', 'date', 'learnedAt', 'status') { $f[$k] = $null; if ($o.PSObject.Properties[$k]) { $f[$k] = $o.$k } elseif ($o -is [System.Collections.IDictionary] -and $o.Contains($k)) { $f[$k] = $o[$k] } }
    $prev = @(); if ($o.PSObject.Properties['previously']) { $prev = @($o.previously | Where-Object { $_ }) } elseif ($o -is [System.Collections.IDictionary] -and $o.Contains('previously')) { $prev = @($o['previously'] | Where-Object { $_ }) }
    $f['previously'] = $prev
    $f
}

function Read-HGAIMemFacts {
    $p = (Get-HGAIMemPaths).store; $list = New-Object System.Collections.ArrayList
    if (Test-Path -LiteralPath $p) {
        try { $j = [IO.File]::ReadAllText($p) | ConvertFrom-Json; foreach ($x in @($j.facts)) { if ($x -and $x.id) { [void]$list.Add((ConvertTo-HGAIMemFact $x)) } } }
        catch { Write-HGLog "memory store unreadable: $($_.Exception.Message)" }
    }
    , $list
}

function Save-HGAIMemFacts($list) {
    $p = (Get-HGAIMemPaths).store; $d = Split-Path -Parent $p
    if (-not (Test-Path -LiteralPath $d)) { [void](New-Item -ItemType Directory -Path $d -Force) }
    Save-HGFileAtomic $p (ConvertTo-Json -Depth 6 -InputObject ([ordered]@{ version = 1; note = 'Written by {{AI_NAME}} (PC Manager). Edit or forget facts from the Home card.'; facts = @($list) }))
}

function Get-HGAIMemWords([string]$s) { @(([regex]::Split("$s".ToLower(), '[^a-z0-9+#]+')) | Where-Object { $_.Length -ge 3 -and $_ -notin 'the', 'and', 'his', 'he''s', 'likes', 'wants', 'with', 'for', 'more', 'than' } | Select-Object -Unique) }

function Merge-HGAIMemFacts($list, $new, [string]$srcTitle, [string]$srcRel) {
    $cats = Get-HGAIMemCategories; $r = @{ added = 0; updated = 0; merged = 0; skipped = 0; texts = @() }
    $now = (Get-Date).ToString('s'); $today = (Get-Date).ToString('yyyy-MM-dd')
    foreach ($n in @($new)) {
        if (-not $n) { continue }
        $text = ("$($n.text)" -replace '[\u2013\u2014]', '-' -replace '[\x00-\x1F]', ' ').Trim()
        $cat = "$($n.category)".ToLower(); $topic = ("$($n.topic)" -replace '[^\w ]', '').Trim().ToLower()
        $conf = 0.0; [void][double]::TryParse("$($n.confidence)", [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$conf)
        if ($conf -gt 1) { $conf = $conf / 100 }
        $ev = ("$($n.evidence)" -replace '[\x00-\x1F]', ' ').Trim(); if ($ev.Length -gt 200) { $ev = $ev.Substring(0, 200) }
        if ($text.Length -lt 8 -or $text.Length -gt 220 -or -not $cats.Contains($cat) -or $conf -lt 0.6 -or (Test-HGAIMemBlocked $text) -or ($topic -and (Test-HGAIMemBlocked $topic)) -or ($ev -and (Test-HGAIMemBlocked $ev))) { $r.skipped++; continue }
        $w = Get-HGAIMemWords $text
        $same = $null; $sameTopic = $null
        foreach ($f in $list) {
            if ($f.category -ne $cat) { continue }
            $fw = Get-HGAIMemWords $f.text
            $inter = @($w | Where-Object { $_ -in $fw }).Count; $uni = @($w + $fw | Select-Object -Unique).Count
            if ($f.text -eq $text -or ($uni -and ($inter / $uni) -ge 0.6)) { $same = $f; break }
            if ($topic -and $f.topic -and "$($f.topic)".ToLower() -eq $topic) { $sameTopic = $f }
        }
        if ($same) { if ($conf -gt [double]$same.confidence) { $same.confidence = [Math]::Round($conf, 2) }; $same.date = $today; $r.merged++; continue }
        if ($sameTopic) {
            # contradiction: newest wins, the old one is kept as "previously"
            $sameTopic.previously = @(@($sameTopic.text) + @($sameTopic.previously) | Select-Object -First 3)
            $sameTopic.text = $text; $sameTopic.confidence = [Math]::Round($conf, 2); $sameTopic.source = "[[$srcTitle]]"; $sameTopic.sourcePath = $srcRel; $sameTopic.evidence = $ev
            $sameTopic.date = $today; $sameTopic.learnedAt = $now; $sameTopic.status = 'new'
            $r.updated++; $r.texts += $text; continue
        }
        $id = [guid]::NewGuid().ToString('N').Substring(0, 10)
        [void]$list.Add([ordered]@{ id = $id; text = $text; category = $cat; topic = $topic; confidence = [Math]::Round($conf, 2); source = "[[$srcTitle]]"; sourcePath = $srcRel; evidence = $ev; date = $today; learnedAt = $now; status = 'new'; previously = @() })
        $r.added++; $r.texts += $text
    }
    $r
}

function Write-HGAIMemOutputs($list) {
    $P = Get-HGAIMemPaths; $cats = Get-HGAIMemCategories
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append("<!-- auto-profile:start -->`n## Learned from chats (auto)`n`n_{{AI_NAME}} fills this in from your chats. See, edit or forget anything from the Home card in PC Manager. Your own notes outside this section are never touched._`n")
    $any = $false
    foreach ($c in $cats.Keys) {
        $fs = @($list | Where-Object { $_.category -eq $c } | Sort-Object { $_.date } -Descending)
        if (-not $fs.Count) { continue }
        $any = $true
        [void]$sb.Append("`n### $($cats[$c])`n")
        foreach ($f in $fs) { $pv = ''; if (@($f.previously).Count) { $pv = ' (previously: ' + (@($f.previously) -join '; ') + ')' }; [void]$sb.Append("- $($f.text)$pv $($f.source) ($($f.date))`n") }
    }
    if (-not $any) { [void]$sb.Append("`n_Nothing learned yet. Chat with {{AI_NAME}} in PC Manager and this fills itself in._`n") }
    [void]$sb.Append("<!-- auto-profile:end -->")
    $auto = $sb.ToString()
    $dir = Split-Path -Parent $P.profile; if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir -Force) }
    if (Test-Path -LiteralPath $P.profile) {
        $t = [IO.File]::ReadAllText($P.profile)
        $m = [regex]::Match($t, '(?s)<!-- auto-profile:start -->.*?<!-- auto-profile:end -->')
        if ($m.Success) { $t = $t.Substring(0, $m.Index) + $auto + $t.Substring($m.Index + $m.Length) } else { $t = $t.TrimEnd() + "`n`n" + $auto + "`n" }
        if ($t -notmatch '(?m)^## Standing facts') {
            # add the (empty) Standing facts heading right after the title, their own text stays as it is
            $sf = "## Standing facts`n`n_The few things every AI should always know about you, one line each ending (since YYYY-MM). Only you add here; {{AI_NAME}} suggests, you approve._`n`n"
            $h1 = [regex]::Match($t, '(?m)^# .*\r?\n')
            if ($h1.Success) { $t = $t.Substring(0, $h1.Index + $h1.Length) + "`n" + $sf + $t.Substring($h1.Index + $h1.Length).TrimStart("`r", "`n") } else { $t = $sf + $t }
        }
    } else {
        $t = "---`nsummary: ""Who {{OWNER_PLAIN}} is: their own notes plus what {{AI_NAME}} learned from their chats.""`ntags: [me, profile]`n---`n# Profile`n`nWho {{OWNER_PLAIN}} is, for every AI on this PC ({{AI_NAME}} in PC Manager, Continue in VS Code, Obsidian). Write anything about yourself here; the AIs read this note first.`n`n## Standing facts`n`n_The few things every AI should always know about you, one line each ending (since YYYY-MM). Only you add here; {{AI_NAME}} suggests, you approve._`n`n$auto`n"
    }
    Save-HGFileAtomic $P.profile $t
    # wiki\me: one page per category, one line per fact with its [[source]]
    if (-not (Test-Path -LiteralPath $P.wikiMe)) { [void](New-Item -ItemType Directory -Path $P.wikiMe -Force) }
    foreach ($c in $cats.Keys) {
        $file = Join-Path $P.wikiMe ("Me - " + $cats[$c] + '.md')
        $fs = @($list | Where-Object { $_.category -eq $c } | Sort-Object { $_.date } -Descending)
        if (-not $fs.Count) { if (Test-Path -LiteralPath $file) { try { Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($file, 'OnlyErrorDialogs', 'SendToRecycleBin') } catch { } }; continue }
        $body = "---`nsummary: ""$($fs.Count) thing(s) {{AI_NAME}} learned about {{OWNER_PLAIN}}: $($cats[$c].ToLower()).""`ntags: [wiki, me, auto]`n---`n# Me - $($cats[$c])`n`nAuto-written by {{AI_NAME}} from {{OWNER_PLAIN}}'s chats. Full profile: [[Profile]].`n`n" + (($fs | ForEach-Object { "- $($_.text) Source: $($_.source) ($($_.date))" }) -join "`n") + "`n"
        Save-HGFileAtomic $file $body
    }
}

function Add-HGAIMemLog([string]$title, [string]$body) {
    $p = (Get-HGAIMemPaths).log
    $old = ''; if (Test-Path -LiteralPath $p) { $old = [IO.File]::ReadAllText($p) } else { $d = Split-Path -Parent $p; if (-not (Test-Path -LiteralPath $d)) { [void](New-Item -ItemType Directory -Path $d -Force) }; $old = "# Log`n" }
    Save-HGFileAtomic $p ($old.TrimEnd() + "`n`n## [$((Get-Date).ToString('yyyy-MM-dd'))] $title`n$body`n")
}

# Profile facts for the chat prompt: most relevant to the question first, capped (~1.5K tokens).
function Get-HGAIMemProfileText([string]$q, [int]$cap = 6000) {
    $sb = New-Object System.Text.StringBuilder
    # Standing facts (their own, top of Profile.md) always go first
    $stand = @(); try { $stand = @(Get-HGAIMemStanding) } catch { }
    if ($stand.Count) { [void]$sb.AppendLine('Standing facts (from {{OWNER_PLAIN}} themselves, always true):'); foreach ($s in $stand) { [void]$sb.AppendLine("- $s") } }
    $set = Get-HGAIChatSettings; if (-not $set.memory) { return $sb.ToString().TrimEnd() }
    $list = Read-HGAIMemFacts; if (-not $list.Count) { return $sb.ToString().TrimEnd() }
    $qw = Get-HGAIMemWords $q; $cats = Get-HGAIMemCategories
    if ($stand.Count) { [void]$sb.AppendLine('Learned from chats:') }
    $rows = foreach ($f in $list) { $fw = Get-HGAIMemWords "$($f.text) $($f.topic)"; [pscustomobject]@{ s = @($fw | Where-Object { $_ -in $qw }).Count; d = "$($f.date)"; t = "- ($($cats[$f.category])) $($f.text)" } }
    foreach ($r in @($rows | Sort-Object @{ e = { $_.s }; Descending = $true }, @{ e = { $_.d }; Descending = $true })) { if ($sb.Length + $r.t.Length -gt $cap) { break }; [void]$sb.AppendLine($r.t) }
    $sb.ToString().TrimEnd()
}

function Get-HGAIMemToday {
    $set = Get-HGAIChatSettings
    $list = Read-HGAIMemFacts; $since = (Get-Date).AddHours(-24); $cats = Get-HGAIMemCategories
    $out = @(foreach ($f in $list) {
        $t = [datetime]::MinValue; if (-not [datetime]::TryParse("$($f.learnedAt)", [ref]$t) -or $t -lt $since) { continue }
        [ordered]@{ id = $f.id; text = $f.text; category = $f.category; categoryName = $cats[$f.category]; source = $f.source; sourcePath = $f.sourcePath; learnedAt = $f.learnedAt; status = $(if ($f.status -eq 'kept') { 'kept' } else { 'new' }); previously = @($f.previously) }
    })
    $out = @($out | Sort-Object { $_.learnedAt } -Descending)
    $qs = @(); try { $Q = Read-HGAIMemQuestions; $qi = 0; $qs = @(foreach ($x in $Q.open) { [ordered]@{ i = $qi; topic = $x.topic; q = $x.q; a = $x.a }; $qi++ }) } catch { }
    [ordered]@{ ok = $true; enabled = $set.memory; review = $set.review; count = $out.Count; total = $list.Count; facts = $out; questions = $qs; profile = '02 Areas/Me/Profile.md'; questionsNote = '02 Areas/Me/Brain Questions.md' }
}

function Invoke-HGAIMemAction([string]$what, $body) {
    $P = Get-HGAIMemPaths
    try {
        return (Invoke-HGAIMemLocked {
            $list = Read-HGAIMemFacts
            if ($what -eq 'forget-all') {
                if (-not $body -or "$($body.confirm)" -cne 'FORGET') { return [ordered]@{ ok = $false; message = 'Type FORGET to confirm.'; code = 400 } }
                Add-Type -AssemblyName Microsoft.VisualBasic
                $bin = { param($p, [switch]$dir) if (Test-Path -LiteralPath $p) { if ($dir) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } } }
                # the auto section goes to the Recycle Bin as its own file, then Profile.md keeps only their own text
                if (Test-Path -LiteralPath $P.profile) {
                    $t = [IO.File]::ReadAllText($P.profile); $m = [regex]::Match($t, '(?s)<!-- auto-profile:start -->.*?<!-- auto-profile:end -->')
                    if ($m.Success) { $tmp = Join-Path $env:TEMP ("{{AI_NAME}} profile (forgotten " + (Get-Date).ToString('yyyy-MM-dd HHmm') + ").md"); [IO.File]::WriteAllText($tmp, $m.Value, (New-Object Text.UTF8Encoding($false))); & $bin $tmp }
                }
                & $bin $P.wikiMe -dir
                & $bin $P.store
                Write-HGAIMemOutputs @()
                Add-HGAIMemLog 'forget | everything learned' '{{OWNER_PLAIN}} asked to forget everything {{AI_NAME}} learned. The auto profile and wiki\me went to the Recycle Bin.'
                return [ordered]@{ ok = $true; message = 'Done. Everything learned is in the Recycle Bin.' }
            }
            $id = "$($body.id)"; $f = $null; foreach ($x in $list) { if ($x.id -eq $id) { $f = $x } }
            if (-not $f) { return [ordered]@{ ok = $false; message = 'That fact is already gone.'; code = 404 } }
            switch ($what) {
                'keep' { $f.status = 'kept' }
                'edit' {
                    $tx = ("$($body.text)" -replace '[\u2013\u2014]', '-' -replace '[\x00-\x1F]', ' ').Trim()
                    if ($tx.Length -lt 3 -or $tx.Length -gt 220) { return [ordered]@{ ok = $false; message = 'Keep it to one short line.'; code = 400 } }
                    if (Test-HGAIMemBlocked $tx) { return [ordered]@{ ok = $false; message = "That looks private (a number, password, address or work info), so I won't store it."; code = 400 } }
                    $f.text = $tx; $f.status = 'kept'; $f.date = (Get-Date).ToString('yyyy-MM-dd')
                }
                'forget' {
                    [void]$list.Remove($f)
                    # and its chat line
                    if ($f.sourcePath -and $f.evidence -and "$($f.evidence)".Length -ge 8) {
                        try {
                            $cp = [IO.Path]::GetFullPath((Join-Path $P.base ($f.sourcePath -replace '/', '\')))
                            if ($cp.StartsWith($P.base.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $cp)) {
                                $ct = [IO.File]::ReadAllText($cp); $paras = $ct -split "(\r?\n){2,}"; $ch = $false
                                $ev = "$($f.evidence)".ToLower()
                                for ($i = 0; $i -lt $paras.Count; $i++) { if ($paras[$i].ToLower().Contains($ev)) { $paras[$i] = '[forgotten]'; $ch = $true } }
                                if ($ch) { Save-HGFileAtomic $cp (($paras | Where-Object { $_ -notmatch '^\r?\n$' }) -join "`n`n") }
                            }
                        } catch { Write-HGLog "memory forget chat line: $($_.Exception.Message)" }
                    }
                }
            }
            Save-HGAIMemFacts $list
            Write-HGAIMemOutputs $list
            if ($what -eq 'forget') { Add-HGAIMemLog 'forget | one fact' '{{OWNER_PLAIN}} asked {{AI_NAME}} to forget a fact; it was removed from the profile and its chat.' }
            [ordered]@{ ok = $true; message = $(switch ($what) { 'keep' { 'Kept.' } 'edit' { 'Saved.' } default { 'Forgotten.' } }) }
        })
    } catch { Write-HGLog "memory $what : $($_.Exception.Message)"; [ordered]@{ ok = $false; message = 'Memory is busy right now. Try again in a moment.' } }
}

# After a saved chat: one hidden learner waits until the chat has been quiet for 5 min, then learns.
function Start-HGAIMemLearner {
    $set = Get-HGAIChatSettings; if (-not $set.memory) { return }
    $P = Get-HGAIMemPaths
    if (-not (Test-Path -LiteralPath $P.cache)) { [void](New-Item -ItemType Directory -Path $P.cache -Force) }
    [IO.File]::WriteAllText($P.lastChat, (Get-Date).ToString('o'))
    $st = Get-HGAIChatStore
    if ($st.learnerPid) { try { if (Get-Process -Id $st.learnerPid -ErrorAction Stop) { return } } catch { } }
    $ps1 = Join-Path $State.DevDir 'Developer - Hari\Tools\gift-modules\aichat-memory.ps1'
    if (-not (Test-Path -LiteralPath $ps1)) { return }
    $p = Start-Process -FilePath (Get-HGPsExe) -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $ps1 + '" -Mode AfterChat') -WindowStyle Hidden -PassThru
    $st.learnerPid = $p.Id
}

# Fact extraction (used by aichat-memory.ps1): strict JSON via Ollama's format schema.
function Invoke-HGAIMemExtract([string]$text, [string]$model) {
    $cats = @((Get-HGAIMemCategories).Keys)
    $sys = "You build a long-term profile of {{OWNER_PLAIN}} from what they said in a chat. Extract only durable facts about THEM that will still matter in a month: preferences, goals, projects, people they mention (first name only, with relationship and context), skills, routines, things they asked to remember, likes and dislikes. " +
        "Write each fact as one short plain sentence starting with ""{{OWNER_PLAIN}}"" (for example ""{{OWNER_PLAIN}} prefers Python over Java."" or ""{{OWNER_PLAIN}} wants to learn to bake bread this year."") and keep the specifics (tools, certs, names, times). topic: 2 to 4 words naming what the fact is about (for example ""favorite language"", ""certification goal"") so a newer fact on the same topic can replace an older one. confidence: 0 to 1. evidence: a short exact quote (under 15 words) from their message. " +
        "NEVER include: passwords, PINs or any codes, card, bank or account numbers, government IDs, addresses, phone numbers or emails, other people's contact details, anything about their employer's clients, internal systems or work code, anything they say not to remember. " +
        "Skip small talk, questions they asked, one-off tasks, PC readings and anything you are guessing. If there is nothing durable, return {""facts"":[]}."
    $schema = [ordered]@{ type = 'object'; properties = [ordered]@{ facts = [ordered]@{ type = 'array'; items = [ordered]@{ type = 'object'; properties = [ordered]@{ text = @{ type = 'string' }; category = [ordered]@{ type = 'string'; enum = $cats }; topic = @{ type = 'string' }; confidence = @{ type = 'number' }; evidence = @{ type = 'string' } }; required = @('text', 'category', 'topic', 'confidence', 'evidence') } } }; required = @('facts') }
    $req = [ordered]@{ model = $model; stream = $false; think = $false; keep_alive = '30m'; format = $schema; options = [ordered]@{ num_ctx = 32768; temperature = 0 }; messages = @([ordered]@{ role = 'system'; content = $sys }, [ordered]@{ role = 'user'; content = "Their messages:`n`n$text" }) }
    $json = ConvertTo-Json -Compress -Depth 12 -InputObject $req
    $r = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/chat' -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($json)) -ContentType 'application/json; charset=utf-8' -TimeoutSec 300 -UseBasicParsing
    $c = "$($r.message.content)"
    $o = $null; try { $o = $c | ConvertFrom-Json } catch { $m = [regex]::Match($c, '\{.*\}', 'Singleline'); if ($m.Success) { try { $o = $m.Value | ConvertFrom-Json } catch { } } }
    if (-not $o) { return @() }
    @($o.facts | Where-Object { $_ })
}

# ---------------------------------------------------------------- Brain Questions (02 Areas\Me\Brain Questions.md)
# Format from Hari's Second-Brain-Template (PC-Maintenance\snippets-brain-questions.md): topics as H2, "- Q: ..." plus an
# indented "  A::" line. The learn step files answers into the profile (source [[Brain Questions]]), removes answered
# questions, keeps the rest and tops the list back up to 5 aimed at the biggest gaps.
function Get-HGAIMemQPath { Join-Path (Get-HGAIMemPaths).base '02 Areas\Me\Brain Questions.md' }

function Read-HGAIMemQuestions {
    $p = Get-HGAIMemQPath
    $r = @{ open = (New-Object System.Collections.ArrayList); exists = (Test-Path -LiteralPath $p) }
    if (-not $r.exists) { return $r }
    $lines = [IO.File]::ReadAllText($p) -split "`r?`n"; $topic = 'More about you'
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match '^##\s+(.+?)\s*$') { $topic = $Matches[1]; continue }
        if ($lines[$i] -match '^\s*-\s*Q::?\s*(.+?)\s*$') {
            $q = $Matches[1]; $a = ''
            if ($i + 1 -lt $lines.Count -and $lines[$i + 1] -match '^\s*A::\s*(.*?)\s*$') { $a = $Matches[1]; $i++ }
            [void]$r.open.Add(@{ topic = $topic; q = $q; a = $a })
        }
    }
    $r
}

function Write-HGAIMemQuestions($open) {
    $p = Get-HGAIMemQPath; $d = Split-Path -Parent $p; if (-not (Test-Path -LiteralPath $d)) { [void](New-Item -ItemType Directory -Path $d -Force) }
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append("---`ntype: dashboard`nsummary: Questions {{AI_NAME}} has for you. Answer any, skip the rest.`n---`n# Brain Questions`n`n")
    [void]$sb.Append("> [!info] How this works`n> Type your answer after ``A::``. Skip whatever you want. {{AI_NAME}} picks up your answers, files them into your Profile, and writes new questions.`n")
    $topics = New-Object System.Collections.ArrayList
    foreach ($x in @($open)) { if (-not $topics.Contains($x.topic)) { [void]$topics.Add($x.topic) } }
    foreach ($tp in $topics) {
        [void]$sb.Append("`n## $tp`n")
        foreach ($x in @($open | Where-Object { $_.topic -eq $tp })) { [void]$sb.Append("- Q: $($x.q)`n  A:: $($x.a)`n") }
    }
    Save-HGFileAtomic $p $sb.ToString()
}

# Inline answer from the Home card: writes A:: for question i (must still match its text).
function Set-HGAIMemAnswer($body) {
    $i = -1; [void][int]::TryParse("$($body.i)", [ref]$i)
    $tx = ("$($body.text)" -replace '[--]', '-' -replace '[\x00-\x1F]', ' ').Trim()
    if ($tx.Length -lt 1 -or $tx.Length -gt 400) { return [ordered]@{ ok = $false; message = 'Keep the answer under 400 characters.'; code = 400 } }
    if (Test-HGAIMemBlocked $tx) { return [ordered]@{ ok = $false; message = "That looks private (a number, password, address or work info), so I won't store it."; code = 400 } }
    $res = Invoke-HGAIMemLocked {
        $Q = Read-HGAIMemQuestions
        if ($i -lt 0 -or $i -ge $Q.open.Count -or ("$($body.q)" -and $Q.open[$i].q -ne "$($body.q)")) { return [ordered]@{ ok = $false; message = 'That question changed. Refresh and try again.'; code = 409 } }
        $Q.open[$i].a = $tx
        Write-HGAIMemQuestions $Q.open
        [ordered]@{ ok = $true; message = 'Got it. I will file that into your profile in a few minutes.' }
    }
    if ($res.ok) { try { Start-HGAIMemLearner } catch { } }
    $res
}

# Standing facts: the "## Standing facts" list at the top of Profile.md (outside the auto block). Only {{OWNER_PLAIN}} adds there.
function Get-HGAIMemStanding {
    $p = (Get-HGAIMemPaths).profile
    if (-not (Test-Path -LiteralPath $p)) { return @() }
    $t = [IO.File]::ReadAllText($p)
    $t = [regex]::Replace($t, '(?s)<!-- auto-profile:start -->.*?<!-- auto-profile:end -->', '')
    $m = [regex]::Match($t, '(?ms)^## Standing facts\s*$(.*?)(?=^## |^# |\z)')
    if (-not $m.Success) { return @() }
    @($m.Groups[1].Value -split "`r?`n" | Where-Object { $_ -match '^\s*-\s+\S' } | ForEach-Object { ($_ -replace '^\s*-\s+', '').Trim() } | Select-Object -First 12)
}

# Learn step: file answers, remove answered questions, top back up to 5 aimed at the gaps.
function Update-HGAIMemQuestions([string]$model) {
    $Q = Read-HGAIMemQuestions
    $done = @($Q.open | Where-Object { "$($_.a)".Trim() })
    $res = @{ added = 0; updated = 0; filed = 0; asked = 0; texts = @(); flagged = @() }
    if ($done.Count) {
        $said = ($done | ForEach-Object { "Question: $($_.q)`nHis answer: $($_.a)" }) -join "`n`n"
        $facts = @(Invoke-HGAIMemExtract $said $model)
        # an answer that would change a Standing fact is not applied: it is flagged for {{OWNER_PLAIN}}
        $stand = @(Get-HGAIMemStanding)
        $keepF = @()
        foreach ($fx in $facts) {
            $fw = Get-HGAIMemWords "$($fx.text) $($fx.topic)"; $hit = $null
            foreach ($s in $stand) { $sw = Get-HGAIMemWords $s; $inter = @($fw | Where-Object { $_ -in $sw }).Count; if ($sw.Count -and ($inter / [Math]::Max(1, [Math]::Min($fw.Count, $sw.Count))) -ge 0.5) { $hit = $s } }
            if ($hit) { $res.flagged += "$($fx.text) (vs standing fact: $hit)" } else { $keepF += $fx }
        }
        $r = Invoke-HGAIMemLocked {
            $list = Read-HGAIMemFacts
            $m = Merge-HGAIMemFacts $list $keepF 'Brain Questions' '02 Areas/Me/Brain Questions.md'
            if ($m.added -or $m.updated) { Save-HGAIMemFacts $list; Write-HGAIMemOutputs $list }
            $m
        }
        $res.added = $r.added; $res.updated = $r.updated; $res.texts = $r.texts; $res.filed = $done.Count
    }
    $keep = @($Q.open | Where-Object { -not "$($_.a)".Trim() })
    $need = 5 - $keep.Count
    if ($need -gt 0) {
        $prof = ''; try { $prof = Get-HGAIMemProfileText '' 5000 } catch { }
        $asked = @($Q.open | ForEach-Object { $_.q }) + @($done | ForEach-Object { $_.q })
        $sys = "You help {{OWNER_PLAIN}}'s local AI get to know them. Write $need new short, casual questions (one line each, no long dashes) aimed at the biggest gaps in what is known about them below: things marked UNKNOWN, people or projects mentioned but thin, missing goals or routines, likes and dislikes, skills. Give each a short topic for grouping (like ""Goals"", ""People"", ""Routines"", ""Projects"", ""Likes""). Do not repeat or rephrase questions already asked. Never ask for passwords, codes, account or card numbers, IDs, addresses, other people's contact details, or anything work-confidential. No video game titles."
        $user = "What is known so far:`n$(if ($prof) { $prof } else { '(nothing yet, they just started)' })`n`nAlready asked:`n" + (($asked | Select-Object -Last 40) -join "`n")
        $schema = [ordered]@{ type = 'object'; properties = [ordered]@{ questions = [ordered]@{ type = 'array'; items = [ordered]@{ type = 'object'; properties = [ordered]@{ topic = @{ type = 'string' }; q = @{ type = 'string' } }; required = @('topic', 'q') } } }; required = @('questions') }
        $req = [ordered]@{ model = $model; stream = $false; think = $false; keep_alive = '30m'; format = $schema; options = [ordered]@{ num_ctx = 32768; temperature = 0.7 }; messages = @([ordered]@{ role = 'system'; content = $sys }, [ordered]@{ role = 'user'; content = $user }) }
        try {
            $json = ConvertTo-Json -Compress -Depth 10 -InputObject $req
            $r = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/chat' -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($json)) -ContentType 'application/json; charset=utf-8' -TimeoutSec 300 -UseBasicParsing
            $o = "$($r.message.content)" | ConvertFrom-Json
            foreach ($x in @($o.questions)) {
                $q = ("$($x.q)" -replace '[--]', ',' -replace '[\x00-\x1F]', ' ').Trim()
                $tp = ("$($x.topic)" -replace '[^\w ]', '').Trim(); if (-not $tp -or $tp.Length -gt 30) { $tp = 'More about you' }
                $tp = $tp.Substring(0, 1).ToUpper() + $tp.Substring(1)
                if ($q.Length -lt 8 -or $q.Length -gt 160 -or (Test-HGAIMemBlocked $q) -or $q -in $asked) { continue }
                if (-not $q.EndsWith('?')) { $q += '?' }
                $keep += @{ topic = $tp; q = $q; a = '' }; $res.asked++
                if ($keep.Count -ge 5) { break }
            }
        } catch { Write-HGLog "brain questions: $($_.Exception.Message)" }
    }
    if ($res.filed -or $res.asked -or -not $Q.exists) { Invoke-HGAIMemLocked { Write-HGAIMemQuestions $keep } | Out-Null }
    $res
}

# ================================================================ Gaming rule: no AI while they games unless they ask
# Same rule as Test-HGGaming (voice add-on): a fullscreen non-browser app in the foreground, or Game Mode engaged and
# not restored yet (Hari, 30 Nov: the AI stays off the WHOLE time Game Mode is on; no 2 h window). Their own taps still work.
# Returns a short reason or $null. Used by warm, the game watcher, the memory step and /api/ai/status.
function Get-HGAIChatGamingReason {
    try {
        $gm = Get-HGCached 'aichat.gamemode' 20 {
            $on = $false
            try {
                $gmLog = Join-Path (Split-Path $State.GameModePs1 -Parent) 'gamemode.log'
                if (Test-Path -LiteralPath $gmLog) {
                    $eng = $null; $res = $null
                    foreach ($l in @(Get-Content -LiteralPath $gmLog -Tail 300 -ErrorAction SilentlyContinue)) {
                        if ($l -match '^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\s+(ENGAGE done|restore)') { if ($Matches[3] -eq 'ENGAGE done') { $eng = "$($Matches[1])T$($Matches[2])" } else { $res = "$($Matches[1])T$($Matches[2])" } }
                    }
                    $boot = $null; try { $boot = (Get-HGBoot).ToString('s') } catch { }
                    $on = [bool]($eng -and (-not $boot -or $eng -gt $boot) -and (-not $res -or $eng -gt $res))
                }
            } catch { }
            $on
        }
        if ($gm) { return 'Game Mode is on' }
    } catch { }
    try {
        if (Get-Command Test-HGFullscreenGame -ErrorAction SilentlyContinue) { if (Test-HGFullscreenGame) { return 'a fullscreen game is running' } }
        elseif ('HGAIChatNative' -as [type]) { $q = [HGAIChatNative]::Quns(); if ($q -eq 3) { return 'a fullscreen game is running' } }
    } catch { }
    $null
}
function Test-HGAIChatGaming { Get-HGAIChatGamingReason }

# ================================================================ Adaptive model / context ("so it always runs")
# Default 8B at 32768. Not enough free VRAM (a game on the GPU) -> 8B at 16384 -> 1.7B at 32768. "Long read"
# (ai.chat.longContext) uses 40960 (the 8B's native max) when VRAM allows. A model that is already loaded is reused as is.
function Get-HGAIChatPick([switch]$Quiet) {
    $set = Get-HGAIChatSettings; $st = Get-HGAIChatStore
    $long = $false; try { $long = ((Get-HGSettings).ui['ai.chat.longContext'] -eq $true) } catch { }
    $main = $set.model; $light = 'huihui_ai/qwen3-abliterated:1.7b'
    $gaming = Get-HGAIChatGamingReason
    $loaded = @(); try { $State.Cache.Remove('ai'); $loaded = @((Get-HGAiStatus).models) } catch { }
    $isLoaded = { param($m) [bool](@($loaded) | Where-Object { "$($_.name)" -eq $m -or "$($_.name)" -eq "$m`:latest" }) }
    $free = $null; $freeIfMain = $null
    try {
        $g = Get-HGGpu
        if ($g -and $g.vramTotalMB) {
            $free = [long]$g.vramTotalMB - [long]$g.vramUsedMB
            $mainMB = 0; foreach ($m in $loaded) { if ("$($m.name)" -eq $main -or "$($m.name)" -eq "$main`:latest") { $mainMB = [long]$m.vramMB } }
            $freeIfMain = $free + $mainMB
        }
    } catch { }
    $plans = @()
    if ($long) { $plans += @{ model = $main; ctx = 40960; needMB = 8400; light = $false } }
    $plans += @(@{ model = $main; ctx = 32768; needMB = 7700; light = $false }, @{ model = $main; ctx = 16384; needMB = 6500; light = $true }, @{ model = $light; ctx = 32768; needMB = 3200; light = $true })
    # already loaded at the size we last used: keep it (no reload, fastest first token)
    if ((& $isLoaded $main) -and $st.lastCtx -and $st.lastModel -eq $main -and -not $gaming -and ([bool]$long -eq ([int]$st.lastCtx -ge 40960))) { return @{ model = $main; ctx = [int]$st.lastCtx; light = ([int]$st.lastCtx -lt 32768); free = $free; gaming = $gaming } }
    if ($null -eq $freeIfMain) { if ($gaming) { return @{ model = $light; ctx = 32768; light = $true; free = $null; gaming = $gaming } }; return @{ model = $main; ctx = $(if ($long) { 40960 } else { 32768 }); light = $false; free = $null; gaming = $gaming } }
    foreach ($p in $plans) {
        $avail = $(if ($p.model -eq $main) { $freeIfMain } else { $free })
        if ($avail -ge $p.needMB + 400) { return @{ model = $p.model; ctx = $p.ctx; light = $p.light; free = $free; gaming = $gaming } }
    }
    @{ model = $light; ctx = 16384; light = $true; free = $free; gaming = $gaming }
}

# ================================================================ Safe actions ("open Steam", "open my notes", "start Game Mode")
# Allowed only: open_app(id from /api/apps, available), open_note(vault path), start_game_mode / stop_ai (confirm first),
# navigate(view inside PC Manager), log_life (the normal log confirm flow). Nothing else runs: no commands, URLs or paths.
function Get-HGAIChatViews { [ordered]@{ home = 'home'; 'home page' = 'home'; dashboard = 'home'; stats = 'stats'; statistics = 'stats'; energy = 'energy'; storage = 'storage'; network = 'netstats'; 'coding stats' = 'codestats'; games = 'library'; launchers = 'library'; clips = 'clips'; fans = 'fans'; cooling = 'fans'; coding = 'coding'; care = 'diag'; diagnostics = 'diag'; 'health check' = 'diag'; updates = 'updates'; 'clean up' = 'cleanup'; cleanup = 'cleanup'; journal = 'journal'; guides = 'guides'; settings = 'settings'; life = 'life'; 'ai tools' = 'ai'; chat = 'aichat' } }

function Find-HGAIChatAction([string]$text) {
    $t = ($text.ToLower() -replace '[^a-z0-9 .:\\/-]', ' ' -replace '\s+', ' ').Trim()
    if ($t.Length -gt 120) { return $null }
    if ($t -notmatch '^(hey |yo |ok |okay )?(can you |could you |please |pls )?(open|launch|start|run|fire up|bring up|pull up|go to|take me to|show me|show|switch to|stop|close|turn on|turn off|engage|unload)\b\s*(up\s+)?(the |my )?(.*)$') { return $null }
    $verb = $Matches[3]; $rest = ($Matches[6] -replace '\b(please|pls|for me|now|app|application|real quick)\b', '').Trim(' ', '.')
    if (-not $rest) { return $null }
    # anything that looks like a path, URL or command is refused outright
    if ($rest -match '[a-z]:\\|\\\\|https?:|www\.|\.(exe|bat|cmd|ps1|vbs|lnk|js|py)\b|\bcmd\b|powershell|script|command|registry|regedit') { return @{ tool = 'none'; message = "I can't do that yet. I can open your apps and notes, switch pages here, or start Game Mode." } }
    if ($rest -match '^game ?mode' -or $rest -match '^gaming mode') { if ($verb -in 'stop', 'close', 'turn off') { return @{ tool = 'none'; message = 'Game Mode turns off when you open the Game Mode app and press Restore.' } }; return @{ tool = 'start_game_mode'; label = 'Start Game Mode? It closes background apps and the AI tools so your games get the whole PC.' } }
    if ($verb -in 'stop', 'close', 'turn off', 'unload' -and $rest -match '^(the )?(ai|ais|ai tools|local ai|models?|ollama|my ai)\b') { return @{ tool = 'stop_ai'; label = 'Stop the local AI tools and free the graphics memory? I go quiet until you ask again.' } }
    if ($verb -in 'stop', 'close', 'turn off', 'unload') { return @{ tool = 'none'; message = "I can't close apps yet. I can start Game Mode, which closes background apps for you." } }
    # my notes / vault / second brain / a note by name
    if ($rest -match '^(notes|vault|second brain|brain|obsidian|my ai vault)$') { return @{ tool = 'open_app'; id = 'obsidian' } }
    if ($rest -match '^(my )?(profile|brain questions|daily note|today.?s note)$') {
        $map = @{ profile = '02 Areas/Me/Profile.md'; 'brain questions' = '02 Areas/Me/Brain Questions.md' }
        $k = $Matches[2]; if ($map[$k]) { return @{ tool = 'open_note'; path = $map[$k] } }
        return @{ tool = 'open_note'; path = '05 Daily/' + (Get-Date).ToString('yyyy-MM-dd') + '.md' }
    }
    if ($rest -match '^(the )?note (called |named )?(.+)$' -or $rest -match '^(.+?) note$') {
        $name = $Matches[$Matches.Count - 1].Trim(); try { $idx = Get-HGAIChatIndex; foreach ($n in $idx.notes.Values) { if ($n.tl -eq $name) { return @{ tool = 'open_note'; path = $n.rel } } } } catch { }
    }
    # pages inside PC Manager
    $views = Get-HGAIChatViews
    $vk = ($rest -replace '\b(page|tab|view|section)\b', '').Trim()
    if ($verb -in 'go to', 'take me to', 'show me', 'show', 'switch to', 'open' -and $views.Contains($vk) -and $vk -notin 'games') { return @{ tool = 'navigate'; view = $views[$vk]; name = $vk } }
    # apps from the launch whitelist (available only)
    Update-HGApps
    $apps = @($State.Apps | Where-Object { $_.available -and $_.id -notmatch '^(mole-|stop-)' })
    $best = $null; $bs = 0
    foreach ($a in $apps) {
        $n = "$($a.name)".ToLower(); $id = "$($a.id)".ToLower()
        $s = 0
        if ($rest -eq $n -or $rest -eq $id -or $rest -eq ($id -replace '-', ' ')) { $s = 100 }
        elseif ($n.StartsWith($rest) -and $rest.Length -ge 3) { $s = 60 }
        elseif ($rest.Length -ge 4 -and $n.Contains($rest)) { $s = 40 }
        elseif ($rest.StartsWith($n) -and $n.Length -ge 3) { $s = 30 }
        if ($s -gt $bs) { $bs = $s; $best = $a }
    }
    if ($best) { return @{ tool = 'open_app'; id = $best.id; name = $best.name } }
    if ($views.Contains($vk)) { return @{ tool = 'navigate'; view = $views[$vk]; name = $vk } }
    # a clear "open/launch X" we can't match gets a plain no; anything else is just a normal chat message
    if ($verb -in 'open', 'launch', 'fire up') { return @{ tool = 'none'; message = "I can't do that yet. I can open your apps (like Steam, VS Code or Obsidian), your notes, pages here, or start Game Mode." } }
    $null
}

# Runs an action: opening things happens right away; Game Mode and stop-AI come back to the page for an OK first.
function Invoke-HGAIChatAction($a) {
    switch ($a.tool) {
        'open_app' {
            $r = Invoke-HGLaunch $a.id
            if ($r -is [System.Collections.IDictionary] -and $r.Contains('code')) { $r.Remove('code') }
            $nm = "$($a.name)"; if (-not $nm) { $nm = $a.id }
            return @{ text = $(if ($r.ok) { "$($r.message)" } else { "$($r.message)" }); action = [ordered]@{ tool = 'open_app'; id = $a.id; ok = [bool]$r.ok } }
        }
        'open_note' {
            $r = Invoke-HGAIChatOpenNote @{ path = $a.path }
            $nm = [IO.Path]::GetFileNameWithoutExtension($a.path)
            return @{ text = $(if ($r.ok) { "Opening [[$nm]]..." } else { "$($r.message)" }); action = [ordered]@{ tool = 'open_note'; path = $a.path; ok = [bool]$r.ok }; sources = @([ordered]@{ title = $nm; path = $a.path }) }
        }
        'navigate' { return @{ text = "Taking you to $($a.name)..."; action = [ordered]@{ tool = 'navigate'; view = $a.view; ok = $true } } }
        'start_game_mode' { return @{ text = $a.label; action = [ordered]@{ tool = 'start_game_mode'; actionId = 'game-mode-engage'; confirm = $true } } }
        'stop_ai' { return @{ text = $a.label; action = [ordered]@{ tool = 'stop_ai'; actionId = 'stop-ai'; confirm = $true } } }
    }
    @{ text = "$($a.message)"; action = [ordered]@{ tool = 'none' } }
}

# ================================================================ Game watcher (helper mode, own runspace, every 5 s)
# When gaming starts: unload the Ollama models and stop the voice service, unless they used the AI during this game.
# If they did (explicit request mid-game), they unload again after 5 min of no use while the game runs.
# Hari (30 Nov): "AI only turn on when they want it, don't leave it on." Hari later: auto off after 30 min of no use. Models unload 30 min after the last use (keep_alive 30m).
# Once nothing is loaded for 2 min and they have not used it for 30 min, stop the Ollama server too. Checked at most once a minute.
function Invoke-HGAIChatIdleOff {
    $st = Get-HGAIChatStore
    if ($st.idleCheckAt -and ((Get-Date) - $st.idleCheckAt).TotalSeconds -lt 60) { return }
    $st.idleCheckAt = Get-Date
    if (-not (Test-HGAIChatUp)) { $st.emptySince = $null; return }
    foreach ($j in @($st.jobs.Values)) { if ($j.state -in 'starting', 'running') { $st.emptySince = $null; return } }
    if ($st.warm -and $st.warm.state -in 'starting', 'running') { $st.emptySince = $null; return }
    if ($st.lastUserAt -and ((Get-Date) - $st.lastUserAt).TotalMinutes -lt 30) { $st.emptySince = $null; return }
    $loaded = 1
    try { $ps = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/ps' -TimeoutSec 2 -UseBasicParsing; $loaded = @($ps.models).Count } catch { return }
    if ($loaded -gt 0) { $st.emptySince = $null; return }
    if (-not $st.emptySince) { $st.emptySince = Get-Date; return }
    if (((Get-Date) - $st.emptySince).TotalMinutes -lt 2) { return }
    $n = 0
    foreach ($p in @(Get-Process -Name 'ollama', 'ollama app' -ErrorAction SilentlyContinue)) { try { Stop-Process -Id $p.Id -ErrorAction Stop; $n++ } catch { } }
    $st.emptySince = $null; $st.startedByGift = $false; $st.startAt = $null; $State.Cache.Remove('ai')
    Write-HGLog "aichat: AI idle, turned the AI off (stopped $n Ollama process(es))"
}

function Invoke-HGAIChatGameTick {
    $st = Get-HGAIChatStore
    $g = Get-HGAIChatGamingReason
    try { Invoke-HGAIChatIdleOff } catch { }
    # alt-tab or a menu must not reset the grace: only 90 s of continuous not-gaming ends the game
    if (-not $g) { if ($st.gameSince -and (-not $st.lastGameAt -or ((Get-Date) - $st.lastGameAt).TotalSeconds -ge 90)) { $st.gameSince = $null; $st.gameUnloadedFor = $null; $st.lastGameAt = $null }; return }
    $st.lastGameAt = Get-Date
    if (-not $st.gameSince) { $st.gameSince = Get-Date; Write-HGLog "aichat: gaming started ($g)" }
    $busy = $false; foreach ($j in @($st.jobs.Values)) { if ($j.state -in 'starting', 'running') { $busy = $true } }
    if ($busy) { return }
    $used = $st.lastUserAt -and $st.lastUserAt -gt $st.gameSince
    if ($used -and ((Get-Date) - $st.lastUserAt).TotalMinutes -lt 5) { return }
    $marker = $(if ($used) { $st.lastUserAt.ToString('o') } else { 'game' })
    if ($st.gameUnloadedFor -eq $marker) { return }
    $st.gameUnloadedFor = $marker
    $n = 0
    if (Test-HGAIChatUp) {
        try {
            $ps = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/ps' -TimeoutSec 2 -UseBasicParsing
            foreach ($m in @($ps.models)) {
                $b = ConvertTo-Json -Compress -InputObject ([ordered]@{ model = "$($m.name)"; keep_alive = 0 })
                try { $null = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/generate' -Method Post -Body $b -ContentType 'application/json' -TimeoutSec 10 -UseBasicParsing; $n++ } catch { }
            }
        } catch { }
    }
    $v = $false
    $vs = $State.Cache['voiceStart']; $voiceByUser = [bool]($vs -and $vs.user)
    try { if (-not $voiceByUser -and (Get-Command Stop-HGVoice -ErrorAction SilentlyContinue) -and (Get-Command Get-HGVoicePortOpen -ErrorAction SilentlyContinue) -and (Get-HGVoicePortOpen)) { $null = Stop-HGVoice; $v = $true } } catch { }
    if ($n -or $v) { Write-HGLog "aichat: gaming ($g), unloaded $n model(s)$(if ($v) { ' and stopped voice' })$(if ($used) { ' after 5 min idle' })" }
    $State.Cache.Remove('ai')
}

# ---- start the game watcher (helper mode only; never in the memory script or a second copy)
if ((Get-Variable -Name Helper -ValueOnly -ErrorAction SilentlyContinue) -and -not $State.AIChatWatcher) {
    try {
        $hgAiIss = [System.Management.Automation.Runspaces.InitialSessionState]::CreateDefault()
        $hgAiIss.Variables.Add((New-Object System.Management.Automation.Runspaces.SessionStateVariableEntry('State', $State, '')))
        foreach ($hgAiF in (Get-ChildItem function: | Where-Object { $_.Name -match '-HG' })) { $hgAiIss.Commands.Add((New-Object System.Management.Automation.Runspaces.SessionStateFunctionEntry($hgAiF.Name, $hgAiF.Definition))) }
        $hgAiRs = [runspacefactory]::CreateRunspace($hgAiIss); $hgAiRs.ApartmentState = 'STA'; $hgAiRs.Open()
        $hgAiPs = [powershell]::Create(); $hgAiPs.Runspace = $hgAiRs
        [void]$hgAiPs.AddScript({
            $mx = New-Object Threading.Mutex($false, 'Local\PCManager-AIGameWatch')
            $got = $false; try { $got = $mx.WaitOne(0) } catch [Threading.AbandonedMutexException] { $got = $true } catch { }   # a killed helper leaves the mutex abandoned: take it over
            if (-not $got) { return }
            try { Initialize-HGAIChatNative } catch { }
            while ($true) { try { Invoke-HGAIChatGameTick } catch { }; Start-Sleep -Seconds 5 }
        })
        $State.AIChatWatcher = @{ PS = $hgAiPs; Handle = $hgAiPs.BeginInvoke() }
        Write-HGLog 'ai chat game watcher started'
    } catch { Write-HGLog "ai chat game watcher: $($_.Exception.Message)" }
}