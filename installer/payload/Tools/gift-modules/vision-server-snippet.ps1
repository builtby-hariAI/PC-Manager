# PC Manager add-on: "iPhone" page (iphone.js). The local AI looks at ONE picture of their phone screen when they presses a button.
# Talks ONLY to the local Ollama on 127.0.0.1:11434. The picture lives in memory for the request, never on disk, never logged.
# Loaded after aichat-server-snippet.ps1 (reuses its store, background runner, start helper, gaming check and poll).
#
# Routes (after the shell's token/origin checks):
#   GET  /api/vision/status                 -> { ok, model, ollama:'ready'|'off'|'missing', modelInstalled:true|false|null, busy }
#   POST /api/vision/ask { image, question } -> { ok, id, state } or { ok:false, message }
#        image = base64 JPEG or PNG (a data: URL prefix is accepted), up to 4 MB decoded. The shell allows a ~6 MB body for this one route only (Read-HGBody).
#        Poll and Stop reuse the chat routes: GET /api/ai/chat/poll?id=&from=  and  POST /api/ai/chat { op:'stop', id }
# Settings (settings.json ui keys): ai.vision.model (default qwen2.5vl:7b).
# Hard rule (Hari): the AI only starts from their own button press. This route is only ever called by the "Ask about my screen" button.
# Nothing is downloaded here: a missing vision model gives a friendly message.

function Get-HGVisionModel {
    $m = 'qwen2.5vl:7b'
    try { $ui = (Get-HGSettings).ui; if ($ui -and $ui.Contains('ai.vision.model')) { $v = "$($ui['ai.vision.model'])".Trim(); if ($v -match '^[A-Za-z0-9._:/-]{1,100}$') { $m = $v } } } catch { }
    $m
}

function Get-HGVisionTags {
    Get-HGCached 'aichat.tags' 60 {
        $names = @(); try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 2 -UseBasicParsing; $names = @($r.models | ForEach-Object { "$($_.name)" }) } catch { }
        , $names
    }
}

function Get-HGVisionStatus {
    $model = Get-HGVisionModel; $st = Get-HGAIChatStore
    $up = Test-HGAIChatUp
    $ost = 'off'; if ($up) { $ost = 'ready' } elseif (-not $State.Ollama) { $ost = 'missing' }
    $inst = $null
    if ($up) { $inst = [bool](@(Get-HGVisionTags) | Where-Object { $_ -eq $model -or $_ -eq "$model`:latest" }) }
    $busy = $false; foreach ($j in @($st.jobs.Values)) { if ($j.kind -eq 'vision' -and $j.state -in 'starting', 'running') { $busy = $true } }
    [ordered]@{ ok = $true; model = $model; ollama = $ost; modelInstalled = $inst; busy = $busy }
}

function Get-HGVisionSystem {
    "You are {{AI_NAME}}, the personal assistant of {{OWNER_PLAIN}}. You run 100% on their PC and they just showed you a picture of their iPhone screen. " +
    "Talk like a chill friend who is kind and relaxed. Keep it short: two to four sentences, lead with the answer to what they asked. " +
    "If they asked nothing, say what is on the screen and anything useful or funny about it. Only describe what you can actually see; if text is too small or blurry to read, say so. " +
    "Do not read out passwords, card numbers or one-time codes if they show up, just say they are there. Never use em dashes or en dashes. Use Celsius and Fahrenheit if you mention a temperature. Their name is {{OWNER_PLAIN}}, never {{OWNER_PLAIN}}. You never turn yourself on; you wake only when they shows you a picture. Only speak replies out loud after they have talked to you by voice."
}

# Own background script: wait for Ollama, check the model is installed (never download), free graphics memory if needed, then stream one answer.
function Get-HGVisionBgScript { @'
param($job, [string]$bodyJson, [string]$model, [long]$totalMB, [long]$usedMB, [bool]$gaming, [string]$logPath)
$ErrorActionPreference = 'Stop'
function L([string]$m) { try { Add-Content -Path $logPath -Value ("{0:yyyy-MM-dd HH:mm:ss}  vision: {1}" -f (Get-Date), $m) -Encoding UTF8 } catch { } }
function Fail([string]$msg, [string]$code) { $job.message = $msg; $job.code = $code; $job.state = 'error' }
function Get-Json([string]$url) { $r = Invoke-RestMethod -Uri $url -TimeoutSec 4 -UseBasicParsing; $r }
try {
    $deadline = (Get-Date).AddSeconds(120)
    while ($true) {
        if ($job.cancel) { $job.state = 'stopped'; return }
        $c = New-Object System.Net.Sockets.TcpClient; $ok = $false
        try { $iar = $c.BeginConnect('127.0.0.1', 11434, $null, $null); if ($iar.AsyncWaitHandle.WaitOne(400) -and $c.Connected) { $ok = $true } } catch { } finally { $c.Close() }
        if ($ok) { break }
        if ((Get-Date) -gt $deadline) { Fail "Your AI didn't start. Try again in a moment." 'start'; return }
        Start-Sleep -Milliseconds 400
    }
    $job.state = 'running'; $job.runAt = Get-Date
    # installed? (never downloads anything)
    $names = @(); try { $names = @((Get-Json 'http://127.0.0.1:11434/api/tags').models | ForEach-Object { "$($_.name)" }) } catch { }
    if (-not ($names | Where-Object { $_ -eq $model -or $_ -eq "$model`:latest" })) { Fail 'The vision model is not downloaded yet. Ask Hari to add it, then try again.' 'nomodel'; return }
    # what is loaded now? the chat model (about 7.7 GB) and the vision model (about 6 GB) do not fit together in 12 GB
    $loaded = @(); try { $loaded = @((Get-Json 'http://127.0.0.1:11434/api/ps').models) } catch { }
    $visionLoaded = [bool]($loaded | Where-Object { "$($_.name)" -eq $model -or "$($_.name)" -eq "$model`:latest" })
    $others = @($loaded | Where-Object { "$($_.name)" -ne $model -and "$($_.name)" -ne "$model`:latest" })
    if (-not $visionLoaded) {
        $otherMB = 0; foreach ($o in $others) { $otherMB += [long]([double]$o.size_vram / 1MB) }
        $freeAfter = $null; if ($totalMB -gt 0) { $freeAfter = $totalMB - $usedMB + $otherMB }
        if ($null -ne $freeAfter -and $freeAfter -lt 6200) {
            $why = 'There is not enough graphics memory for the vision model right now.'; if ($gaming) { $why += ' Your PC is busy with a game.' }
            Fail ($why + ' Close what is using it and try again.') 'vram'; return
        }
        $needUnload = ($null -eq $freeAfter) -or (($totalMB - $usedMB) -lt 7600)
        if ($needUnload -and $others.Count) {
            foreach ($o in $others) {
                try { $b = '{"model":"' + ("$($o.name)" -replace '[^A-Za-z0-9._:/-]', '') + '","keep_alive":0}'; $null = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/generate' -Method Post -Body $b -ContentType 'application/json' -TimeoutSec 10 -UseBasicParsing } catch { }
            }
            L ("unloaded {0} other model(s) to make room" -f $others.Count)
            for ($i = 0; $i -lt 20; $i++) {
                if ($job.cancel) { $job.state = 'stopped'; return }
                $left = @(); try { $left = @((Get-Json 'http://127.0.0.1:11434/api/ps').models | Where-Object { "$($_.name)" -ne $model -and "$($_.name)" -ne "$model`:latest" }) } catch { }
                if (-not $left.Count) { break }
                Start-Sleep -Milliseconds 500
            }
        }
    }
    if ($job.cancel) { $job.state = 'stopped'; return }
    $req = [System.Net.HttpWebRequest]::Create('http://127.0.0.1:11434/api/chat')
    $req.Method = 'POST'; $req.ContentType = 'application/json'; $req.Timeout = 300000; $req.ReadWriteTimeout = 300000; $req.Proxy = $null
    $job.req = $req
    $bytes = [Text.Encoding]::UTF8.GetBytes($bodyJson)
    $req.ContentLength = $bytes.Length
    $rq = $req.GetRequestStream(); $rq.Write($bytes, 0, $bytes.Length); $rq.Close()
    $bytes = $null
    $resp = $null
    try { $resp = $req.GetResponse() } catch [System.Net.WebException] {
        if ($job.cancel) { $job.state = 'stopped'; return }
        $msg = ''; $er = $_.Exception.Response
        if ($er) { try { $msg = (New-Object IO.StreamReader($er.GetResponseStream())).ReadToEnd() } catch { } }
        if ($msg.Length -gt 200) { $msg = $msg.Substring(0, 200) }
        L "ollama error: $msg"
        if ($msg -match 'not found') { Fail 'The vision model is not downloaded yet. Ask Hari to add it, then try again.' 'nomodel' } else { Fail 'The vision model could not read that picture. Try again.' 'error' }
        return
    }
    $sr = New-Object IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8)
    $sb = $job.sb
    while ($true) {
        if ($job.cancel) { try { $req.Abort() } catch { }; $job.state = 'stopped'; break }
        $line = $sr.ReadLine()
        if ($null -eq $line) { break }
        if (-not $line.Trim()) { continue }
        $o = $line | ConvertFrom-Json
        if ($o.error) { L ('ollama stream error: ' + "$($o.error)".Substring(0, [Math]::Min(120, "$($o.error)".Length))); Fail 'The vision model could not read that picture. Try again.' 'error'; break }
        $piece = $null; if ($o.message) { $piece = $o.message.content }
        if ($piece) { [Threading.Monitor]::Enter($sb); try { [void]$sb.Append($piece) } finally { [Threading.Monitor]::Exit($sb) }; $job.len = $sb.Length; if (-not $job.firstAt) { $job.firstAt = Get-Date } }
        if ($o.done) { break }
    }
    try { $sr.Close(); $resp.Close() } catch { }
    if ($job.state -eq 'running') { $job.state = 'done' }
} catch {
    if ($job.cancel) { $job.state = 'stopped' } else { L "bg: $($_.Exception.Message)"; Fail 'Your AI stopped answering. Try again.' 'error' }
} finally { $job.endAt = Get-Date; $bodyJson = $null }
'@ }

function Start-HGVisionAsk($body) {
    $st = Get-HGAIChatStore
    foreach ($j in @($st.jobs.Values)) { if ($j.kind -eq 'vision' -and $j.state -in 'starting', 'running') { return [ordered]@{ ok = $false; message = 'Still looking at the last picture. Give it a moment.' } } }
    $set = Get-HGAIChatSettings
    if (-not $set.enabled) { return [ordered]@{ ok = $false; message = 'AI chat is off. Turn it on in Settings.' } }
    # image: base64 only, JPEG or PNG, up to 4 MB decoded
    $img = "$($body.image)"
    if ($img.StartsWith('data:')) { $m = [regex]::Match($img, '^data:image/(jpeg|png);base64,'); if (-not $m.Success) { return [ordered]@{ ok = $false; message = 'That picture is not a JPEG or PNG.' } }; $img = $img.Substring($m.Length) }
    if (-not $img -or $img.Length -gt 5600000 -or $img -notmatch '^[A-Za-z0-9+/]+={0,2}$') { return [ordered]@{ ok = $false; message = 'That picture is too big or did not arrive properly. Try a smaller one.' } }
    $raw = $null; try { $raw = [Convert]::FromBase64String($img) } catch { return [ordered]@{ ok = $false; message = 'That picture did not arrive properly. Try again.' } }
    if ($raw.Length -lt 64 -or $raw.Length -gt 4194304) { return [ordered]@{ ok = $false; message = 'That picture is too big. Try a smaller one.' } }
    $isJpg = ($raw[0] -eq 0xFF -and $raw[1] -eq 0xD8 -and $raw[2] -eq 0xFF)
    $isPng = ($raw[0] -eq 0x89 -and $raw[1] -eq 0x50 -and $raw[2] -eq 0x4E -and $raw[3] -eq 0x47 -and $raw[4] -eq 0x0D -and $raw[5] -eq 0x0A -and $raw[6] -eq 0x1A -and $raw[7] -eq 0x0A)
    $raw = $null
    if (-not ($isJpg -or $isPng)) { return [ordered]@{ ok = $false; message = 'That picture is not a JPEG or PNG.' } }
    $q = ("$($body.question)" -replace "[\x00-\x08\x0B\x0C\x0E-\x1F]", '').Trim()
    if ($q.Length -gt 400) { $q = $q.Substring(0, 400) }
    if (-not $q) { $q = 'What is on my phone screen? Give me the quick version.' }
    $model = Get-HGVisionModel
    # their explicit button press: counts as a user start (the 30 minute auto off counts from here); allowed while gaming
    $st.lastUserAt = Get-Date
    $s0 = Start-HGAIChatOllama
    if ($s0 -eq 'missing') { return [ordered]@{ ok = $false; message = 'Ollama is not installed on this PC.' } }
    # if Ollama is already up we can tell right now that the model is missing, without waiting
    if ($s0 -eq 'ready') {
        $inst = [bool](@(Get-HGVisionTags) | Where-Object { $_ -eq $model -or $_ -eq "$model`:latest" })
        if (-not $inst) { return [ordered]@{ ok = $false; code = 'nomodel'; message = 'The vision model is not downloaded yet. Ask Hari to add it, then try again.' } }
    }
    $total = 0; $used = 0; try { $g = Get-HGGpu; if ($g -and $g.vramTotalMB) { $total = [long]$g.vramTotalMB; $used = [long]$g.vramUsedMB } } catch { }
    $gaming = $false; try { $gaming = [bool](Get-HGAIChatGamingReason) } catch { }
    Remove-HGAIChatOld
    $job = New-HGAIChatJob 'vision'; $job.model = $model; $job.ctx = 4096
    $req = [ordered]@{ model = $model; stream = $true; keep_alive = 0; options = [ordered]@{ num_ctx = 4096; temperature = 0.6 }
        messages = @([ordered]@{ role = 'system'; content = (Get-HGVisionSystem) }, [ordered]@{ role = 'user'; content = $q; images = @($img) }) }
    $json = ConvertTo-Json -Compress -Depth 8 -InputObject $req
    $img = $null; $req = $null
    $st.jobs[$job.id] = $job
    try { Add-HGNet '127.0.0.1:11434' 'ai vision' } catch { }
    Write-HGLog 'vision: ask started (picture kept in memory only)'
    Start-HGAIChatBg $job (Get-HGVisionBgScript) @($job, $json, $model, $total, $used, $gaming, $State.LogPath)
    $json = $null
    [ordered]@{ ok = $true; id = $job.id; state = $(if ($s0 -eq 'ready') { 'running' } else { 'starting' }); model = $model }
}

function Invoke-HGExtraRouteVision($ctx, $method, $ep, $body) {
    if (-not $ep.StartsWith('vision/')) { return $false }
    $send = { param($r) $code = 200; if ($r -is [System.Collections.IDictionary] -and $r.Contains('code')) { $c = $r['code']; if ($c -is [int]) { $code = $c; $r.Remove('code') } }; Send-HGJson $ctx $r $code }
    if ($method -eq 'GET' -and $ep -eq 'vision/status') { & $send (Get-HGVisionStatus); return $true }
    if ($method -eq 'POST' -and $ep -eq 'vision/ask') {
        if (-not $body) { & $send ([ordered]@{ ok = $false; message = 'Nothing was sent.' }); return $true }
        & $send (Start-HGVisionAsk $body); return $true
    }
    $false
}
