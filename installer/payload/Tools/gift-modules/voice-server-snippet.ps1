# PC Manager add-on: voice service control for the {{AI_NAME}} orb (jarvis.js).
# The voice service itself is AI\Voice\voice_service.py (venv pythonw.exe, hidden, 127.0.0.1:48779 only,
# same X-HG-Token, exits by itself after 15 min idle). This module only starts it and reports its state.
#
# Routes (after the shell's token/origin checks, via Invoke-HGExtraRoute*):
#   POST /api/voice/start   body optional {userInitiated:true} -> { ok, port, state, stt, tts, voice, message }   idempotent, fast (<= ~2.5 s)
#                           auto start (no body) is refused while gaming (state blocked); userInitiated:true starts anyway (gaming rule)
#   GET  /api/voice/status  -> { ok, port, state, stt, tts, voice, blocked }
#   POST /api/voice/stop    -> { ok, state }                                     asks the service to exit
# Every response carries voiceToken (for the page's direct calls to :48779) unless state is 'conflict' (port held by another program).
# state: 'ready' (both models warm) | 'loading' (service up, models warming) | 'starting' (process launched, not answering yet)
#        | 'stopped' | 'disabled' (setting ai.voice.enabled is false) | 'blocked' (Game Mode engaged or a fullscreen game runs)
#        | 'missing' (venv or voice_service.py not found)
# Exports Test-HGFullscreenGame and Test-HGGaming (shared gaming rule) for other add-ons. Only userInitiated is read from the body.

function Get-HGVoiceDir { Join-Path $State.DevDir 'AI\Voice' }

# Foreground fullscreen check (read-only Win32). A browser window (PC Manager page itself, F11 video) does not count as a game;
# D3D exclusive fullscreen (QUNS 3) always counts.
function Test-HGFullscreenGame {
    try {
        if (-not ('HGVoiceFg' -as [type])) {
            Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class HGVoiceFg {
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int s);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cb; public RECT mon, work; public uint flags; }
  // returns -1 = not fullscreen; 0 = D3D exclusive fullscreen; >0 = pid of a borderless fullscreen foreground window
  public static long Check() {
    int s; if (SHQueryUserNotificationState(out s) == 0 && s == 3) return 0;
    IntPtr h = GetForegroundWindow(); if (h == IntPtr.Zero) return -1;
    var sb = new StringBuilder(64); GetClassName(h, sb, 64); string c = sb.ToString();
    if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd") return -1;
    RECT r; if (!GetWindowRect(h, out r)) return -1;
    var mi = new MONITORINFO(); mi.cb = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return -1;
    if (!(r.L <= mi.mon.L && r.T <= mi.mon.T && r.R >= mi.mon.R && r.B >= mi.mon.B)) return -1;
    uint pid; GetWindowThreadProcessId(h, out pid); return pid;
  }
}
"@ -ErrorAction Stop
        }
        $v = [HGVoiceFg]::Check()
        if ($v -lt 0) { return $false }
        if ($v -eq 0) { return $true }
        $pn = ''; try { $pn = (Get-Process -Id ([int]$v) -ErrorAction Stop).ProcessName } catch { }
        return ($pn -notin 'msedge', 'chrome', 'firefox', 'brave', 'opera', 'vivaldi', 'msedgewebview2', 'explorer', 'ApplicationFrameHost', 'powershell', 'pwsh', 'WindowsTerminal', 'Code', 'obsidian', 'vlc', 'mpc-hc64', 'Spotify')
    } catch { return $false }
}

# Game Mode engaged (for voice) = engaged and not yet restored; its log has an "ENGAGE done" after the last boot and after the last "restore" (same rule as the components view).
function Test-HGVoiceGameMode {
    try {
        $gmLog = Join-Path (Split-Path $State.GameModePs1 -Parent) 'gamemode.log'
        if (-not (Test-Path -LiteralPath $gmLog)) { return $false }
        $eng = $null; $res = $null
        foreach ($l in @(Get-Content -LiteralPath $gmLog -Tail 400 -ErrorAction SilentlyContinue)) {
            if ($l -match '^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\s+(ENGAGE done|restore)') { if ($Matches[3] -eq 'ENGAGE done') { $eng = "$($Matches[1])T$($Matches[2])" } else { $res = "$($Matches[1])T$($Matches[2])" } }
        }
        $boot = $null; try { $boot = (Get-HGBoot).ToString('s') } catch { }
        $on = [bool]($eng -and (-not $boot -or $eng -gt $boot) -and (-not $res -or $eng -gt $res))
        # Hari's rule (30 Nov): Game Mode keeps automatic voice off until they restores (or the PC restarts). No time window.
        return $on
    } catch { return $false }
}

function Get-HGVoiceBlocked {
    if (Test-HGVoiceGameMode) { return 'Game Mode is on' }
    if (Test-HGFullscreenGame) { return 'a fullscreen game is running' }
    $null
}

# Shared gaming rule (life-os spec "Gaming rule"): fullscreen non-browser foreground app, or Game Mode engaged and not
# restored yet. Hari, 30 Nov: the AI stays off the WHOLE time Game Mode is on (no 2 h window) until they restores.
# Exported for the other add-ons (chat, memory, weekly): AUTO starts/warm-ups must check this; explicit user actions may skip it.
function Test-HGGaming {
    try { if (Test-HGFullscreenGame) { return $true } } catch { }
    try {
        $gmLog = Join-Path (Split-Path $State.GameModePs1 -Parent) 'gamemode.log'
        if (-not (Test-Path -LiteralPath $gmLog)) { return $false }
        $eng = $null; $res = $null
        foreach ($l in @(Get-Content -LiteralPath $gmLog -Tail 400 -ErrorAction SilentlyContinue)) {
            if ($l -match '^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\s+(ENGAGE done|restore)') { if ($Matches[3] -eq 'ENGAGE done') { $eng = "$($Matches[1])T$($Matches[2])" } else { $res = "$($Matches[1])T$($Matches[2])" } }
        }
        $boot = $null; try { $boot = (Get-HGBoot).ToString('s') } catch { }
        return [bool]($eng -and (-not $boot -or $eng -gt $boot) -and (-not $res -or $eng -gt $res))
    } catch { return $false }
}

function Test-HGVoiceEnabled {
    try { $u = (Get-HGSettings).ui; if ($u -and $u.Contains('ai.voice.enabled') -and $u['ai.voice.enabled'] -eq $false) { return $false } } catch { }
    $true
}

# Voice-only token (app\voice-token.dat, ACL user + SYSTEM like token.dat). The master token.dat is never sent to 48779;
# the page gets this one as voiceToken from /api/voice/start and /api/voice/status (which need the master token).
function Get-HGVoiceToken {
    $c = $State.Cache['voiceToken']; if ($c) { return $c }
    $f = Join-Path $State.AppDir 'voice-token.dat'
    $tok = $null
    try { if (Test-Path -LiteralPath $f) { $tok = ([IO.File]::ReadAllText($f)).Trim(); if ($tok -notmatch '^[0-9a-f]{32}$') { $tok = $null } } } catch { $tok = $null }
    if (-not $tok) {
        $b = New-Object byte[] 16; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
        $tok = -join ($b | ForEach-Object { $_.ToString('x2') })
        $tmp = "$f.tmp-$PID"
        try {
            [IO.File]::WriteAllText($tmp, $tok)
            & icacls.exe $tmp /inheritance:r /grant:r "$($env:USERDOMAIN)\$($env:USERNAME):F" '*S-1-5-18:F' | Out-Null
            if ([IO.File]::Exists($f)) { [IO.File]::Replace($tmp, $f, [NullString]::Value) } else { [IO.File]::Move($tmp, $f) }
            Write-HGLog 'voice: created voice-token.dat'
        } catch { Write-HGLog "voice token: $($_.Exception.Message)"; try { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } catch { }; return $null }
    }
    $State.Cache['voiceToken'] = $tok
    $tok
}

# PID listening on 127.0.0.1:48779 via GetExtendedTcpTable (under 1 ms; Get-NetTCPConnection takes ~250 ms). -1 none, -2 several.
function Get-HGVoiceListenerPid {
    if (-not ('HGVoiceNet' -as [type])) {
        Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class HGVoiceNet {
  [DllImport("iphlpapi.dll")] static extern uint GetExtendedTcpTable(IntPtr t, ref int size, bool sort, int af, int cls, uint reserved);
  // MIB_TCPROW_OWNER_PID: state, localAddr, localPort, remoteAddr, remotePort, pid (6 x uint32)
  public static int ListenerPid(int port) {
    int size = 0; GetExtendedTcpTable(IntPtr.Zero, ref size, false, 2, 3, 0);   // AF_INET, TCP_TABLE_OWNER_PID_LISTENER
    for (int attempt = 0; attempt < 3; attempt++) {
      IntPtr buf = Marshal.AllocHGlobal(size + 1024); int sz = size + 1024;
      try {
        if (GetExtendedTcpTable(buf, ref sz, false, 2, 3, 0) != 0) { size = sz; continue; }
        int n = Marshal.ReadInt32(buf); int found = -1;
        for (int i = 0; i < n; i++) {
          IntPtr row = buf + 4 + i * 24;
          uint addr = (uint)Marshal.ReadInt32(row, 4);
          int p = ((Marshal.ReadByte(row, 8) << 8) | Marshal.ReadByte(row, 9));
          if (p != port) continue;
          if (addr != 0x0100007F && addr != 0) continue;                         // 127.0.0.1 or 0.0.0.0
          int pid = Marshal.ReadInt32(row, 20);
          if (found >= 0 && found != pid) return -2; found = pid;
        }
        return found;
      } finally { Marshal.FreeHGlobal(buf); }
    }
    return -1;
  }
}
"@ -ErrorAction Stop
    }
    [HGVoiceNet]::ListenerPid(48779)
}

# Is the process listening on 127.0.0.1:48779 our voice service (python(w).exe under Developer\AI running AI\Voice\voice_service.py)?
# Verified PIDs are remembered with their start time, so the CIM lookup runs once per service start.
function Test-HGVoiceListener {
    try {
        $lpid = Get-HGVoiceListenerPid
        if ($lpid -le 0) { return $false }
        $proc = Get-Process -Id $lpid -ErrorAction Stop
        $v = $State.Cache['voiceListener']
        if ($v -and $v.pid -eq $lpid -and $v.start -eq $proc.StartTime) { return $true }
        $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$lpid" -ErrorAction Stop
        $svc = Join-Path (Get-HGVoiceDir) 'voice_service.py'
        $aiDir = (Join-Path $State.DevDir 'AI') + '\'
        $ok = ($cim.Name -in 'pythonw.exe', 'python.exe') -and $cim.ExecutablePath -and $cim.ExecutablePath.StartsWith($aiDir, [StringComparison]::OrdinalIgnoreCase) -and $cim.CommandLine -and $cim.CommandLine.IndexOf($svc, [StringComparison]::OrdinalIgnoreCase) -ge 0
        if ($ok) { $State.Cache['voiceListener'] = @{ pid = $lpid; start = $proc.StartTime } }
        else { Write-HGLog "voice: port 48779 is held by pid $lpid ($($cim.Name)), not the voice service: no token sent" }
        return [bool]$ok
    } catch { return $false }
}

# GET/POST to the voice service with the voice token (Host 127.0.0.1:48779, no Origin). Returns parsed JSON or $null.
function Invoke-HGVoiceCall([string]$method, [string]$path, [int]$ms = 1500) {
    try {
        if (-not (Test-HGVoiceListener)) { return $null }      # never hand a token to a squatter on the port
        $vt = Get-HGVoiceToken; if (-not $vt) { return $null }
        if (Get-Command Add-HGNet -ErrorAction SilentlyContinue) { Add-HGNet '127.0.0.1:48779' 'voice' }
        $rq = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:48779$path")
        $rq.Method = $method; $rq.Timeout = $ms; $rq.ReadWriteTimeout = $ms; $rq.Proxy = $null; $rq.KeepAlive = $false
        $rq.Headers.Add('X-HG-Token', $vt)
        if ($method -eq 'POST') { $rq.ContentLength = 0 }
        $rs = $rq.GetResponse()
        try { $sr = New-Object IO.StreamReader($rs.GetResponseStream()); $t = $sr.ReadToEnd(); $sr.Close() } finally { $rs.Close() }
        return ($t | ConvertFrom-Json)
    } catch { return $null }
}

function Get-HGVoicePortOpen {
    $c = New-Object System.Net.Sockets.TcpClient
    try { $ar = $c.BeginConnect('127.0.0.1', 48779, $null, $null); return ($ar.AsyncWaitHandle.WaitOne(250) -and $c.Connected) } catch { return $false } finally { $c.Close() }
}

function ConvertTo-HGVoiceState($h) {
    $st = if ($h.stt -eq 'ready' -and $h.tts -eq 'ready') { 'ready' } elseif ($h.stt -eq 'error' -and $h.tts -eq 'error') { 'error' } else { 'loading' }
    [ordered]@{ ok = $true; port = 48779; state = $st; stt = "$($h.stt)"; tts = "$($h.tts)"; sttDevice = $h.sttDevice; voice = $h.voice; name = '{{AI_NAME}}' }
}

function Get-HGVoiceStatus {
    $dir = Get-HGVoiceDir
    if (-not (Test-Path -LiteralPath (Join-Path $dir '.venv\Scripts\pythonw.exe')) -or -not (Test-Path -LiteralPath (Join-Path $dir 'voice_service.py'))) { return [ordered]@{ ok = $false; port = 48779; state = 'missing'; message = 'Voice is not installed (AI\Voice).' } }
    $h = $null
    if (Get-HGVoicePortOpen) {
        if (-not (Test-HGVoiceListener)) {
            $s0 = $State.Cache['voiceStart']   # our process may still be between bind and first check: give it a moment
            if (-not ($s0 -and ((Get-Date) - $s0.at).TotalSeconds -lt 10)) { return [ordered]@{ ok = $false; port = 48779; state = 'conflict'; message = 'Another program is using port 48779, so voice cannot start.' } }
        } else { $h = Invoke-HGVoiceCall 'GET' '/health' }
    }
    if ($h -and $h.ok) { return (ConvertTo-HGVoiceState $h) }
    $s = $State.Cache['voiceStart']
    if ($s -and ((Get-Date) - $s.at).TotalSeconds -lt 60 -and (Get-Process -Id $s.pid -ErrorAction SilentlyContinue)) { return [ordered]@{ ok = $true; port = 48779; state = 'starting' } }
    if (-not (Test-HGVoiceEnabled)) { return [ordered]@{ ok = $true; port = 48779; state = 'disabled' } }
    [ordered]@{ ok = $true; port = 48779; state = 'stopped' }
}

function Start-HGVoice($body = $null) {
    $user = [bool]($body -and $body.PSObject.Properties['userInitiated'] -and $body.userInitiated -eq $true)
    $cur = Get-HGVoiceStatus
    if ($user -and $cur.state -in 'ready', 'loading', 'starting') {   # already up: remember they asked for it (the gaming shutdown must not touch it)
        if ($State.Cache['voiceStart']) { $State.Cache['voiceStart'].user = $true } else { $State.Cache['voiceStart'] = @{ at = (Get-Date).AddMinutes(-5); pid = -1; user = $true; gaming = $false } }
    }
    if ($cur.state -in 'ready', 'loading', 'starting', 'missing', 'conflict') { return $cur }          # idempotent: already up (or cannot start)
    # HARD RULE (Hari, 30 Nov): voice never starts on its own, only on their tap
    if (-not $user) { return $cur }
    if (-not (Test-HGVoiceEnabled)) { return [ordered]@{ ok = $false; port = 48779; state = 'disabled'; message = 'Voice is off in Settings.' } }
    # gaming rule: auto starts (orb visible, warm-ups) wait while gaming; an explicit user start ({userInitiated:true}) goes ahead
    $why = Get-HGVoiceBlocked
    if ($why -and -not $user) { return [ordered]@{ ok = $false; port = 48779; state = 'blocked'; message = "Voice waits while $why. Tap the orb to use it anyway." } }
    if (-not (Get-HGVoiceToken)) { return [ordered]@{ ok = $false; port = 48779; state = 'stopped'; message = "Couldn't create the voice key." } }
    $dir = Get-HGVoiceDir
    $pyw = Join-Path $dir '.venv\Scripts\pythonw.exe'
    try {
        $p = Start-Process -FilePath $pyw -ArgumentList @(('"' + (Join-Path $dir 'voice_service.py') + '"')) -WorkingDirectory $dir -WindowStyle Hidden -PassThru
        $State.Cache['voiceStart'] = @{ at = Get-Date; pid = $p.Id; user = $user; gaming = [bool]$why }
        Write-HGLog "voice: started voice_service.py hidden (pid $($p.Id), $(if ($user) { 'user' } else { 'auto' })$(if ($why) { ', while gaming' }))"
    } catch { Write-HGLog "voice start: $($_.Exception.Message)"; return [ordered]@{ ok = $false; port = 48779; state = 'stopped'; message = "Couldn't start the voice service." } }
    # warm the local chat model too (non-blocking, no-op if Ollama already runs) so the first answer is quick
    if ($false) { try {   # off (sweep 14): starting voice must not also start and warm the 8B chat model
        if (Get-Command Start-HGAskAIOllama -ErrorAction SilentlyContinue) { [void](Start-HGAskAIOllama) }
        else {
            $vbs = Join-Path $State.DevDir 'AI\Launchers\Start AI.vbs'
            if ((Test-Path -LiteralPath $vbs) -and -not (Test-HGPort 11434 300)) { Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList @(('"' + $vbs + '"'), '/ollamaonly') }
        }
    } catch { } }   # while gaming the chat add-on decides on its own (light mode) when they actually sends a message
    # the service binds its port before loading models, so it usually answers within a second
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt 2500) {
        Start-Sleep -Milliseconds 150
        if (Get-HGVoicePortOpen) { $h = Invoke-HGVoiceCall 'GET' '/health'; if ($h -and $h.ok) { return (ConvertTo-HGVoiceState $h) } }
    }
    [ordered]@{ ok = $true; port = 48779; state = 'starting' }
}

function Stop-HGVoice {
    $State.Cache.Remove('voiceStart')
    if (-not (Get-HGVoicePortOpen)) { return [ordered]@{ ok = $true; state = 'stopped' } }
    $r = Invoke-HGVoiceCall 'POST' '/shutdown'
    Write-HGLog 'voice: stop requested'
    [ordered]@{ ok = [bool]($r -and $r.ok); state = $(if ($r -and $r.ok) { 'stopped' } else { 'unknown' }) }
}

function Invoke-HGExtraRouteVoice($ctx, $method, $ep, $body) {
    if (-not $ep.StartsWith('voice/')) { return $false }
    # voiceToken: the key the page sends as X-HG-Token to 127.0.0.1:48779 (only given out when the listener is our service or nothing listens)
    if ($method -eq 'GET' -and $ep -eq 'voice/status') { $r = Get-HGVoiceStatus; $r['blocked'] = (Get-HGVoiceBlocked); $s = $State.Cache['voiceStart']; $r['userStarted'] = [bool]($s -and $s.user); if ($r.state -ne 'conflict') { $r['voiceToken'] = Get-HGVoiceToken }; Send-HGJson $ctx $r; return $true }
    if ($method -eq 'POST' -and $ep -eq 'voice/start') { $r = Start-HGVoice $body; if ($r.state -ne 'conflict') { $r['voiceToken'] = Get-HGVoiceToken }; Send-HGJson $ctx $r; return $true }
    if ($method -eq 'POST' -and $ep -eq 'voice/stop') { Send-HGJson $ctx (Stop-HGVoice); return $true }
    $false
}
