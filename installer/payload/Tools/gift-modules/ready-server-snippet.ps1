# PC Manager add-on: "Is everything ready?" (Care > Ready check, page module ready.js).
# Inspired by the "Offline check" screen in the offline kit: one row per part with a plain state and a Fix button.
#
# Routes (after the shell's token/origin checks, via Invoke-HGExtraRoute*):
#   GET  /api/ready       -> { ok, generated, ageSec, checking, summary:{total, ready, needFix, off, starting}, rows:[row] }
#        row = { id, name, state: ready|starting|missing|off|error, detail, info, fix: { label, action, step? } | null }
#        fix.action is one of:  fix:<id> (POST /api/ready/fix), launch:<existing launch id>, go:#<view>, hari (needs Hari; step says what)
#   POST /api/ready/fix {id} -> { ok, message }   whitelist only: start-ollama, start-voice, start-sensors, run-imports, open-vault
#
# Cached 10 s. All checks run in a background runspace (never on the request thread); a request only reads the cache and,
# when it is stale, kicks off a refresh. Never fixes anything by itself. Nothing here needs admin.

function Get-HGReadyCheckScript {
    # self-contained (runs in its own runspace): $S = the shared $State hashtable
    return {
        param($S)
        $ErrorActionPreference = 'SilentlyContinue'
        $rows = New-Object System.Collections.ArrayList
        function Add-Row($id, $name, $state, $detail, $info, $fix) { [void]$rows.Add([ordered]@{ id = $id; name = $name; state = $state; detail = $detail; info = $info; fix = $fix }) }
        function Fx($label, $action, $step) { $f = [ordered]@{ label = $label; action = $action }; if ($step) { $f.step = $step }; $f }
        function Test-Port([int]$port, [int]$ms = 300) { $c = New-Object System.Net.Sockets.TcpClient; try { $ar = $c.BeginConnect('127.0.0.1', $port, $null, $null); return ($ar.AsyncWaitHandle.WaitOne($ms) -and $c.Connected) } catch { return $false } finally { $c.Close() } }
        function Get-Http([string]$url, [int]$ms = 2500, [bool]$token = $false) {
            try {
                $rq = [System.Net.HttpWebRequest]::Create($url); $rq.Method = 'GET'; $rq.Timeout = $ms; $rq.ReadWriteTimeout = $ms; $rq.Proxy = $null; $rq.KeepAlive = $false
                if ($token) { $rq.Headers.Add('X-HG-Token', $S.Token) }
                $rs = $rq.GetResponse(); try { $sr = New-Object IO.StreamReader($rs.GetResponseStream()); $t = $sr.ReadToEnd(); $sr.Close() } finally { $rs.Close() }
                return @{ code = 200; json = ($t | ConvertFrom-Json) }
            } catch [System.Net.WebException] {
                $code = 0; if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode; $_.Exception.Response.Close() }
                return @{ code = $code; json = $null }
            } catch { return @{ code = 0; json = $null } }
        }
        $dev = $S.DevDir; $prof = $S.Profile; if (-not $prof) { $prof = $env:USERPROFILE }
        $vault = Join-Path $dev '{{AI_NAME}}'
        $tasks = @{}; try { foreach ($t in @(Get-ScheduledTask -TaskName 'PCManager-*' -ErrorAction SilentlyContinue) + @(Get-ScheduledTask -TaskName 'HarisGift-*' -ErrorAction SilentlyContinue)) { $tasks[$t.TaskName] = "$($t.State)" } } catch { }
        # Legacy names: installs made before the rename to PC Manager have HarisGift-Memory; the separately installed
        # HariAI add-on still registers its weekly task as HarisGift-Weekly. Map them so the check finds either name.
        if (-not $tasks['PCManager-Memory'] -and $tasks['HarisGift-Memory']) { $tasks['PCManager-Memory'] = $tasks['HarisGift-Memory'] }
        if (-not $tasks['PCManager-Weekly'] -and $tasks['HarisGift-Weekly']) { $tasks['PCManager-Weekly'] = $tasks['HarisGift-Weekly'] }

        # 1. helper (this process)
        $mode = if ($S.Helper) { 'in the background' } else { 'in window mode' }
        $since = ''; try { $since = ([datetime]$S.Started).ToString('h:mm tt') } catch { }
        Add-Row 'helper' 'Background part' 'ready' "Running $mode since $since." 'The app''s background part is the small local program behind this app. It reads your PC stats and runs the buttons. It only listens on this PC.' $null

        # 2. sensors task + live.json freshness
        $live = Join-Path $S.Telemetry 'live.json'; $age = $null
        if (Test-Path -LiteralPath $live) { $age = [int]((Get-Date) - (Get-Item -LiteralPath $live).LastWriteTime).TotalSeconds }
        $sinfo = 'The sensor collector (task PCManager-Sensors) writes temperatures, fan speeds and load every 2 seconds. It runs on demand, only while PC Manager is open. Without it the stats pages go quiet.'
        $st = $tasks['PCManager-Sensors']
        if (-not $st) { Add-Row 'sensors' 'Sensors' 'missing' 'The sensor task is not set up.' $sinfo (Fx 'Needs Hari' 'hari' 'Re-run PC Manager installer step that registers the PCManager-Sensors task (needs admin).') }
        elseif ($null -ne $age -and $age -le 15) { Add-Row 'sensors' 'Sensors' 'ready' "Live readings, updated $age s ago." $sinfo $null }
        elseif ($st -eq 'Running') { Add-Row 'sensors' 'Sensors' 'starting' $(if ($null -ne $age) { "The task runs but the last reading is $([math]::Round($age / 60)) min old." } else { 'The task runs, no readings yet.' }) $sinfo $(if ($null -ne $age -and $age -gt 120) { Fx 'Needs Hari' 'hari' 'Restart the PCManager-Sensors task in Task Scheduler (it runs with admin rights).' } else { $null }) }
        elseif ($st -eq 'Disabled') { Add-Row 'sensors' 'Sensors' 'off' 'The sensor task is turned off.' $sinfo (Fx 'Needs Hari' 'hari' 'Enable the PCManager-Sensors task in Task Scheduler (needs admin).') }
        else { Add-Row 'sensors' 'Sensors' 'off' 'The sensor task is not running right now.' $sinfo (Fx 'Start sensors' 'fix:start-sensors') }

        # 3. Ollama installed / running (read only, no auto start)
        $ol = $S.Ollama; if (-not $ol) { $ol = Join-Path $S.DevDir 'AI\Ollama\Program\ollama.exe' }
        $olInfo = 'Ollama runs the local AI model. It starts when you chat and is left off otherwise so games get the whole graphics card.'
        $olUp = $false
        if (-not (Test-Path -LiteralPath $ol)) { Add-Row 'ollama' 'Ollama (local AI engine)' 'missing' 'Ollama is not installed.' $olInfo (Fx 'Needs Hari' 'hari' 'Install Ollama for Windows (per user install, then re-check).') }
        else {
            $v = $null; if (Test-Port 11434) { $v = (Get-Http 'http://127.0.0.1:11434/api/version' 1500).json }
            if ($v -and $v.version) { $olUp = $true; Add-Row 'ollama' 'Ollama (local AI engine)' 'ready' "Running (version $($v.version))." $olInfo $null }
            elseif (Get-Process ollama -ErrorAction SilentlyContinue) { Add-Row 'ollama' 'Ollama (local AI engine)' 'starting' 'Starting up...' $olInfo $null }
            else { Add-Row 'ollama' 'Ollama (local AI engine)' 'off' 'Installed, not running. It starts by itself when you chat.' $olInfo (Fx 'Start AI' 'fix:start-ollama') }
        }

        # 4-5. models (manifest files)
        $mroot = [Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User'); if (-not $mroot) { $mroot = Join-Path $dev 'AI\Ollama\Models' }
        $man = Join-Path $mroot 'manifests\registry.ollama.ai'
        $m1 = Join-Path $man 'huihui_ai\qwen3-abliterated\8b'
        if (Test-Path -LiteralPath $m1) { Add-Row 'model-main' 'Main AI model' 'ready' 'Qwen3 8B is downloaded.' 'The brain the chat, the orb and the weekly note use ({{CHAT_MODEL}}). It lives on this PC.' $null }
        else { Add-Row 'model-main' 'Main AI model' 'missing' 'Qwen3 8B is not downloaded.' 'The brain the chat, the orb and the weekly note use ({{CHAT_MODEL}}).' (Fx 'Needs Hari' 'hari' 'Run: ollama pull {{CHAT_MODEL}} (needs internet once).') }
        $m2 = Join-Path $man 'library\nomic-embed-text\latest'
        if (Test-Path -LiteralPath $m2) { Add-Row 'model-embed' 'Search model' 'ready' 'nomic-embed-text is downloaded.' 'A small model that lets Obsidian find notes by meaning, not just exact words.' $null }
        else { Add-Row 'model-embed' 'Search model' 'missing' 'nomic-embed-text is not downloaded.' 'A small model that lets Obsidian find notes by meaning.' (Fx 'Needs Hari' 'hari' 'Run: ollama pull nomic-embed-text (needs internet once).') }

        # 6. context settings
        $fa = [Environment]::GetEnvironmentVariable('OLLAMA_FLASH_ATTENTION', 'User'); $kv = [Environment]::GetEnvironmentVariable('OLLAMA_KV_CACHE_TYPE', 'User')
        $ctxLen = $null; $cy = Join-Path $prof '.continue\config.yaml'
        if (Test-Path -LiteralPath $cy) {
            $inMain = $false
            foreach ($ln in [IO.File]::ReadAllLines($cy)) {
                if ($ln -match '^\s*-\s*name:') { $inMain = $false }
                if ($ln -match 'model:\s*{{CHAT_MODEL}}\s*$') { $inMain = $true }
                if ($inMain -and $ln -match 'contextLength:\s*(\d+)') { $ctxLen = [int]$Matches[1]; break }
            }
        }
        $bad = @(); if ("$fa" -ne '1') { $bad += 'flash attention is off' }; if (-not $kv) { $bad += 'the memory saver (KV cache type) is not set' }; if ($ctxLen -ne 32768) { $bad += $(if ($ctxLen) { "VS Code uses $ctxLen tokens, not 32768" } else { 'VS Code (Continue) has no 32K setting for Qwen3 8B' }) }
        $cinfo = 'These let the AI hold a long conversation (32K tokens, about 24,000 words) without running out of graphics memory.'
        if (-not $bad.Count) { Add-Row 'context' 'Long memory settings' 'ready' "32K context, flash attention on, cache $kv." $cinfo $null }
        else { Add-Row 'context' 'Long memory settings' 'error' ('Not quite: ' + ($bad -join ', ') + '.') $cinfo (Fx 'Needs Hari' 'hari' 'Set user env OLLAMA_FLASH_ATTENTION=1 and OLLAMA_KV_CACHE_TYPE=q8_0, and contextLength 32768 for Qwen3 8B in ~\.continue\config.yaml, then restart Ollama.') }

        # 7. voice service
        $vd = Join-Path $dev 'AI\Voice'
        $vinfo = 'Speech to text and text to speech for the orb. Runs on this PC only and turns itself off after 30 quiet minutes.'
        if (-not (Test-Path -LiteralPath (Join-Path $vd '.venv\Scripts\pythonw.exe')) -or -not (Test-Path -LiteralPath (Join-Path $vd 'voice_service.py'))) { Add-Row 'voice' 'Voice' 'missing' 'The voice files are not installed.' $vinfo (Fx 'Needs Hari' 'hari' 'Re-run the voice service install (AI\Voice: .venv + voice_service.py).') }
        elseif (Test-Port 48779) {
            $h = (Get-Http ($base + 'voice/status') 3000 $true).json; if ($h -and $h.health) { $h = $h.health }
            if ($h -and $h.ok -and $h.stt -eq 'ready' -and $h.tts -eq 'ready') { Add-Row 'voice' 'Voice' 'ready' 'Listening and speaking are warm.' $vinfo $null }
            elseif ($h -and ($h.stt -eq 'error' -or $h.tts -eq 'error')) { Add-Row 'voice' 'Voice' 'error' "The voice service hit a problem (listen: $($h.stt), speak: $($h.tts))." $vinfo (Fx 'Needs Hari' 'hari' 'Check AI\Voice\voice_service.log.') }
            else { Add-Row 'voice' 'Voice' 'starting' 'Warming up the voice models...' $vinfo $null }
        } else { Add-Row 'voice' 'Voice' 'off' 'Installed, sleeping. It wakes when you tap the orb.' $vinfo (Fx 'Wake voice' 'fix:start-voice') }

        # 8. vault
        $vinf = 'Your second brain: the Obsidian notes folder where daily notes, chats and what the AI learns about you are kept.'
        if ((Test-Path -LiteralPath $vault) -and (Test-Path -LiteralPath (Join-Path $vault '05 Daily'))) { Add-Row 'vault' 'Notes vault' 'ready' 'Found at Developer\{{AI_NAME}}.' $vinf (Fx 'Open folder' 'fix:open-vault') }
        elseif (Test-Path -LiteralPath $vault) { Add-Row 'vault' 'Notes vault' 'error' 'Found, but the 05 Daily folder is missing.' $vinf (Fx 'Needs Hari' 'hari' 'Restore 05 Daily in Developer\{{AI_NAME}} from the vault backup.') }
        else { Add-Row 'vault' 'Notes vault' 'missing' 'Developer\{{AI_NAME}} is not there.' $vinf (Fx 'Needs Hari' 'hari' 'Restore the {{AI_NAME}} vault folder from the backup.') }

        # 9. Obsidian installed + vault registered
        $oexe = Join-Path $env:LOCALAPPDATA 'Programs\Obsidian\Obsidian.exe'; $oinfo = 'Obsidian is the notes app that opens your vault. It needs to know where the vault is once.'
        $reg = $false; $oj = Join-Path $env:APPDATA 'obsidian\obsidian.json'
        if (Test-Path -LiteralPath $oj) { try { $cfg = [IO.File]::ReadAllText($oj) | ConvertFrom-Json; foreach ($p in @($cfg.vaults.PSObject.Properties)) { if ("$($p.Value.path)".TrimEnd('\') -ieq $vault) { $reg = $true } } } catch { } }
        if (-not (Test-Path -LiteralPath $oexe)) { Add-Row 'obsidian' 'Obsidian' 'missing' 'Obsidian is not installed.' $oinfo (Fx 'Needs Hari' 'hari' 'Install Obsidian for Windows (per user install), then open {{AI_NAME}} once.') }
        elseif (-not $reg) { Add-Row 'obsidian' 'Obsidian' 'missing' 'Installed, but it does not know your vault yet.' $oinfo (Fx 'Open {{AI_NAME}}' 'launch:my-ai-start') }
        else { Add-Row 'obsidian' 'Obsidian' 'ready' 'Installed and your vault is in its list.' $oinfo (Fx 'Open Obsidian' 'launch:obsidian') }

        # 10. Smart Second Brain plugin
        $pd = Join-Path $vault '.obsidian\plugins\smart-second-brain'; $pinfo = 'The Obsidian plugin that lets you chat with your notes using the local AI.'
        $pon = $false; try { $pl = [IO.File]::ReadAllText((Join-Path $vault '.obsidian\community-plugins.json')) | ConvertFrom-Json; $pon = [bool](@($pl | ForEach-Object { $_ }) -contains 'smart-second-brain') } catch { }
        if ((Test-Path -LiteralPath (Join-Path $pd 'main.js')) -and (Test-Path -LiteralPath (Join-Path $pd 'manifest.json'))) {
            if ($pon) { Add-Row 'ssb' 'Smart Second Brain plugin' 'ready' 'Installed and turned on in the vault.' $pinfo $null }
            else { Add-Row 'ssb' 'Smart Second Brain plugin' 'off' 'Installed but turned off.' $pinfo (Fx 'Needs Hari' 'hari' 'Obsidian > Settings > Community plugins: turn on Smart Second Brain.') }
        } else { Add-Row 'ssb' 'Smart Second Brain plugin' 'missing' 'The plugin files are not in the vault.' $pinfo (Fx 'Needs Hari' 'hari' 'Copy the smart-second-brain plugin into {{AI_NAME}}\.obsidian\plugins.') }

        # 11. Continue rules
        $r1 = @(Get-ChildItem -LiteralPath (Join-Path $prof '.continue\rules') -Filter *.md -File -ErrorAction SilentlyContinue).Count
        $r2 = @(Get-ChildItem -LiteralPath (Join-Path $vault '.continue\rules') -Filter *.md -File -ErrorAction SilentlyContinue).Count
        $crinfo = 'Continue is the AI assistant inside VS Code. Its rules tell it who you are and to read your Profile first.'
        if ($r1 -and $r2) { Add-Row 'continue' 'VS Code AI rules' 'ready' "$r1 personal rules and $r2 vault rules found." $crinfo $null }
        elseif ($r1 -or $r2) { Add-Row 'continue' 'VS Code AI rules' 'error' $(if ($r1) { 'Personal rules found, vault rules missing.' } else { 'Vault rules found, personal rules missing.' }) $crinfo (Fx 'Needs Hari' 'hari' 'Restore the Continue rules (~\.continue\rules and {{AI_NAME}}\.continue\rules).') }
        else { Add-Row 'continue' 'VS Code AI rules' 'missing' 'No Continue rules found.' $crinfo (Fx 'Needs Hari' 'hari' 'Restore the Continue rules (~\.continue\rules and {{AI_NAME}}\.continue\rules).') }

        # 12. importers env
        $imp = Join-Path $dev 'AI\Life-Importers'; $iinfo = 'Turns exports you drop in 00 Inbox\Imports (bank, health, and so on) into notes. Everything stays on this PC.'
        if ((Test-Path -LiteralPath (Join-Path $imp '.venv\Scripts\python.exe')) -and (Test-Path -LiteralPath (Join-Path $imp 'run_importers.py'))) { Add-Row 'importers' 'Importers' 'ready' 'Installed and ready for files in 00 Inbox\Imports.' $iinfo (Fx 'Run imports' 'fix:run-imports') }
        else { Add-Row 'importers' 'Importers' 'missing' 'The importer tools are not installed.' $iinfo (Fx 'Needs Hari' 'hari' 'Set up Developer\AI\Life-Importers (.venv via uv sync).') }

        # 13-14. scheduled tasks
        foreach ($t in @(@('PCManager-Weekly', 'task-weekly', 'Sunday note task', 'Writes your "your week" note every Sunday evening from your logs.'), @('PCManager-Memory', 'task-memory', 'Nightly learning task', 'At 3:30 AM it reads the day''s chats and adds what it learned about you to your Profile.'))) {
            $ts = $tasks[$t[0]]
            if (-not $ts) { Add-Row $t[1] $t[2] 'missing' 'Not set up yet.' $t[3] (Fx 'Needs Hari' 'hari' "Register the $($t[0]) scheduled task.") }
            elseif ($ts -eq 'Disabled') { Add-Row $t[1] $t[2] 'off' 'Set up, but turned off.' $t[3] (Fx 'Needs Hari' 'hari' "Enable $($t[0]) in Task Scheduler.") }
            else { Add-Row $t[1] $t[2] 'ready' $(if ($ts -eq 'Running') { 'Running right now.' } else { 'Set up and waiting for its time.' }) $t[3] $null }
        }

        # 15-16. helper add-ons answering (self call with the token, never blocks the caller)
        $base = "http://$($S.HostHdr)/api/"
        $lr = Get-Http ($base + 'life/version') 3000 $true
        $linfo = 'The part of the app that reads and writes your daily notes for check-ins, charts and the iPhone companion.'
        if ($lr.code -eq 200 -and $lr.json -and $lr.json.ok) { Add-Row 'life-api' 'Life tracker' 'ready' 'Answering.' $linfo $null }
        elseif ($lr.code -eq 404) { Add-Row 'life-api' 'Life tracker' 'missing' 'This part of the app is not switched on yet.' $linfo (Fx 'Needs Hari' 'hari' 'Add life-server-snippet.ps1 to the add-on list in Start Here\app\server.ps1, then restart the app''s background part.') }
        else { Add-Row 'life-api' 'Life tracker' 'error' "Not answering (code $($lr.code))." $linfo (Fx 'Needs Hari' 'hari' 'Check Start Here\app\server.log for life errors.') }
        $ar = Get-Http ($base + 'ai/status') 3000 $true
        $ainfo = 'The part of the app that talks to the local AI for the chat page and the orb.'
        if ($ar.code -eq 200 -and $ar.json -and $ar.json.ok -ne $false) { Add-Row 'ai-api' 'AI chat' 'ready' $(if (-not $olUp) { 'Answering. The AI engine starts when you send a message.' } else { 'Answering.' }) $ainfo (Fx 'Open chat' 'go:#ai') }
        elseif ($ar.code -eq 404) { Add-Row 'ai-api' 'AI chat' 'missing' 'This part of the app is not switched on yet.' $ainfo (Fx 'Needs Hari' 'hari' 'Add aichat-server-snippet.ps1 to the add-on list in Start Here\app\server.ps1, then restart the app''s background part.') }
        else { Add-Row 'ai-api' 'AI chat' 'error' "Not answering (code $($ar.code))." $ainfo (Fx 'Needs Hari' 'hari' 'Check Start Here\app\server.log for aichat errors.') }

        # 17. phone companion (informational)
        $pinf = 'Optional. Lets your iPhone log check-ins over home Wi-Fi. Nothing goes through the internet.'
        $n = 0; try { $kj = [IO.File]::ReadAllText((Join-Path $S.AppDir 'phone\keys.json')) | ConvertFrom-Json; $n = @($kj.keys).Count } catch { }
        if ($n -gt 0) { Add-Row 'phone' 'iPhone companion' 'ready' "Paired ($n phone$(if ($n -ne 1) { 's' }))." $pinf $null }
        else { Add-Row 'phone' 'iPhone companion' 'off' 'Not paired. Optional.' $pinf $null }

        $S.Cache['ready'] = [ordered]@{ at = (Get-Date); rows = @($rows) }
    }
}

function Start-HGReadyRefresh {
    $j = $State.Cache['readyJob']
    if ($j) {
        if (-not $j.ar.IsCompleted -and ((Get-Date) - $j.at).TotalSeconds -lt 45) { return }   # one at a time
        try { if (-not $j.ar.IsCompleted) { [void]$j.ps.BeginStop($null, $null) } else { [void]$j.ps.EndInvoke($j.ar) } } catch { }
        try { $j.ps.Runspace.Dispose(); $j.ps.Dispose() } catch { }
        $State.Cache.Remove('readyJob')
    }
    try {
        $rs = [runspacefactory]::CreateRunspace(); $rs.Open()
        $ps = [powershell]::Create(); $ps.Runspace = $rs
        [void]$ps.AddScript((Get-HGReadyCheckScript)).AddArgument($State)
        $State.Cache['readyJob'] = @{ ps = $ps; ar = $ps.BeginInvoke(); at = (Get-Date) }
    } catch { Write-HGLog "ready: could not start the check: $($_.Exception.Message)" }
}

function Get-HGReady {
    $c = $State.Cache['ready']
    $j = $State.Cache['readyJob']
    if ($j -and $j.ar.IsCompleted) { try { [void]$j.ps.EndInvoke($j.ar) } catch { Write-HGLog "ready: check failed: $($_.Exception.Message)" }; try { $j.ps.Runspace.Dispose(); $j.ps.Dispose() } catch { }; $State.Cache.Remove('readyJob'); $j = $null }
    $age = if ($c) { ((Get-Date) - $c.at).TotalSeconds } else { 1e9 }
    if ($age -ge 10) { Start-HGReadyRefresh }
    $rows = if ($c) { @($c.rows) } else { @() }
    $sum = [ordered]@{ total = $rows.Count; ready = 0; needFix = 0; off = 0; starting = 0 }
    foreach ($r in $rows) { switch ($r.state) { 'ready' { $sum.ready++ } 'starting' { $sum.starting++ } 'off' { $sum.off++ } default { $sum.needFix++ } } }
    [ordered]@{ ok = $true; generated = $(if ($c) { $c.at.ToString('s') } else { $null }); ageSec = $(if ($c) { [int]$age } else { $null }); checking = [bool]($State.Cache['readyJob']); summary = $sum; rows = $rows }
}

function Invoke-HGReadyFix($body) {
    $id = $null; if ($body -and $body.id -is [string] -and $body.id -match '\A[a-z-]{1,30}\z') { $id = $body.id }
    $State.Cache.Remove('ready')   # next GET re-checks
    switch ($id) {
        'start-ollama' {
    try { if (Get-Command Get-HGAIChatStore -ErrorAction SilentlyContinue) { (Get-HGAIChatStore).lastUserAt = Get-Date } } catch { }   # his tap counts as use, so the 30 min auto off starts from now
            $vbs = Join-Path $State.Launchers 'Start AI.vbs'
            if (-not (Test-Path -LiteralPath $vbs)) { return [ordered]@{ ok = $false; message = 'The {{AI_NAME}} launcher is missing.' } }
            if (Get-Process ollama -ErrorAction SilentlyContinue) { return [ordered]@{ ok = $true; message = 'Your AI is already starting.' } }
            Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList @(('"' + $vbs + '"'), '/ollamaonly')
            Write-HGLog 'ready: Fix pressed, started Ollama hidden (Start AI.vbs /ollamaonly)'
            return [ordered]@{ ok = $true; message = 'Starting your AI in the background...' }
        }
        'start-voice' {
            if (-not (Get-Command Start-HGVoice -ErrorAction SilentlyContinue)) { return [ordered]@{ ok = $false; message = 'The voice part of the app is not switched on yet.' } }
            $r = Start-HGVoice ([pscustomobject]@{ userInitiated = $true }); return [ordered]@{ ok = [bool]$r.ok; message = $(if ($r.message) { "$($r.message)" } elseif ($r.ok) { 'Waking the voice service...' } else { "Couldn't start voice." }) }
        }
        'start-sensors' {
            try { Start-ScheduledTask -TaskName 'PCManager-Sensors' -ErrorAction Stop; return [ordered]@{ ok = $true; message = 'Starting the sensor collector...' } }
            catch { return [ordered]@{ ok = $false; message = "Couldn't start it from here. Needs Hari: start PCManager-Sensors in Task Scheduler." } }
        }
        'run-imports' {
            if (-not (Get-Command Start-HGLifeImport -ErrorAction SilentlyContinue)) { return [ordered]@{ ok = $false; message = 'The life tracker part of the app is not switched on yet.' } }
            $r = Start-HGLifeImport 3000 'manual'; if ($r -is [System.Collections.IDictionary] -and $r.Contains('code')) { $r.Remove('code') }
            return [ordered]@{ ok = [bool]$r.ok; message = $(if ($r.message) { "$($r.message)" } else { 'Imports started.' }) }
        }
        'open-vault' {
            $v = Join-Path $State.DevDir '{{AI_NAME}}'
            if (-not (Test-Path -LiteralPath $v)) { return [ordered]@{ ok = $false; message = 'The vault folder is missing.' } }
            Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('"' + $v + '"'); return [ordered]@{ ok = $true; message = 'Opening the vault folder...' }
        }
    }
    [ordered]@{ ok = $false; message = 'Unknown fix.' }
}

function Invoke-HGExtraRouteReady($ctx, $method, $ep, $body) {
    if ($ep -ne 'ready' -and $ep -ne 'ready/fix') { return $false }
    if ($method -eq 'GET' -and $ep -eq 'ready') { Send-HGJson $ctx (Get-HGReady); return $true }
    if ($method -eq 'POST' -and $ep -eq 'ready/fix') { Send-HGJson $ctx (Invoke-HGReadyFix $body); return $true }
    $false
}
