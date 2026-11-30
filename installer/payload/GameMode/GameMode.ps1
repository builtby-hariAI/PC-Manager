<#
  Game Mode - closes background apps so games get the whole PC.
  Spotify, Discord, system/driver/launcher/anti-cheat/recorder/security tools and the keep list always stay open.

  GUI (desktop icon):  powershell -NoProfile -ExecutionPolicy Bypass -STA -File GameMode.ps1
  Non-interactive:     powershell -NoProfile -ExecutionPolicy Bypass -File GameMode.ps1 -Engage     (JSON summary on stdout, graceful only)
  Preview only:        powershell -NoProfile -ExecutionPolicy Bypass -File GameMode.ps1 -DryRun     (JSON list of what would close)
  Restore:             powershell -NoProfile -ExecutionPolicy Bypass -File GameMode.ps1 -Restore    (relaunches apps closed last time)
  Testing:             -Only notepad   limits the targets to those process names and skips the AI-stack step.
#>
param(
    [switch]$Engage,
    [switch]$DryRun,
    [switch]$Restore,
    [string[]]$Only,
    [switch]$NoAI
)
$ErrorActionPreference = 'Continue'
$ProgressPreference    = 'SilentlyContinue'

# ============================================================================================
#  PROTECTED - never closed, never listed as closable. Edit freely.
#  Names are matched with -like against the process name (no .exe), so wildcards work.
# ============================================================================================
$ProtectedNames = @(
    # --- Windows / shell ---
    'System','Idle','Registry','Secure System','smss','csrss','wininit','winlogon','services','lsass','LsaIso','svchost',
    'dwm','explorer','sihost','ctfmon','fontdrvhost','audiodg','conhost','dllhost','taskhostw','RuntimeBroker',
    'StartMenuExperienceHost','ShellExperienceHost','ShellHost','SearchHost','SearchIndexer','SearchApp','TextInputHost',
    'SecurityHealthSystray','SecurityHealthService','ApplicationFrameHost','SystemSettings','LockApp','Widgets','WidgetService',
    'UserOOBEBroker','Taskmgr','powershell','pwsh','cmd','wscript','cscript','WindowsTerminal','OpenConsole','WmiPrvSE',
    'spoolsv','dasHost','WUDFHost','backgroundTaskHost','smartscreen','CompPkgSrv','msedgewebview2',
    # --- Game launchers and helpers ---
    'steam','steamwebhelper','steamservice','GameOverlayUI','steamerrorreporter',
    'EpicGamesLauncher','EpicWebHelper','EpicOnlineServices*','UnrealCEFSubProcess',
    'Battle.net','Agent','Blizzard*',
    'RiotClient*','Riot Client','vgc','vgtray','vgk',
    'EADesktop','EABackgroundService','EALocalHostSvc','EACefSubProcess','EAConnect*','Origin*',
    'upc','UplayWebCore','UbisoftConnect','UbisoftGameLauncher*',
    'RockstarService','RockstarSteamHelper','SocialClubHelper','PlayGTAV',
    'XboxPcApp','XboxPcAppFT','XboxPcTray','GamingServices','GamingServicesNet','XboxGameBar*','GameBar','GameBarFTServer','gamebarpresencewriter','GameInputSvc',
    # --- Anti-cheat ---
    'EasyAntiCheat*','EAAntiCheat*','BEService*','BattlEye*','FACEIT*','faceitclient','vgc','PnkBstr*','nProtect*','xigncode*','mhyprot*',
    # --- Drivers and hardware tools ---
    'NVIDIA*','nvcontainer','NVDisplay.Container','nvsphelper64','NvBroadcast*','NvOAWrapperCache',
    'RtkAudUService64','RtkAudioService*','RtkBtManServ','RtkNGUI64','Realtek*','WavesSvc64','WavesSysSvc64',
    'FanControl',                                       # CRITICAL: runs the fan curves
    'Razer*','RzSynapse*','RzEngineMon','GameManagerService*','Synapse*',
    'LGHUB*','lghub*','logi_*','LogiOptions*',
    'GCC','GCC*','GigabyteControlCenter*','RGBFusion*','RGB Fusion*','EasyTune*','AppCenter','GBT*','SIV*','GigabyteUpdate*','PowerSpec*',
    'AMD*','Amd*','atiesrxx','atieclxx','RyzenMaster*','RadeonSoftware',
    # --- Recorders (OBS is NOT here: it stays only if it is in the keep list) ---
    'Segra*','Medal*','Outplayed*','Overwolf*',
    # --- Security ---
    'MBAM*','Malwarebytes*','mbamtray','MsMpEng','MpDefenderCoreService','NisSrv','MsSense',
    # --- Always kept apps ---
    'Spotify*','Discord*','DiscordPTB','DiscordCanary',
    # --- AI stack (handled by its own step: models are unloaded, not killed here) ---
    'ollama*','ollama app','ollama_llama_server',
    # --- More games and launchers ---
    'javaw','java','Minecraft*','Roblox*','GalaxyClient*','HYP','osu!','FiveM*',
    # --- Monitoring, RGB, peripherals ---
    'MSIAfterburner','RTSS*','HWiNFO*','LibreHardwareMonitor','iCUE*','Corsair*','NZXT*','SignalRgb*','OpenRGB',
    # --- Audio and streaming ---
    'voicemeeter*','SteelSeries*','Elgato*','StreamDeck','TeamSpeak*',
    'obs64'                                             # OBS can be recording from the tray
)
# Data drive (second SSD, label "Data", was "Gaming" on {{GAMES_DRIVE}}): {{GAMES_DRIVE}} and D: are always protected, plus whatever letter it has now.
$DataDriveProtect = '{{GAMES_DRIVE}}\*'
try { $ddl = Get-Volume -ErrorAction Stop | Where-Object { $_.DriveType -eq 'Fixed' -and $_.DriveLetter -and $_.FileSystemLabel -in 'Data', 'Gaming' } | Select-Object -First 1 -ExpandProperty DriveLetter; if ($ddl) { $DataDriveProtect = "$($ddl):\*" } } catch { }
# Path rules: protected when the executable path matches (-like). Covers games and anything in Windows.
$ProtectedPaths = @(
    'C:\Windows\*',
    '{{GAMES_ROOT}}\*', 'D:\*', $DataDriveProtect,        # Data drive: games, libraries, videos ({{GAMES_DRIVE}} before the move, D: after)
    'C:\Games\*', 'C:\XboxGames\*', '*\XboxGames\*',
    '*\Steam\*', '*\steamapps\*', '*\Epic Games\*', '*\Riot Games\*', '*\Riot Vanguard\*', '*\Rockstar Games\*',
    '*\Ubisoft\*', '*\Ubisoft Game Launcher\*', '*\Electronic Arts\*', '*\EA Games\*', '*\Origin Games\*', '*\Battle.net\*', '*\Blizzard*',
    '*\EasyAntiCheat*', '*\BattlEye\*',
    '*\NVIDIA Corporation\*', '*\Realtek\*', '*\Razer*', '*\LGHUB\*', '*\Logitech*', '*\GIGABYTE\*', '*\PowerSpec*', '*\AMD\*',
    '*\FanControl*', '*\Segra*', '*\Medal\*', '*\Overwolf\*', '*\Outplayed*',
    '*\Malwarebytes\*', '*\Windows Defender\*', '*\Microsoft\Windows Defender*',
    '*\Spotify*', '*\Discord*',
    '*\GOG Galaxy\*', '*\GOG Games\*', '*\.minecraft\*', '*\Roblox\*', '*\HoYoPlay\*', 'C:\Program Files\WindowsApps\*'
)
# Command-line rules: protected when the process command line matches (-like).
$ProtectedCommandLines = @(
    '*--app=http://127.0.0.1:48777*',          # PC Manager window
    '*Start Here\app\server.ps1*',             # PC Manager local server
    '*gift-app\server.ps1*',
    '*GameMode.ps1*',                          # Game Mode itself
    '*ComfyUI*', '*voice_studio.py*', '*voice_service.py*'   # AI tools: stopped by Stop-AIStack, never by the generic close
)
# Always kept, cannot be unticked in setup.
$AlwaysKeep = @('Spotify','Discord')

# Background apps (no window) that Game Mode may stop when they are not kept. Anything not listed is left alone.
$KnownBackground = [ordered]@{
    'OneDrive'='OneDrive'; 'ms-teams'='Microsoft Teams'; 'Teams'='Microsoft Teams (classic)'; 'M365Copilot'='Microsoft 365 Copilot'
    'Copilot'='Copilot'; 'PhoneExperienceHost'='Phone Link'; 'GoogleDriveFS'='Google Drive'; 'Dropbox'='Dropbox'
    'iCloudDrive'='iCloud Drive'; 'iCloudServices'='iCloud'; 'Creative Cloud'='Adobe Creative Cloud'; 'CCXProcess'='Adobe CCX'
    'Adobe Desktop Service'='Adobe Desktop Service'; 'AdobeIPCBroker'='Adobe IPC Broker'; 'Signal'='Signal'; 'Obsidian'='Obsidian'
    'Code'='Visual Studio Code'; 'chrome'='Google Chrome'; 'brave'='Brave'; 'firefox'='Firefox'; 'opera'='Opera'
    'WhatsApp'='WhatsApp'; 'Telegram'='Telegram'; 'slack'='Slack'; 'Zoom'='Zoom'; 'Notion'='Notion'; 'Grammarly.Desktop'='Grammarly'
    'Everything'='Everything'
}
# Background apps that may be Stop-Process'd if a polite close does not work. Never browsers, never Code.
$SafeToStop = @('OneDrive','ms-teams','Teams','M365Copilot','Copilot','PhoneExperienceHost','Creative Cloud','CCXProcess','Adobe Desktop Service',
                'AdobeIPCBroker','GoogleDriveFS','Dropbox','iCloudDrive','iCloudServices')
# Heavy GPU users are treated as games and always protected.
$GpuUtilPct = 15; $GpuDedicatedBytes = 1GB
# Offered in setup even when not running, so he can decide ahead of time.
$CommonApps = [ordered]@{
    'chrome'='Google Chrome'; 'msedge'='Microsoft Edge (browser windows)'; 'brave'='Brave'; 'firefox'='Firefox'; 'opera'='Opera GX'
    'Signal'='Signal'; 'Obsidian'='Obsidian'; 'Code'='Visual Studio Code'; 'obs64'='OBS Studio'; 'claude'='Claude'
    'WhatsApp'='WhatsApp'; 'Telegram'='Telegram'; 'OneDrive'='OneDrive'; 'ms-teams'='Microsoft Teams'; 'Everything'='Everything'
}
$Friendly = @{ 'msedge'='Microsoft Edge'; 'notepad'='Notepad'; 'claude'='Claude'; 'Code'='Visual Studio Code'; 'obs64'='OBS Studio' }

# ============================================================================================
$AppDir     = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigPath = Join-Path $AppDir 'config.json'
$LogPath    = Join-Path $AppDir 'gamemode.log'
$AILaunchers = Join-Path (Split-Path -Parent $AppDir) 'AI\Launchers'   # ...\Developer\AI\Launchers (Game Mode sits in ...\Developer\Game Mode)
$AIStopScripts = @('Stop AI Studio (ComfyUI).cmd', 'Stop Voice Studio.cmd')
# AI hold flag: written when Game Mode stops the AI, removed by Restore. While it exists the PC Manager helper
# (Start Here\app\server.ps1) refuses to start Ollama, Voice or ComfyUI, so nothing reloads a model mid-game.
$AIHoldFlag = Join-Path $AppDir 'ai-hold.flag'
function Set-AIHold([bool]$on) {
    try {
        if ($on) { [IO.File]::WriteAllText($AIHoldFlag, (Get-Date).ToString('s')); Write-Log 'AI hold: on (AI stays off until Restore)' }
        elseif (Test-Path -LiteralPath $AIHoldFlag) { Remove-Item -LiteralPath $AIHoldFlag -Force -ErrorAction Stop; Write-Log 'AI hold: off' }
    } catch { Write-Log "AI hold flag: $($_.Exception.Message)" }
}

function Write-Log([string]$msg) {
    try { if ((Test-Path -LiteralPath $LogPath) -and (Get-Item -LiteralPath $LogPath).Length -gt 1MB) { Move-Item -LiteralPath $LogPath -Destination ($LogPath + '.1') -Force } } catch {}
    try { Add-Content -LiteralPath $LogPath -Value ("{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg) -Encoding UTF8 } catch {}
}

# Runs an external command with a timeout (default 5 s); kills it if it hangs. Returns stdout lines.
function Invoke-Ext([string]$exe, [string]$argLine, [int]$timeoutMs = 5000) {
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo $exe, $argLine
        $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.CreateNoWindow = $true
        $p = [System.Diagnostics.Process]::Start($psi); $out = $p.StandardOutput.ReadToEndAsync(); [void]$p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit($timeoutMs)) { try { $p.Kill() } catch {}; Write-Log "timeout (killed): $exe $argLine"; return @() }
        return @($out.Result -split "`r?`n" | Where-Object { $_ -ne '' })
    } catch { Write-Log "external command failed: $exe $argLine : $($_.Exception.Message)"; return @() }
}

if (-not ('GM.Win' -as [type])) {
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
namespace GM {
public class WinInfo { public IntPtr Handle; public int Pid; public string Title; }
public static class Win {
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int s);
    public static List<WinInfo> List() {
        var r = new List<WinInfo>();
        EnumWindows((h, l) => {
            if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;          // visible, unowned
            if ((GetWindowLong(h, -20) & 0x80) != 0) return true;                             // skip tool windows
            int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
            var sb = new StringBuilder(512); GetWindowText(h, sb, 512); if (sb.Length == 0) return true;
            int pid; GetWindowThreadProcessId(h, out pid);
            r.Add(new WinInfo { Handle = h, Pid = pid, Title = sb.ToString() }); return true;
        }, IntPtr.Zero);
        return r;
    }
    public static bool Close(IntPtr h) { return PostMessage(h, 0x0010 /*WM_CLOSE*/, IntPtr.Zero, IntPtr.Zero); }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
    public static int ForegroundPid() { int pid = 0; var h = GetForegroundWindow(); if (h != IntPtr.Zero) GetWindowThreadProcessId(h, out pid); return pid; }
    // PIDs owning a visible window that covers a whole monitor (fullscreen / borderless games)
    public static List<int> FullscreenPids() {
        var r = new List<int>();
        EnumWindows((h, l) => {
            if (!IsWindowVisible(h)) return true;
            int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
            RECT wr; if (!GetWindowRect(h, out wr)) return true;
            var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
            if (!GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return true;
            if (wr.L <= mi.rcMonitor.L && wr.T <= mi.rcMonitor.T && wr.R >= mi.rcMonitor.R && wr.B >= mi.rcMonitor.B) {
                int pid; GetWindowThreadProcessId(h, out pid); if (!r.Contains(pid)) r.Add(pid);
            }
            return true;
        }, IntPtr.Zero);
        return r;
    }
}}
'@
}

# ---------------------------------------------------------------- config
function Get-Config {
    if (Test-Path -LiteralPath $ConfigPath) {
        try { $c = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json; return $c } catch { Write-Log "config.json unreadable: $_" }
    }
    return $null
}
function Save-Config($keep, $lastClosed, $askedOn) {
    $old = Get-Config
    if ($null -eq $keep)       { $keep = if ($old) { @($old.keep) } else { @() } }
    if ($null -eq $lastClosed) { $lastClosed = if ($old -and $old.lastClosed) { @($old.lastClosed) } else { @() } }
    if (-not $askedOn)         { $askedOn = if ($old) { $old.askedOn } else { (Get-Date -Format 'yyyy-MM-dd HH:mm') } }
    $obj = [ordered]@{ keep = @($keep | Sort-Object -Unique); askedOn = $askedOn; lastClosed = @($lastClosed) }
    $tmp = $ConfigPath + '.tmp'      # atomic: write temp, then replace
    ($obj | ConvertTo-Json -Depth 5) | Set-Content -LiteralPath $tmp -Encoding UTF8
    if (Test-Path -LiteralPath $ConfigPath) { [IO.File]::Replace($tmp, $ConfigPath, [NullString]::Value) } else { [IO.File]::Move($tmp, $ConfigPath) }
}

# ---------------------------------------------------------------- process scan
function Test-Like([string]$value, $patterns) {
    if (-not $value) { return $false }
    foreach ($p in $patterns) { if ($value -like $p) { return $true } }
    return $false
}
function Test-AlwaysKeep([string]$name) { foreach ($k in $AlwaysKeep) { if ($name -like "$k*") { return $true } }; return $false }

# PIDs using the GPU heavily (3D engine above $GpuUtilPct % or more than $GpuDedicatedBytes dedicated VRAM). Errors -> empty.
function Get-GpuHeavyPids {
    $heavy = @{}
    try {
        $util = @{}
        $c = Get-Counter -Counter '\GPU Engine(*engtype_3D)\Utilization Percentage', '\GPU Process Memory(*)\Dedicated Usage' -ErrorAction SilentlyContinue
        foreach ($s in @($c.CounterSamples)) {
            if ($s.InstanceName -notmatch '^pid_(\d+)_') { continue }; $id = [int]$Matches[1]
            if ($s.Path -like '*utilization percentage') { $util[$id] = [double]$util[$id] + $s.CookedValue }
            elseif ($s.CookedValue -gt $GpuDedicatedBytes) { $heavy[$id] = 'GPU memory' }
        }
        foreach ($id in $util.Keys) { if ($util[$id] -gt $GpuUtilPct) { $heavy[$id] = 'GPU load' } }
    } catch {}
    return $heavy
}

function Get-Scan {
    $mySession = (Get-Process -Id $PID).SessionId
    $procs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
    $svcPids = @{}
    Get-CimInstance Win32_Service -Filter 'ProcessId <> 0' -ErrorAction SilentlyContinue | ForEach-Object { $svcPids[[int]$_.ProcessId] = $true }
    # current PowerShell host and its parents
    $byPid = @{}; foreach ($p in $procs) { $byPid[[int]$p.ProcessId] = $p }
    $selfChain = @{}; $cur = $PID
    for ($i = 0; $i -lt 8 -and $cur -and $byPid.ContainsKey([int]$cur); $i++) { $selfChain[[int]$cur] = $true; $cur = [int]$byPid[[int]$cur].ParentProcessId }

    $wins = [GM.Win]::List()
    $fgPid = [GM.Win]::ForegroundPid(); $fullPids = @{}; foreach ($x in [GM.Win]::FullscreenPids()) { $fullPids[$x] = $true }
    $gpuPids = Get-GpuHeavyPids
    $winByPid = @{}; foreach ($w in $wins) { if (-not $winByPid[$w.Pid]) { $winByPid[$w.Pid] = New-Object System.Collections.ArrayList }; [void]$winByPid[$w.Pid].Add($w) }

    $rows = foreach ($p in $procs) {
        $name = [IO.Path]::GetFileNameWithoutExtension([string]$p.Name)
        $path = [string]$p.ExecutablePath
        $why = $null
        if ($p.SessionId -ne $mySession)                     { $why = 'other session' }
        elseif ($svcPids.ContainsKey([int]$p.ProcessId))     { $why = 'service' }
        elseif ($selfChain.ContainsKey([int]$p.ProcessId))   { $why = 'Game Mode host' }
        elseif ([int]$p.ProcessId -eq $fgPid)                { $why = 'foreground window' }
        elseif ($fullPids.ContainsKey([int]$p.ProcessId))    { $why = 'fullscreen window' }
        elseif ($gpuPids.ContainsKey([int]$p.ProcessId))     { $why = 'heavy GPU use (' + $gpuPids[[int]$p.ProcessId] + ')' }
        elseif (Test-Like $name $ProtectedNames)             { $why = 'protected name' }
        elseif (Test-Like $path $ProtectedPaths)             { $why = 'protected path' }
        elseif (Test-Like ([string]$p.CommandLine) $ProtectedCommandLines) { $why = 'protected command line' }
        elseif (-not $path)                                  { $why = 'access denied (elevated)' }
        $pw = @(); if ($winByPid[[int]$p.ProcessId]) { $pw = @($winByPid[[int]$p.ProcessId]) }
        # Edge: only real browser windows are closable. App-mode windows (PC Manager, PWAs) have no "Edge" in the title.
        if ($name -eq 'msedge') { $pw = @($pw | Where-Object { $_.Title -match 'Edge\s*$' }) }
        [pscustomobject]@{ Pid = [int]$p.ProcessId; Name = $name; Path = $path; CommandLine = [string]$p.CommandLine; Protected = $why; Windows = $pw }
    }
    return @($rows)
}

function Get-FriendlyName([string]$name, [string]$path) {
    if ($Friendly.ContainsKey($name)) { return $Friendly[$name] }
    if ($KnownBackground.Contains($name)) { return $KnownBackground[$name] }
    if ($CommonApps.Contains($name)) { return $CommonApps[$name] }
    if ($path) { try { $d = (Get-Item -LiteralPath $path -ErrorAction Stop).VersionInfo.FileDescription; if ($d -and $d.Trim()) { return $d.Trim() } } catch {} }
    return $name
}

# Groups of running apps that are not protected: windowed apps plus known background apps.
function Get-Candidates($scan) {
    $groups = [ordered]@{}
    foreach ($r in $scan) {
        if ($r.Protected) { continue }
        $hasWin = $r.Windows.Count -gt 0
        if (-not $hasWin -and -not $KnownBackground.Contains($r.Name) -and -not $groups.Contains($r.Name)) { continue }
        if (-not $groups.Contains($r.Name)) {
            $groups[$r.Name] = [pscustomobject]@{ Name = $r.Name; Friendly = $null; Path = $r.Path; Pids = New-Object System.Collections.ArrayList; Windows = New-Object System.Collections.ArrayList; Kind = 'background' }
        }
        $g = $groups[$r.Name]
        if ($hasWin) { foreach ($w in $r.Windows) { [void]$g.Windows.Add($w) }; $g.Kind = 'window'; if ($r.Path) { $g.Path = $r.Path } }
    }
    # all non-protected PIDs of each group (child processes too)
    foreach ($r in $scan) { if (-not $r.Protected -and $groups.Contains($r.Name)) { [void]$groups[$r.Name].Pids.Add($r.Pid) } }
    foreach ($g in $groups.Values) { $g.Friendly = Get-FriendlyName $g.Name $g.Path }
    # Edge background processes are never killed (they can host PC Manager); only its browser windows are closed.
    return @($groups.Values | Where-Object { -not ($_.Name -eq 'msedge' -and $_.Kind -eq 'background') } | Sort-Object Friendly)
}

function Get-Targets($scan, $keep) {
    $c = Get-Candidates $scan
    $keepSet = @{}; foreach ($k in @($keep)) { if ($k) { $keepSet[$k.ToLower()] = $true } }
    $t = @($c | Where-Object { -not $keepSet.ContainsKey($_.Name.ToLower()) -and -not (Test-AlwaysKeep $_.Name) })
    if ($Only) { $t = @($t | Where-Object { $Only -contains $_.Name }) }
    return $t
}

# ---------------------------------------------------------------- measurements
function Get-Vram {
    try {
        $o = Invoke-Ext 'nvidia-smi' '--query-gpu=memory.used,memory.total --format=csv,noheader,nounits' | Select-Object -First 1
        if ($o -match '(\d+)\s*,\s*(\d+)') { return [pscustomobject]@{ UsedMB = [int]$Matches[1]; TotalMB = [int]$Matches[2] } }
    } catch {}
    return $null
}
function Get-FreeRamMB { try { [int]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1024) } catch { 0 } }

# ---------------------------------------------------------------- engage steps
function Test-GroupGone($g) {
    $alive = @($g.Pids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
    $wins  = @($g.Windows | Where-Object { [GM.Win]::IsWindow($_.Handle) })
    if ($g.Name -eq 'msedge') { return ($wins.Count -eq 0) }      # Edge may keep running for app windows
    return ($alive.Count -eq 0)
}

# Graceful close of all targets. $tick is called while waiting (GUI pump). Returns closed / stillRunning lists.
function Invoke-GracefulClose($targets, [scriptblock]$tick, [int]$waitSec = 5) {
    $closed = New-Object System.Collections.ArrayList; $still = New-Object System.Collections.ArrayList
    $winTargets = @($targets | Where-Object Kind -eq 'window'); $bgTargets = @($targets | Where-Object Kind -eq 'background')
    foreach ($g in $winTargets) {
        foreach ($w in $g.Windows) { [void][GM.Win]::Close($w.Handle) }
        Write-Log ("close request: {0} ({1}) windows={2}" -f $g.Friendly, $g.Name, $g.Windows.Count)
    }
    $deadline = (Get-Date).AddSeconds($waitSec)
    while ((Get-Date) -lt $deadline) {
        if (@($winTargets | Where-Object { -not (Test-GroupGone $_) }).Count -eq 0) { break }
        if ($tick) { & $tick }; Start-Sleep -Milliseconds 200
    }
    foreach ($g in $winTargets) {
        if (Test-GroupGone $g) { [void]$closed.Add($g); Write-Log "closed: $($g.Friendly)" }
        else { [void]$still.Add($g); Write-Log "still running after ${waitSec}s: $($g.Friendly)" }
    }
    foreach ($g in $bgTargets) {
        # polite first: CloseMainWindow, then taskkill without /F; Stop-Process only for $SafeToStop
        foreach ($id in $g.Pids) { try { [void](Get-Process -Id $id -ErrorAction Stop).CloseMainWindow() } catch {} }
        foreach ($id in $g.Pids) { if (Get-Process -Id $id -ErrorAction SilentlyContinue) { [void](Invoke-Ext "$env:SystemRoot\System32\taskkill.exe" "/PID $id") } }
        for ($i = 0; $i -lt 10 -and -not (Test-GroupGone $g); $i++) { if ($tick) { & $tick }; Start-Sleep -Milliseconds 200 }
        if (-not (Test-GroupGone $g) -and ($SafeToStop -contains $g.Name)) {
            foreach ($id in $g.Pids) { try { Stop-Process -Id $id -ErrorAction Stop } catch { Write-Log "stop failed $($g.Name) pid $id : $($_.Exception.Message)" } }
            Start-Sleep -Milliseconds 300
        }
        if (Test-GroupGone $g) { [void]$closed.Add($g); Write-Log "stopped background: $($g.Friendly)" } else { [void]$still.Add($g); Write-Log "background still running: $($g.Friendly)" }
    }
    return [pscustomobject]@{ Closed = $closed; Still = $still }
}

function Invoke-ForceClose($g) {
    $ok = $true
    foreach ($id in $g.Pids) { try { Stop-Process -Id $id -Force -ErrorAction Stop } catch { if (Get-Process -Id $id -ErrorAction SilentlyContinue) { $ok = $false } } }
    Write-Log ("force close: {0} -> {1}" -f $g.Friendly, $(if ($ok) { 'ok' } else { 'failed (access denied?)' }))
    return $ok
}

function Stop-AIStack {
    $done = New-Object System.Collections.ArrayList
    foreach ($s in $AIStopScripts) {
        $f = Join-Path $AILaunchers $s
        if (Test-Path -LiteralPath $f) {
            try { $p = Start-Process -FilePath "$env:ComSpec" -ArgumentList '/c', "`"`"$f`"`"" -WindowStyle Hidden -PassThru; if (-not $p.WaitForExit(20000)) { try { $p.Kill() } catch {} }; try { $p.Dispose() } catch {}; [void]$done.Add($s) } catch { Write-Log "AI stop script failed $s : $_" }
        }
    }
    $ollama = (Get-Command ollama -ErrorAction SilentlyContinue).Source
    if (-not $ollama) { $c = Join-Path (Split-Path -Parent $AppDir) 'AI\Ollama\Program\ollama.exe'; if (Test-Path $c) { $ollama = $c } }
    $models = @()
    if ($ollama -and (Get-Process -Name 'ollama' -ErrorAction SilentlyContinue)) {
        try {
            $lines = @(Invoke-Ext $ollama 'ps')
            $models = @($lines | Select-Object -Skip 1 | ForEach-Object { ($_ -split '\s+')[0] } | Where-Object { $_ })
            foreach ($m in $models) { [void](Invoke-Ext $ollama "stop $m"); [void]$done.Add("ollama stop $m") }
        } catch { Write-Log "ollama unload failed: $_" }
    }
    # Then stop the Ollama tray app and server, so nothing can reload a model during the game (Restore never restarts them).
    foreach ($n in 'ollama app', 'ollama') {
        $procs = @(Get-Process -Name $n -ErrorAction SilentlyContinue)
        if ($procs.Count) {
            foreach ($pr in $procs) { try { Stop-Process -Id $pr.Id -Force -ErrorAction Stop } catch { Write-Log "stop $n failed: $($_.Exception.Message)" } }
            [void]$done.Add("stopped $n")
        }
    }
    # The voice service (voice_service.py, port 48779) is not covered by Stop Voice Studio.cmd.
    try {
        $vs = @(Get-CimInstance Win32_Process -Filter "Name LIKE 'python%'" -ErrorAction Stop | Where-Object { $_.CommandLine -match 'voice_service\.py' })
        foreach ($v in $vs) { try { Stop-Process -Id $v.ProcessId -Force -ErrorAction Stop } catch { Write-Log "stop voice service failed: $($_.Exception.Message)" } }
        if ($vs.Count) { [void]$done.Add('stopped voice service') }
    } catch { Write-Log "voice service lookup failed: $($_.Exception.Message)" }
    Write-Log ("AI stack: " + ($(if ($done.Count) { $done -join '; ' } else { 'nothing to stop' })))
    return @($done)
}

# High performance power plan: made active on engage, never switched back (Hari wants it always on).
$HighPerfGuid = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'   # standard Windows GUID; a duplicate plan named "High performance" is used if this one is missing
function Set-HighPerformance([switch]$Check) {
    try {
        $plans = @(Invoke-Ext "$env:SystemRoot\System32\powercfg.exe" '/list' | ForEach-Object { if ($_ -match 'GUID:\s*([0-9a-fA-F-]{36})\s*\((.+?)\)\s*(\*)?') { [pscustomobject]@{ Guid = $Matches[1]; Name = $Matches[2]; Active = [bool]$Matches[3] } } })
        $hp = $plans | Where-Object { $_.Guid -eq $HighPerfGuid } | Select-Object -First 1
        if (-not $hp) { $hp = $plans | Where-Object { $_.Name -eq 'High performance' } | Select-Object -First 1 }
        if (-not $hp) { return 'High performance plan not found' }
        if ($plans | Where-Object { $_.Guid -eq $hp.Guid -and $_.Active }) { return "High performance already active ($($hp.Guid))" }
        if ($Check) { return "would switch to High performance ($($hp.Guid))" }
        [void](Invoke-Ext "$env:SystemRoot\System32\powercfg.exe" "/setactive $($hp.Guid)")
        $msg = "switched to High performance ($($hp.Guid))"; Write-Log "power plan: $msg"; return $msg
    } catch { return "power plan: $($_.Exception.Message)" }
}
function Save-LastClosed($closedGroups) {
    # merged with earlier runs until Restore is used, so engaging twice does not forget apps
    $cfg = Get-Config; $list = New-Object System.Collections.ArrayList; $seen = @{}
    if ($cfg -and $cfg.lastClosed) { foreach ($a in @($cfg.lastClosed)) { if ($a.path -and -not $seen[$a.path]) { $seen[$a.path] = $true; [void]$list.Add($a) } } }
    foreach ($g in @($closedGroups | Where-Object { $_.Path -and $_.Kind -eq 'window' })) {
        if (-not $seen[$g.Path]) { $seen[$g.Path] = $true; [void]$list.Add([ordered]@{ name = $g.Name; friendly = $g.Friendly; path = $g.Path }) }
    }
    if ($cfg -or $list.Count) { Save-Config $null @($list) $null }
}

function Invoke-RestoreApps {
    Write-Log 'restore: start'
    Set-AIHold $false   # AI may be started again (by his tap only; Restore never starts it)
    $cfg = Get-Config; $out = New-Object System.Collections.ArrayList
    if (-not $cfg -or -not $cfg.lastClosed) { return @() }
    $seen = @{}
    foreach ($a in @($cfg.lastClosed)) {
        if (-not $a.path -or $seen[$a.path]) { continue }; $seen[$a.path] = $true
        if (Get-Process -Name $a.name -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }) { [void]$out.Add("$($a.friendly) (already open)"); continue }
        try { Start-Process -FilePath $a.path -WorkingDirectory (Split-Path -Parent $a.path) -ErrorAction Stop; [void]$out.Add($a.friendly); Write-Log "restore: $($a.friendly)" }
        catch { [void]$out.Add("$($a.friendly) (failed)"); Write-Log "restore failed: $($a.friendly) $_" }
    }
    Save-Config $null @() $null
    return @($out)
}

# ============================================================================================
#  Non-interactive modes
# ============================================================================================
if ($DryRun -or $Engage -or $Restore) {
    $cfg = Get-Config
    if ($Restore) {
        $r = Invoke-RestoreApps
        [ordered]@{ ok = $true; mode = 'restore'; relaunched = @($r) } | ConvertTo-Json -Depth 5 -Compress
        exit 0
    }
    $keep = @($AlwaysKeep); if ($cfg) { $keep += @($cfg.keep) }; $keep = @($keep | Sort-Object -Unique)
    $scan = Get-Scan
    $targets = Get-Targets $scan $keep
    $plan = @($targets | ForEach-Object { [ordered]@{ name = $_.Name; app = $_.Friendly; kind = $_.Kind; windows = $_.Windows.Count; processes = $_.Pids.Count } })
    $kept = @(Get-Candidates $scan | Where-Object { $targets.Name -notcontains $_.Name } | ForEach-Object { $_.Friendly })
    if ($DryRun) {
        Write-Log ("dry run: would close " + (($targets | ForEach-Object Friendly) -join ', '))
        [ordered]@{ ok = $true; mode = 'dry-run'; configFound = [bool]$cfg; keep = @($keep); wouldClose = $plan; keptRunning = $kept; aiStack = $(if ($Only -or $NoAI) { 'skipped' } else { 'would stop ComfyUI, Voice Studio, the voice service, unload Ollama models, stop Ollama and hold AI off until Restore' }); powerPlan = (Set-HighPerformance -Check) } | ConvertTo-Json -Depth 5 -Compress
        exit 0
    }
    if (-not $cfg -and -not $Only) {
        [ordered]@{ ok = $false; mode = 'engage'; needsSetup = $true; message = 'Open Game Mode from the desktop once to choose which apps to keep.' } | ConvertTo-Json -Compress
        exit 2
    }
    Write-Log ("ENGAGE (non-interactive){0}: {1} targets" -f $(if ($Only) { " only=$($Only -join ',')" } else { '' }), $targets.Count)
    $v0 = Get-Vram; $r0 = Get-FreeRamMB
    $res = Invoke-GracefulClose $targets $null 5
    $ai = @(); if (-not $Only -and -not $NoAI) { Set-AIHold $true; $ai = Stop-AIStack }
    $power = Set-HighPerformance
    Save-LastClosed $res.Closed
    Start-Sleep -Seconds 2
    $v1 = Get-Vram; $r1 = Get-FreeRamMB
    $sum = [ordered]@{
        ok = $true; mode = 'engage'
        closed = @($res.Closed | ForEach-Object { $_.Friendly })
        stillRunning = @($res.Still | ForEach-Object { $_.Friendly })
        aiStack = $ai; powerPlan = $power
        keptRunning = $kept
        vramUsedBeforeMB = $(if ($v0) { $v0.UsedMB } else { $null }); vramUsedAfterMB = $(if ($v1) { $v1.UsedMB } else { $null })
        vramFreedMB = $(if ($v0 -and $v1) { [math]::Max(0, $v0.UsedMB - $v1.UsedMB) } else { $null })
        ramFreedMB = [math]::Max(0, $r1 - $r0)
        note = $(if ($res.Still.Count) { 'Some apps did not close on their own (unsaved work or tray apps). Open Game Mode to force-close them.' } else { '' })
    }
    Write-Log ("{4}: closed={0}; still={1}; vramFreed={2}MB ramFreed={3}MB" -f ($sum.closed -join ', '), ($sum.stillRunning -join ', '), $sum.vramFreedMB, $sum.ramFreedMB, $(if ($Only) { 'ENGAGE test done' } else { 'ENGAGE done' }))
    $sum | ConvertTo-Json -Depth 5 -Compress
    exit 0
}

# ============================================================================================
#  GUI
# ============================================================================================
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Drawing

[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Game Mode" Width="520" Height="640" WindowStartupLocation="CenterScreen" ResizeMode="NoResize"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        FontFamily="Segoe UI Variable Text, Segoe UI" Foreground="#E6EDF7" SnapsToDevicePixels="True" UseLayoutRounding="True"
        TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    <!-- Dark theme (matches PC Manager dark default). One accent: #6CC4FF -->
    <SolidColorBrush x:Key="Accent" Color="#6CC4FF"/>
    <SolidColorBrush x:Key="AccentHover" Color="#8FD3FF"/>
    <SolidColorBrush x:Key="Ink" Color="#E6EDF7"/>
    <SolidColorBrush x:Key="Muted" Color="#8B98AB"/>
    <SolidColorBrush x:Key="Line" Color="#232B38"/>
    <Style x:Key="Btn" TargetType="Button">
      <Setter Property="Foreground" Value="#E6EDF7"/><Setter Property="Background" Value="#121821"/>
      <Setter Property="BorderBrush" Value="#232B38"/><Setter Property="FontSize" Value="12"/><Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/><Setter Property="Padding" Value="14,8"/>
      <Setter Property="Template"><Setter.Value>
        <ControlTemplate TargetType="Button">
          <Border x:Name="b" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="1" CornerRadius="8" Padding="{TemplateBinding Padding}">
            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
          </Border>
          <ControlTemplate.Triggers>
            <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Background" Value="#1A2230"/><Setter TargetName="b" Property="BorderBrush" Value="#3A4658"/></Trigger>
            <Trigger Property="IsEnabled" Value="False"><Setter Property="Opacity" Value="0.45"/></Trigger>
          </ControlTemplate.Triggers>
        </ControlTemplate>
      </Setter.Value></Setter>
    </Style>
    <Style x:Key="PrimaryBtn" TargetType="Button">
      <Setter Property="Foreground" Value="#0B0F17"/><Setter Property="FontSize" Value="12"/><Setter Property="FontWeight" Value="Bold"/>
      <Setter Property="Cursor" Value="Hand"/><Setter Property="Padding" Value="16,8"/>
      <Setter Property="Template"><Setter.Value>
        <ControlTemplate TargetType="Button">
          <Border x:Name="b" Background="#6CC4FF" CornerRadius="8" Padding="{TemplateBinding Padding}">
            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
          </Border>
          <ControlTemplate.Triggers>
            <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Background" Value="#8FD3FF"/></Trigger>
            <Trigger Property="IsEnabled" Value="False"><Setter Property="Opacity" Value="0.45"/></Trigger>
          </ControlTemplate.Triggers>
        </ControlTemplate>
      </Setter.Value></Setter>
    </Style>
    <Style TargetType="CheckBox">
      <Setter Property="Foreground" Value="#8B98AB"/><Setter Property="FontSize" Value="11.5"/><Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template"><Setter.Value>
        <ControlTemplate TargetType="CheckBox">
          <StackPanel Orientation="Horizontal" Background="Transparent">
            <Border x:Name="box" Width="16" Height="16" BorderBrush="#3A4658" BorderThickness="1" CornerRadius="4" Background="#121821" VerticalAlignment="Center">
              <Path x:Name="tick" Data="M3.5,8 L6.5,11 L12.5,4.5" Stroke="#0B0F17" StrokeThickness="1.8" Visibility="Collapsed"/>
            </Border>
            <ContentPresenter Margin="7,0,0,0" VerticalAlignment="Center"/>
          </StackPanel>
          <ControlTemplate.Triggers>
            <Trigger Property="IsChecked" Value="True">
              <Setter TargetName="tick" Property="Visibility" Value="Visible"/>
              <Setter TargetName="box" Property="Background" Value="#6CC4FF"/><Setter TargetName="box" Property="BorderBrush" Value="#6CC4FF"/>
            </Trigger>
            <Trigger Property="IsEnabled" Value="False"><Setter Property="Opacity" Value="0.55"/></Trigger>
          </ControlTemplate.Triggers>
        </ControlTemplate>
      </Setter.Value></Setter>
    </Style>
    <Style TargetType="ScrollBar">
      <Setter Property="Width" Value="6"/><Setter Property="MinWidth" Value="6"/>
      <Setter Property="Template"><Setter.Value>
        <ControlTemplate TargetType="ScrollBar">
          <Track x:Name="PART_Track" IsDirectionReversed="True">
            <Track.Thumb><Thumb><Thumb.Template><ControlTemplate TargetType="Thumb"><Border CornerRadius="3" Background="#2E3846"/></ControlTemplate></Thumb.Template></Thumb></Track.Thumb>
          </Track>
        </ControlTemplate>
      </Setter.Value></Setter>
    </Style>
  </Window.Resources>

  <Border Background="#0B0F17" BorderBrush="#232B38" BorderThickness="1" CornerRadius="12">
    <Grid>
      <Grid.RowDefinitions><RowDefinition Height="48"/><RowDefinition Height="*"/><RowDefinition Height="34"/></Grid.RowDefinitions>

      <!-- title bar -->
      <Grid x:Name="TitleBar" Grid.Row="0" Background="Transparent">
        <StackPanel Orientation="Horizontal" VerticalAlignment="Center" Margin="20,0,0,0">
          <Ellipse Width="8" Height="8" Fill="#6CC4FF" VerticalAlignment="Center"/>
          <TextBlock Text="Game Mode" Margin="10,0,0,0" FontSize="13.5" FontWeight="SemiBold" Foreground="#E6EDF7" VerticalAlignment="Center"/>
          <TextBlock x:Name="ModeTag" Text="" Margin="10,0,0,0" FontSize="11" FontWeight="SemiBold" Foreground="#8B98AB" VerticalAlignment="Center"/>
        </StackPanel>
        <Button x:Name="BtnClose" Content="&#xE8BB;" FontFamily="Segoe MDL2 Assets" FontSize="10" Width="34" Height="30" Margin="0,0,10,0" HorizontalAlignment="Right" Background="Transparent" BorderBrush="Transparent" Foreground="#8B98AB" Style="{StaticResource Btn}" Padding="0"/>
      </Grid>

      <Border Grid.Row="1" Margin="14,0,14,0" Background="#121821" BorderBrush="#232B38" BorderThickness="1" CornerRadius="12">
        <Grid>
          <!-- SETUP -->
          <Grid x:Name="SetupPanel" Margin="22,20,22,18" Visibility="Collapsed">
            <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="*"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
            <StackPanel>
              <TextBlock Text="SETUP" FontSize="10.5" Foreground="#6CC4FF" FontWeight="Bold"/>
              <TextBlock Text="Choose what stays open" FontFamily="Segoe UI Variable Display, Segoe UI" FontSize="21" FontWeight="SemiBold" Foreground="#E6EDF7" Margin="0,4,0,6"/>
              <TextBlock TextWrapping="Wrap" FontSize="12.5" Foreground="#8B98AB" Text="Game Mode closes background apps so your games get the whole PC. Spotify and Discord always stay open."/>
            </StackPanel>
            <Border Grid.Row="1" Margin="0,14,0,12" BorderBrush="#232B38" BorderThickness="0,1,0,1">
              <ScrollViewer VerticalScrollBarVisibility="Auto">
                <StackPanel x:Name="SetupList" Margin="0,0,14,8"/>
              </ScrollViewer>
            </Border>
            <Grid Grid.Row="2">
              <TextBlock x:Name="SetupHint" Text="You can change this later." FontSize="11.5" Foreground="#8B98AB" VerticalAlignment="Center"/>
              <StackPanel Orientation="Horizontal" HorizontalAlignment="Right">
                <Button x:Name="BtnSetupCancel" Content="Cancel" Style="{StaticResource Btn}" Margin="0,0,8,0" Visibility="Collapsed"/>
                <Button x:Name="BtnSetupSave" Content="Save keep list" Style="{StaticResource PrimaryBtn}"/>
              </StackPanel>
            </Grid>
          </Grid>

          <!-- MAIN -->
          <Grid x:Name="MainPanel" Margin="22,22,22,18" Visibility="Collapsed">
            <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="*"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>

            <Button x:Name="BtnEngage" Grid.Row="0" Height="84" Cursor="Hand">
              <Button.Template>
                <ControlTemplate TargetType="Button">
                  <Border x:Name="b" CornerRadius="10" Background="#6CC4FF">
                    <StackPanel VerticalAlignment="Center" HorizontalAlignment="Center">
                      <TextBlock x:Name="t1" Text="ENGAGE GAME MODE" FontFamily="Segoe UI Variable Display, Segoe UI" FontSize="21" FontWeight="Bold" Foreground="#0B0F17" HorizontalAlignment="Center"/>
                      <TextBlock x:Name="t2" Text="Close everything that slows games down" FontSize="11.5" Foreground="#0B0F17" Opacity="0.85" HorizontalAlignment="Center" Margin="0,3,0,0"/>
                    </StackPanel>
                  </Border>
                  <ControlTemplate.Triggers>
                    <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Background" Value="#8FD3FF"/></Trigger>
                    <Trigger Property="IsPressed" Value="True"><Setter TargetName="b" Property="Background" Value="#8FD3FF"/></Trigger>
                    <Trigger Property="IsEnabled" Value="False"><Setter TargetName="b" Property="Opacity" Value="0.5"/></Trigger>
                  </ControlTemplate.Triggers>
                </ControlTemplate>
              </Button.Template>
            </Button>

            <Grid Grid.Row="1" Margin="0,18,0,0">
              <Grid.ColumnDefinitions><ColumnDefinition/><ColumnDefinition/></Grid.ColumnDefinitions>
              <StackPanel>
                <TextBlock Text="GPU MEMORY" FontSize="10.5" FontWeight="SemiBold" Foreground="#8B98AB"/>
                <TextBlock x:Name="VramText" Text="-" FontSize="17" FontWeight="SemiBold" Foreground="#E6EDF7" Margin="0,2,0,0" Typography.NumeralAlignment="Tabular"/>
                <Border Height="4" Background="#232B38" Margin="0,7,18,0" CornerRadius="2" HorizontalAlignment="Stretch">
                  <Border x:Name="VramBar" Height="4" Background="#6CC4FF" HorizontalAlignment="Left" Width="0" CornerRadius="2"/>
                </Border>
              </StackPanel>
              <StackPanel Grid.Column="1">
                <TextBlock Text="SYSTEM MEMORY FREE" FontSize="10.5" FontWeight="SemiBold" Foreground="#8B98AB"/>
                <TextBlock x:Name="RamText" Text="-" FontSize="17" FontWeight="SemiBold" Foreground="#E6EDF7" Margin="0,2,0,0" Typography.NumeralAlignment="Tabular"/>
              </StackPanel>
            </Grid>

            <Grid Grid.Row="2" Margin="0,20,0,6">
              <TextBlock x:Name="ListTitle" Text="WILL CLOSE" FontSize="10.5" FontWeight="Bold" Foreground="#8B98AB" Typography.NumeralAlignment="Tabular"/>
              <TextBlock x:Name="BtnRefresh" Text="Refresh" FontSize="11.5" Foreground="#6CC4FF" HorizontalAlignment="Right" Cursor="Hand"/>
            </Grid>
            <Border Grid.Row="3" BorderBrush="#232B38" BorderThickness="0,1,0,1">
              <ScrollViewer VerticalScrollBarVisibility="Auto"><StackPanel x:Name="TargetList" Margin="0,4,14,4"/></ScrollViewer>
            </Border>

            <Grid Grid.Row="4" Margin="0,14,0,0">
              <Grid.ColumnDefinitions><ColumnDefinition/><ColumnDefinition Width="8"/><ColumnDefinition/></Grid.ColumnDefinitions>
              <Button x:Name="BtnRestore" Content="Exit Game Mode / Restore" Style="{StaticResource Btn}"/>
              <Button x:Name="BtnKeep" Grid.Column="2" Content="Change my keep list" Style="{StaticResource Btn}"/>
            </Grid>
          </Grid>
        </Grid>
      </Border>

      <TextBlock x:Name="StatusText" Grid.Row="2" Margin="24,0" VerticalAlignment="Center" FontSize="11" Foreground="#8B98AB" TextTrimming="CharacterEllipsis" Text=""/>
    </Grid>
  </Border>
</Window>
'@

$reader = New-Object System.Xml.XmlNodeReader $xaml
$win = [Windows.Markup.XamlReader]::Load($reader)
$ui = @{}
foreach ($n in 'TitleBar','ModeTag','BtnClose','SetupPanel','SetupList','SetupHint','BtnSetupCancel','BtnSetupSave','MainPanel','BtnEngage','VramText','VramBar','RamText','ListTitle','BtnRefresh','TargetList','BtnRestore','BtnKeep','StatusText') { $ui[$n] = $win.FindName($n) }

$bc = New-Object System.Windows.Media.BrushConverter
function Brush([string]$hex) { $bc.ConvertFromString($hex) }
function Pump {
    $frame = New-Object System.Windows.Threading.DispatcherFrame
    [void][System.Windows.Threading.Dispatcher]::CurrentDispatcher.BeginInvoke([System.Windows.Threading.DispatcherPriority]::Background, [System.Windows.Threading.DispatcherOperationCallback]{ param($f) $f.Continue = $false; $null }, $frame)
    [System.Windows.Threading.Dispatcher]::PushFrame($frame)
}
function Set-Status([string]$t) { $ui.StatusText.Text = $t; Pump }

$iconCache = @{}
function Get-IconImage([string]$path) {
    if (-not $path) { return $null }
    if ($iconCache.ContainsKey($path)) { return $iconCache[$path] }
    $src = $null
    try {
        $ic = [System.Drawing.Icon]::ExtractAssociatedIcon($path)
        $src = [System.Windows.Interop.Imaging]::CreateBitmapSourceFromHIcon($ic.Handle, [System.Windows.Int32Rect]::Empty, [System.Windows.Media.Imaging.BitmapSizeOptions]::FromEmptyOptions())
        $src.Freeze()
    } catch {}
    $iconCache[$path] = $src; return $src
}

function New-Row([string]$title, [string]$sub, [string]$path, $right, [string]$titleColor = '#E6EDF7') {
    $g = New-Object System.Windows.Controls.Grid
    $g.Margin = '0,3,0,3'
    foreach ($w in @('28', '*', 'Auto')) { $cd = New-Object System.Windows.Controls.ColumnDefinition; $cd.Width = ([System.Windows.GridLengthConverter]::new()).ConvertFromString($w); $g.ColumnDefinitions.Add($cd) }
    $img = New-Object System.Windows.Controls.Image; $img.Width = 18; $img.Height = 18; $img.HorizontalAlignment = 'Left'
    $src = Get-IconImage $path
    if ($src) { $img.Source = $src; [void]$g.Children.Add($img) }
    else { $dot = New-Object System.Windows.Shapes.Ellipse; $dot.Width = 6; $dot.Height = 6; $dot.Fill = (Brush '#3A4658'); $dot.HorizontalAlignment = 'Left'; $dot.Margin = '6,0,0,0'; [void]$g.Children.Add($dot) }
    $sp = New-Object System.Windows.Controls.StackPanel; $sp.VerticalAlignment = 'Center'; [System.Windows.Controls.Grid]::SetColumn($sp, 1)
    $t1 = New-Object System.Windows.Controls.TextBlock; $t1.Text = $title; $t1.FontSize = 13; $t1.Foreground = (Brush $titleColor); $t1.TextTrimming = 'CharacterEllipsis'
    [void]$sp.Children.Add($t1)
    if ($sub) { $t2 = New-Object System.Windows.Controls.TextBlock; $t2.Text = $sub; $t2.FontSize = 10.5; $t2.Foreground = (Brush '#8B98AB'); [void]$sp.Children.Add($t2) }
    [void]$g.Children.Add($sp)
    if ($right) { [System.Windows.Controls.Grid]::SetColumn($right, 2); $right.VerticalAlignment = 'Center'; [void]$g.Children.Add($right) }
    return $g
}
function New-Header([string]$text, [string]$color = '#8B98AB') {
    $t = New-Object System.Windows.Controls.TextBlock; $t.Text = $text; $t.FontSize = 10.5; $t.FontWeight = 'Bold'; $t.Foreground = (Brush $color); $t.Margin = '0,12,0,4'; return $t
}
function New-Note([string]$text) {
    $t = New-Object System.Windows.Controls.TextBlock; $t.Text = $text; $t.FontSize = 11.5; $t.Foreground = (Brush '#8B98AB'); $t.TextWrapping = 'Wrap'; $t.Margin = '0,2,0,2'; return $t
}

# ---------------------------------------------------------------- setup screen
$script:setupBoxes = @{}
function Show-Setup {
    $ui.MainPanel.Visibility = 'Collapsed'; $ui.SetupPanel.Visibility = 'Visible'; $ui.ModeTag.Text = 'SETUP'
    $ui.SetupList.Children.Clear(); $script:setupBoxes = @{}
    $cfg = Get-Config
    $ui.BtnSetupCancel.Visibility = $(if ($cfg) { 'Visible' } else { 'Collapsed' })
    $prev = @{}; if ($cfg) { foreach ($k in @($cfg.keep)) { $prev[$k.ToLower()] = $true } }
    Set-Status 'Scanning running apps...'
    $scan = Get-Scan
    $cands = Get-Candidates $scan

    [void]$ui.SetupList.Children.Add((New-Header 'ALWAYS KEPT'))
    foreach ($a in $AlwaysKeep) {
        $p = ($scan | Where-Object { $_.Name -like "$a*" -and $_.Path } | Select-Object -First 1).Path
        $cb = New-Object System.Windows.Controls.CheckBox; $cb.Content = 'Keep open'; $cb.IsChecked = $true; $cb.IsEnabled = $false
        [void]$ui.SetupList.Children.Add((New-Row $a $(if ($p) { 'running' } else { 'not running' }) $p $cb))
    }
    [void]$ui.SetupList.Children.Add((New-Note 'Also always kept: Windows, drivers, NVIDIA, FanControl, Razer, Logitech, Gigabyte RGB, game launchers, anti-cheat, Segra, Medal, Malwarebytes, Defender, running games, PC Manager.'))

    [void]$ui.SetupList.Children.Add((New-Header 'RUNNING NOW'))
    $runningNames = @{}
    $list = @($cands | Where-Object { -not (Test-AlwaysKeep $_.Name) })
    if (-not $list.Count) { [void]$ui.SetupList.Children.Add((New-Note 'Nothing else is running right now.')) }
    foreach ($g in $list) {
        $runningNames[$g.Name.ToLower()] = $true
        $cb = New-Object System.Windows.Controls.CheckBox; $cb.Content = 'Keep open'; $cb.IsChecked = $prev.ContainsKey($g.Name.ToLower())
        $script:setupBoxes[$g.Name] = $cb
        $sub = "$($g.Name).exe" + $(if ($g.Kind -eq 'background') { '  -  background' } else { '' })
        [void]$ui.SetupList.Children.Add((New-Row $g.Friendly $sub $g.Path $cb))
    }

    [void]$ui.SetupList.Children.Add((New-Header 'NOT RUNNING - DECIDE AHEAD'))
    foreach ($k in $CommonApps.Keys) {
        if ($runningNames.ContainsKey($k.ToLower())) { continue }
        $cb = New-Object System.Windows.Controls.CheckBox; $cb.Content = 'Keep open'; $cb.IsChecked = $prev.ContainsKey($k.ToLower())
        $script:setupBoxes[$k] = $cb
        [void]$ui.SetupList.Children.Add((New-Row $CommonApps[$k] "$k.exe" $null $cb '#B4C0D0'))
    }
    # keep entries from an older config that are in neither list
    foreach ($k in $prev.Keys) {
        if ($script:setupBoxes.Keys | Where-Object { $_.ToLower() -eq $k }) { continue }
        $cb = New-Object System.Windows.Controls.CheckBox; $cb.Content = 'Keep open'; $cb.IsChecked = $true
        $script:setupBoxes[$k] = $cb
        [void]$ui.SetupList.Children.Add((New-Row $k "$k.exe" $null $cb '#B4C0D0'))
    }
    try { $ui.SetupList.Parent.ScrollToHome() } catch {}
    Set-Status ''
}

$ui.BtnSetupSave.Add_Click({
    $keep = @($AlwaysKeep) + @($script:setupBoxes.Keys | Where-Object { $script:setupBoxes[$_].IsChecked })
    $cfg = Get-Config
    $asked = if ($cfg -and $cfg.askedOn) { $cfg.askedOn } else { (Get-Date -Format 'yyyy-MM-dd HH:mm') }
    Save-Config $keep $null $asked
    Write-Log ("keep list saved: " + ($keep -join ', '))
    Show-Main
})
$ui.BtnSetupCancel.Add_Click({ Show-Main })

# ---------------------------------------------------------------- main screen
$script:targets = @()
function Update-Meters {
    $v = Get-Vram
    if ($v) {
        $ui.VramText.Text = ("{0:N1} / {1:N0} GB" -f ($v.UsedMB / 1024), ($v.TotalMB / 1024))
        $ui.VramBar.Width = [math]::Max(2, 220 * $v.UsedMB / [math]::Max(1, $v.TotalMB))
    } else { $ui.VramText.Text = 'n/a' }
    $ui.RamText.Text = ("{0:N1} GB" -f ((Get-FreeRamMB) / 1024))
    return $v
}
function Show-Main {
    $ui.SetupPanel.Visibility = 'Collapsed'; $ui.MainPanel.Visibility = 'Visible'; $ui.ModeTag.Text = ''
    $ui.BtnEngage.IsEnabled = $true
    Set-Status 'Scanning...'
    $cfg = Get-Config
    $keep = @($AlwaysKeep); if ($cfg) { $keep += @($cfg.keep) }
    $scan = Get-Scan
    $script:targets = @(Get-Targets $scan $keep)
    [void](Update-Meters)
    $ui.ListTitle.Text = "WILL CLOSE  ($($script:targets.Count))"
    $ui.TargetList.Children.Clear()
    if (-not $script:targets.Count) { [void]$ui.TargetList.Children.Add((New-Note 'Nothing to close. Your PC is already in game shape.')) }
    foreach ($g in $script:targets) {
        $sub = "$($g.Name).exe" + $(if ($g.Kind -eq 'window') { "  -  $($g.Windows.Count) window" + $(if ($g.Windows.Count -ne 1) { 's' } else { '' }) } else { '  -  background' })
        [void]$ui.TargetList.Children.Add((New-Row $g.Friendly $sub $g.Path $null))
    }
    $kept = @(Get-Candidates $scan | Where-Object { $script:targets.Name -notcontains $_.Name } | ForEach-Object Friendly)
    $ui.StatusText.Text = "Keeping: " + ((@('Spotify','Discord') + $kept | Select-Object -Unique) -join ', ')
}
$ui.BtnRefresh.Add_MouseLeftButtonUp({ Show-Main })
$ui.BtnKeep.Add_Click({ Show-Setup })

$ui.BtnEngage.Add_Click({
    $ui.BtnEngage.IsEnabled = $false; $ui.BtnRestore.IsEnabled = $false; $ui.BtnKeep.IsEnabled = $false
    Write-Log ("ENGAGE (window): " + (($script:targets | ForEach-Object Friendly) -join ', '))
    Set-Status 'Measuring...'
    $v0 = Get-Vram; $r0 = Get-FreeRamMB
    Set-Status 'Asking apps to close (up to 5 s)...'
    $res = Invoke-GracefulClose $script:targets { Pump } 5
    Set-Status 'Stopping local AI (ComfyUI, Voice Studio, Ollama models)...'
    $ai = @(); if (-not $NoAI) { Set-AIHold $true; $ai = Stop-AIStack }
    $power = Set-HighPerformance
    Save-LastClosed $res.Closed
    Set-Status 'Letting memory settle...'
    for ($i = 0; $i -lt 10; $i++) { Start-Sleep -Milliseconds 200; Pump }
    $v1 = Update-Meters; $r1 = Get-FreeRamMB

    $ui.ListTitle.Text = 'RESULT'
    $ui.TargetList.Children.Clear()
    $vf = if ($v0 -and $v1) { [math]::Max(0, $v0.UsedMB - $v1.UsedMB) } else { $null }
    $rf = [math]::Max(0, $r1 - $r0)
    $summary = "Freed  {0}  VRAM   |   {1:N1} GB  RAM" -f $(if ($null -ne $vf) { "{0:N1} GB" -f ($vf / 1024) } else { 'n/a' }), ($rf / 1024)
    $s = New-Object System.Windows.Controls.TextBlock; $s.Text = $summary; $s.FontSize = 14; $s.FontWeight = 'SemiBold'; $s.Foreground = (Brush '#6CC4FF'); $s.Margin = '0,6,0,6'; [System.Windows.Documents.Typography]::SetNumeralAlignment($s, 'Tabular')
    [void]$ui.TargetList.Children.Add($s)
    if ($res.Closed.Count) { [void]$ui.TargetList.Children.Add((New-Header "CLOSED  ($($res.Closed.Count))" '#22C55E')) }
    foreach ($g in $res.Closed) { [void]$ui.TargetList.Children.Add((New-Row $g.Friendly "$($g.Name).exe" $g.Path $null '#8B98AB')) }
    if ($res.Still.Count) {
        [void]$ui.TargetList.Children.Add((New-Header "STILL RUNNING  ($($res.Still.Count))  -  save your work, then force close" '#F59E0B'))
        foreach ($g in $res.Still) {
            $b = New-Object System.Windows.Controls.Button; $b.Content = 'Force close'; $b.Style = $win.FindResource('Btn'); $b.Padding = '10,3'; $b.FontSize = 11
            $b.BorderBrush = (Brush '#232B38'); $b.Foreground = (Brush '#F59E0B'); $b.Tag = $g
            if ($g.Name -eq 'msedge') { $b.Content = 'Close in Edge'; $b.IsEnabled = $false }
            $b.Add_Click({
                param($sender, $e)
                $grp = $sender.Tag
                if (Invoke-ForceClose $grp) {
                    $sender.Content = 'Closed'; $sender.IsEnabled = $false
                    $cfg = Get-Config; $lc = @(); if ($cfg -and $cfg.lastClosed) { $lc = @($cfg.lastClosed) }
                    if ($grp.Path) { $lc += [ordered]@{ name = $grp.Name; friendly = $grp.Friendly; path = $grp.Path } }
                    Save-Config $null $lc $null
                    [void](Update-Meters)
                } else { $sender.Content = 'Access denied'; $sender.Foreground = (Brush '#F87171') }
            })
            [void]$ui.TargetList.Children.Add((New-Row $g.Friendly "$($g.Name).exe  -  did not close on its own" $g.Path $b))
        }
    }
    [void]$ui.TargetList.Children.Add((New-Header 'POWER PLAN')); [void]$ui.TargetList.Children.Add((New-Note $power))
    if ($ai.Count) { [void]$ui.TargetList.Children.Add((New-Header 'LOCAL AI' '#8B98AB')); foreach ($a in $ai) { [void]$ui.TargetList.Children.Add((New-Note $a)) } }
    $ui.BtnRestore.IsEnabled = $true; $ui.BtnKeep.IsEnabled = $true
    $ui.ModeTag.Text = 'ENGAGED'; $ui.ModeTag.Foreground = (Brush '#6CC4FF')
    $ui.StatusText.Text = 'Game Mode engaged. Have a good session.'
    Write-Log ("ENGAGE done: closed={0}; still={1}; vramFreed={2}MB ramFreed={3}MB" -f (($res.Closed | ForEach-Object Friendly) -join ', '), (($res.Still | ForEach-Object Friendly) -join ', '), $vf, $rf)
})

$ui.BtnRestore.Add_Click({
    Set-Status 'Reopening apps...'
    $r = Invoke-RestoreApps
    $ui.ModeTag.Text = ''
    Show-Main
    $ui.StatusText.Text = $(if ($r.Count) { 'Reopened: ' + ($r -join ', ') } else { 'Nothing to reopen from the last run.' })
})

$ui.BtnClose.Add_Click({ $win.Close() })
$ui.TitleBar.Add_MouseLeftButtonDown({ try { $win.DragMove() } catch {} })
$win.Add_KeyDown({ param($s, $e) if ($e.Key -eq 'Escape') { $win.Close() } })
$win.Add_ContentRendered({ try { $win.Topmost = $true; [void]$win.Activate(); $win.Topmost = $false } catch {}; if (Get-Config) { Show-Main } else { Show-Setup }; if (Test-Path -LiteralPath $AIHoldFlag) { $ui.ModeTag.Text = 'ENGAGED'; $ui.ModeTag.Foreground = (Brush '#6CC4FF'); $ui.StatusText.Text = 'Game Mode is on. AI stays off until you press Restore.' } })

Write-Log 'window opened'
[void]$win.ShowDialog()
