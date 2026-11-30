# PC Manager add-on: "Ask my local AI" hand-off (askai.js).
# Runs NO AI. Writes a plain-text summary the page built to ONE fixed file and opens it in VS Code,
# where Continue + Ollama (127.0.0.1:11434) answer. Nothing goes over the network.
#
# Route (after the shell's token/origin checks, via Invoke-HGExtraRoute*):
#   POST /api/askai { op: 'begin', kind }            -> { ok, id }
#   POST /api/askai { op: 'part', id, i, data }      -> { ok }        data <= 1500 chars (the helper caps bodies at 4 KB)
#   POST /api/askai { op: 'end', id, open: true }    -> { ok, path, opened, message }
# The file is always <Developer>\AI\Ask-AI\question.md (fixed, never taken from the request).
# VS Code is the whitelisted 'vscode' app: Code.exe from its install folders, else the shell's launch helper.

function Get-HGAskAIPath { Join-Path $State.DevDir 'AI\Ask-AI\question.md' }

# Makes sure the local AI answers: if nothing listens on 127.0.0.1:11434, runs the hidden
# "Start AI.vbs /ollamaonly" launcher (starts Ollama hidden, then warms the main model).
# Never waits on it; returns 'running', 'starting' or 'missing'.
function Start-HGAskAIOllama {
    try { if (Get-Command Get-HGAIChatStore -ErrorAction SilentlyContinue) { (Get-HGAIChatStore).lastUserAt = Get-Date } } catch { }   # his tap counts as use, so the 30 min auto off starts from now
    $up = $false
    try {
        $tc = New-Object System.Net.Sockets.TcpClient
        $ar = $tc.BeginConnect('127.0.0.1', 11434, $null, $null)
        $up = $ar.AsyncWaitHandle.WaitOne(400) -and $tc.Connected
        $tc.Close()
    } catch { $up = $false }
    if ($up) { return 'running' }
    $vbs = Join-Path $State.DevDir 'AI\Launchers\Start AI.vbs'
    if (-not (Test-Path -LiteralPath $vbs -PathType Leaf)) { return 'missing' }
    try {
        Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList @(('"' + $vbs + '"'), '/ollamaonly')
        Write-HGLog 'askai: Ollama was not running, started it hidden (Start AI.vbs /ollamaonly)'
        'starting'
    } catch { Write-HGLog "askai ollama: $($_.Exception.Message)"; 'missing' }
}

function Get-HGAskAICodeExe {
    $c = @((Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\Code.exe'), (Join-Path $env:ProgramFiles 'Microsoft VS Code\Code.exe'))
    try { Update-HGApps; $app = $State.Apps | Where-Object { $_.id -eq 'vscode' } | Select-Object -First 1; if ($app -and $app.Kind -eq 'exe' -and $app.Target) { $c = @($app.Target) + $c } } catch { }
    foreach ($p in $c) { if ($p -and [IO.Path]::GetFileName($p) -ieq 'Code.exe' -and (Test-Path -LiteralPath $p -PathType Leaf)) { return $p } }
    $null
}

function Invoke-HGAskAI($body) {
    if (-not $body) { return @{ ok = $false; message = 'Nothing was sent.' } }
    $op = "$($body.op)"
    $cur = $State.Cache['askai']
    switch ($op) {
        'begin' {
            $kind = "$($body.kind)"; if ($kind -notin 'health', 'crash', 'temps') { $kind = 'health' }
            $id = [guid]::NewGuid().ToString('N').Substring(0, 12)
            $State.Cache['askai'] = @{ id = $id; kind = $kind; parts = @{}; at = Get-Date }
            return [ordered]@{ ok = $true; id = $id }
        }
        'part' {
            if (-not $cur -or "$($body.id)" -ne $cur.id) { return @{ ok = $false; message = 'Start again.' } }
            $i = 0; if (-not [int]::TryParse("$($body.i)", [ref]$i) -or $i -lt 0 -or $i -ge 64) { return @{ ok = $false; message = 'Bad part.' } }
            $d = $body.data; if ($d -isnot [string] -or $d.Length -gt 1500) { return @{ ok = $false; message = 'Bad part.' } }
            $cur.parts[$i] = $d
            return @{ ok = $true }
        }
        'end' {
            if (-not $cur -or "$($body.id)" -ne $cur.id) { return @{ ok = $false; message = 'Start again.' } }
            $State.Cache.Remove('askai')
            $sb = New-Object System.Text.StringBuilder
            for ($i = 0; $i -lt 64; $i++) { if (-not $cur.parts.ContainsKey($i)) { break }; [void]$sb.Append($cur.parts[$i]) }
            $text = ($sb.ToString() -replace "[\x00-\x08\x0B\x0C\x0E-\x1F]", '')
            if ($text.Trim().Length -lt 10) { return @{ ok = $false; message = 'The summary was empty.' } }
            $file = Get-HGAskAIPath
            try {
                $dir = Split-Path -Parent $file
                if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir -Force) }
                [IO.File]::WriteAllText($file, $text, (New-Object Text.UTF8Encoding($false)))
            } catch { Write-HGLog "askai write: $($_.Exception.Message)"; return @{ ok = $false; message = "Couldn't save question.md." } }
            Write-HGLog "askai: wrote question.md ($($cur.kind), $($text.Length) chars)"
            if (-not $body.open) { return [ordered]@{ ok = $true; path = $file; opened = $false; message = 'Saved.' } }
            $ol = 'unknown'; try { $ol = Start-HGAskAIOllama } catch { }
            $exe = Get-HGAskAICodeExe
            if ($exe) {
                try { Start-Process -FilePath $exe -ArgumentList @('--reuse-window', ('"' + $file + '"')); return [ordered]@{ ok = $true; path = $file; opened = $true; ollama = $ol; message = $(if ($ol -eq 'starting') { 'Opened in VS Code. Your local AI is starting, give it a few seconds.' } else { 'Opened in VS Code.' }) } }
                catch { Write-HGLog "askai open: $($_.Exception.Message)" }
            }
            $r = $null; try { $r = Invoke-HGLaunch 'vscode' } catch { }
            return [ordered]@{ ok = $true; path = $file; opened = $false; message = $(if ($r -and $r.ok) { 'VS Code is opening. Open AI\Ask-AI\question.md in it (Ctrl+O).' } else { 'Saved to ' + $file + '. Open it in VS Code.' }) }
        }
    }
    @{ ok = $false; message = 'Unknown step.' }
}

function Invoke-HGExtraRouteAskAI($ctx, $method, $ep, $body) {
    if ($method -ne 'POST' -or $ep -ne 'askai') { return $false }
    Send-HGJson $ctx (Invoke-HGAskAI $body)
    $true
}
