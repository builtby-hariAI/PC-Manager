# IntegrityCommon.ps1 - shared helpers for the PC Manager integrity tools.
# Dot-source only:  . (Join-Path $PSScriptRoot 'IntegrityCommon.ps1')
# Works in Windows PowerShell 5.1 and PowerShell 7. No network, no AI, no admin needed.

Set-StrictMode -Off

$script:HGCodeExt  = @('.ps1', '.psm1', '.vbs', '.cmd', '.bat', '.cs', '.dll', '.html', '.htm', '.js', '.css', '.py')
# file names that are user data or logs, never treated as code even if the extension matched
$script:HGDataNames = @('token.dat', 'keys.json', 'settings.json', 'live.json', 'config.json', 'records.json', 'sessions.json',
                        'state.json', 'widget.json', 'results.json', 'index.json', 'setup-result.json', 'last-result.json')
# folder names (anywhere under app\) that hold data, logs or integrity copies
$script:HGSkipDirs = @('history', 'crashes', 'logs', 'blackbox', 'archive', 'snapshot', 'backups', 'replaced', 'scratch')

# ------------------------------------------------------------------ paths
function Get-HGIntegrityPaths {
    param([string]$AppRoot, [string]$GameModeDir, [string]$ProgramFilesDir, [string]$IntegrityDir)
    $here = $PSScriptRoot
    if (-not $AppRoot)         { $AppRoot = Split-Path (Split-Path $here -Parent) -Parent }            # ...\Start Here
    if (-not $GameModeDir)     { $GameModeDir = Join-Path (Split-Path $AppRoot -Parent) 'Game Mode' }  # ...\Developer\Game Mode
    if (-not $ProgramFilesDir) { $ProgramFilesDir = Join-Path $env:ProgramFiles 'PCManager\telemetry' }
    if (-not $IntegrityDir)    { $IntegrityDir = $here }
    [ordered]@{
        AppRoot         = $AppRoot.TrimEnd('\')
        AppDir          = (Join-Path $AppRoot 'app')
        GameModeDir     = $GameModeDir.TrimEnd('\')
        ProgramFilesDir = $ProgramFilesDir.TrimEnd('\')
        IntegrityDir    = $IntegrityDir.TrimEnd('\')
        SnapshotDir     = (Join-Path $IntegrityDir 'snapshot')
        BackupDir       = (Join-Path $IntegrityDir 'backups')
        ReplacedDir     = (Join-Path $IntegrityDir 'replaced')
        ManifestPath    = (Join-Path $IntegrityDir 'manifest.json')
        ResultPath      = (Join-Path $IntegrityDir 'last-result.json')
    }
}

function Get-HGGroupRoot($P, [string]$Group) {
    switch ($Group) {
        'app'          { return $P.AppRoot }
        'gamemode'     { return $P.GameModeDir }
        'programfiles' { return $P.ProgramFilesDir }
    }
    return $null
}

function Test-HGIsAdmin {
    try {
        $id = [Security.Principal.WindowsIdentity]::GetCurrent()
        return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    } catch { return $false }
}

function Get-HGStamp { (Get-Date).ToString('yyyyMMdd-HHmmss') }

# ------------------------------------------------------------------ code file list
function Test-HGIsCodeFile([IO.FileInfo]$F, [string]$RelFromApp) {
    $ext = $F.Extension.ToLowerInvariant()
    if ($script:HGCodeExt -notcontains $ext) { return $false }
    if ($script:HGDataNames -contains $F.Name.ToLowerInvariant()) { return $false }
    if ($F.Name -like 'elevated-*.ps1') { return $false }        # throw-away scripts the server writes for UAC actions
    if ($RelFromApp) {
        foreach ($seg in ($RelFromApp -split '\\' | Select-Object -SkipLast 1)) {
            if ($script:HGSkipDirs -contains $seg.ToLowerInvariant()) { return $false }
        }
    }
    return $true
}

# Returns objects: group, rel, full, admin
function Get-HGCodeFiles($P) {
    $out = New-Object System.Collections.Generic.List[object]
    # app group: index.html + code under app\
    $idx = Join-Path $P.AppRoot 'index.html'
    if (Test-Path -LiteralPath $idx -PathType Leaf) { $out.Add([pscustomobject]@{ group = 'app'; rel = 'index.html'; full = $idx; admin = $false }) }
    if (Test-Path -LiteralPath $P.AppDir) {
        Get-ChildItem -LiteralPath $P.AppDir -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object {
            $relApp = $_.FullName.Substring($P.AppDir.Length + 1)
            if (Test-HGIsCodeFile $_ $relApp) {
                $out.Add([pscustomobject]@{ group = 'app'; rel = ('app\' + $relApp); full = $_.FullName; admin = $false })
            }
        }
    }
    # Game Mode
    foreach ($n in 'GameMode.ps1', 'Game Mode.vbs') {
        $f = Join-Path $P.GameModeDir $n
        if (Test-Path -LiteralPath $f -PathType Leaf) { $out.Add([pscustomobject]@{ group = 'gamemode'; rel = $n; full = $f; admin = $false }) }
    }
    # installed telemetry (read-only for us, admin to fix)
    if ($P.ProgramFilesDir -and (Test-Path -LiteralPath $P.ProgramFilesDir)) {
        Get-ChildItem -LiteralPath $P.ProgramFilesDir -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object {
            $rel = $_.FullName.Substring($P.ProgramFilesDir.Length + 1)
            if (Test-HGIsCodeFile $_ $rel) { $out.Add([pscustomobject]@{ group = 'programfiles'; rel = $rel; full = $_.FullName; admin = $true }) }
        }
    }
    return $out
}

function Get-HGHash([string]$Path) {
    try { return (Get-FileHash -LiteralPath $Path -Algorithm SHA256 -ErrorAction Stop).Hash } catch { return $null }
}

# ------------------------------------------------------------------ health checks (catch damage, not edits)
function Get-HGParseErrorCount([string]$Path) {
    $t = $null; $e = $null
    try { [void][System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$t, [ref]$e); return @($e).Count } catch { return 999 }
}

# Returns @{ ok; reason }. $Reference (optional) = known good copy, used so a syntax that this engine
# cannot read (PowerShell 7 only code checked by 5.1) is not mistaken for damage.
function Test-HGFileHealth([string]$Path, [string]$Reference) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return @{ ok = $false; reason = 'missing' } }
    try {
        $len = (Get-Item -LiteralPath $Path -Force).Length
        if ($len -eq 0) { return @{ ok = $false; reason = 'empty file' } }
        $ext = [IO.Path]::GetExtension($Path).ToLowerInvariant()
        if ($ext -eq '.dll') {
            $fs = [IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')
            try {
                $b = New-Object byte[] 4096; $n = $fs.Read($b, 0, 4096)
            } finally { $fs.Dispose() }
            if ($n -lt 64 -or $b[0] -ne 0x4D -or $b[1] -ne 0x5A) { return @{ ok = $false; reason = 'not a valid program library (bad header)' } }
            $pe = [BitConverter]::ToInt32($b, 0x3C)
            if ($pe -lt 0 -or ($pe + 4) -gt $n -or $b[$pe] -ne 0x50 -or $b[$pe + 1] -ne 0x45 -or $b[$pe + 2] -ne 0 -or $b[$pe + 3] -ne 0) {
                return @{ ok = $false; reason = 'not a valid program library (bad PE header)' }
            }
            return @{ ok = $true; reason = '' }
        }
        $bytes = [IO.File]::ReadAllBytes($Path)
        $utf16 = ($bytes.Length -ge 2) -and (($bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) -or ($bytes[0] -eq 0xFE -and $bytes[1] -eq 0xFF))
        if (-not $utf16 -and ([Array]::IndexOf($bytes, [byte]0) -ge 0)) { return @{ ok = $false; reason = 'contains zero bytes (damaged or half-written)' } }
        if ($ext -eq '.html' -or $ext -eq '.htm') {
            $tailLen = [Math]::Min(4096, $bytes.Length)
            $tail = [Text.Encoding]::UTF8.GetString($bytes, $bytes.Length - $tailLen, $tailLen)
            if ($tail -notmatch '(?i)</html>') { return @{ ok = $false; reason = 'page is cut off (no closing html tag)' } }
        }
        if ($ext -eq '.ps1' -or $ext -eq '.psm1') {
            $errs = Get-HGParseErrorCount $Path
            if ($errs -gt 0) {
                $refErrs = 0
                if ($Reference -and (Test-Path -LiteralPath $Reference -PathType Leaf)) { $refErrs = Get-HGParseErrorCount $Reference }
                elseif (-not $Reference) { return @{ ok = $true; reason = ''; warn = "$errs syntax warning(s) in this PowerShell version" } }
                if ($errs -gt $refErrs) { return @{ ok = $false; reason = "PowerShell syntax errors ($errs)" } }
            }
        }
        return @{ ok = $true; reason = '' }
    } catch {
        return @{ ok = $false; reason = ('cannot be read: ' + $_.Exception.Message) }
    }
}

# ------------------------------------------------------------------ JSON validation
# Lenient on purpose: anything a normal JSON reader accepts is "good", so user data is never reset by mistake.
function Test-HGJsonFile([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return @{ ok = $false; missing = $true; reason = 'missing' } }
    try { $bytes = [IO.File]::ReadAllBytes($Path) } catch { return @{ ok = $false; missing = $false; reason = ('cannot be read: ' + $_.Exception.Message) } }
    return (Test-HGJsonBytes $bytes)
}

function Test-HGJsonBytes([byte[]]$Bytes) {
    if ($null -eq $Bytes -or $Bytes.Length -eq 0) { return @{ ok = $false; missing = $false; reason = 'empty file' } }
    $start = 0
    if ($Bytes.Length -ge 3 -and $Bytes[0] -eq 0xEF -and $Bytes[1] -eq 0xBB -and $Bytes[2] -eq 0xBF) { $start = 3 }
    $text = $null
    if ($Bytes.Length -ge 2 -and $Bytes[0] -eq 0xFF -and $Bytes[1] -eq 0xFE) { $text = [Text.Encoding]::Unicode.GetString($Bytes, 2, $Bytes.Length - 2) }
    else {
        if ([Array]::IndexOf($Bytes, [byte]0) -ge 0) { return @{ ok = $false; missing = $false; reason = 'contains zero bytes (half-written)' } }
        $text = [Text.Encoding]::UTF8.GetString($Bytes, $start, $Bytes.Length - $start)
    }
    $t = $text.Trim()
    if (-not $t) { return @{ ok = $false; missing = $false; reason = 'empty file' } }
    if ($t[0] -ne '{' -and $t[0] -ne '[') { return @{ ok = $false; missing = $false; reason = 'not a JSON object or list' } }
    try {
        if ($PSVersionTable.PSVersion.Major -ge 6) {
            $o = New-Object System.Text.Json.JsonDocumentOptions
            $o.AllowTrailingCommas = $true; $o.CommentHandling = [System.Text.Json.JsonCommentHandling]::Skip
            $d = [System.Text.Json.JsonDocument]::Parse($t, $o); $d.Dispose()
        } else {
            Add-Type -AssemblyName System.Web.Extensions -ErrorAction Stop
            $js = New-Object System.Web.Script.Serialization.JavaScriptSerializer
            $js.MaxJsonLength = [int]::MaxValue; $js.RecursionLimit = 1000
            [void]$js.DeserializeObject($t)
        }
        return @{ ok = $true; missing = $false; reason = '' }
    } catch {
        $m = $_.Exception.Message; if ($_.Exception.InnerException) { $m = $_.Exception.InnerException.Message }
        $m = ($m -replace '\s+', ' ').Trim()
        $cut = $m.IndexOf(': {'); if ($cut -lt 0) { $cut = $m.IndexOf(': [') }
        if ($cut -gt 0) { $m = $m.Substring(0, $cut) }          # drop the echoed file content
        if ($m.Length -gt 120) { $m = $m.Substring(0, 120) }
        return @{ ok = $false; missing = $false; reason = ('does not parse: ' + $m) }
    }
}

# ------------------------------------------------------------------ user data registry
# default = JSON text written when the file is broken and has no good .bak; $null = move aside and let the app start fresh
function Get-HGDataFiles($P) {
    $now = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
    $t = Join-Path $P.AppDir 'telemetry'
    $settings = '{"appName":"PC Manager","iconId":"star","theme":"dark","accent":"#38d0ff","historyDays":90,"alerts":{"enabled":true,"gpuTempC":84,"cpuTempC":86,"diskFreePct":10},"widget":{"enabled":false},"ui":{}}'
    $records = '{"since":"' + $now + '","updated":"' + $now + '","maxCpuTemp":{"value":null,"date":null},"maxGpuTemp":{"value":null,"date":null},"maxGpuPower":{"value":null,"date":null},"totalUptimeHours":{"value":0.0,"date":"' + $now + '"},"totalGamingHours":{"value":0.0,"date":"' + $now + '"},"longestSession":{"value":null,"date":null,"game":null,"gameTitle":null},"mostPlayedGame":{"value":null,"date":null,"hours":null,"gameTitle":null},"games":{}}'
    @(
        [pscustomobject]@{ id = 'app-settings';    zip = 'app\settings.json';             path = (Join-Path $P.AppDir 'settings.json');        default = $settings;                        note = 'app settings back to defaults' }
        [pscustomobject]@{ id = 'tele-settings';   zip = 'telemetry\settings.json';       path = (Join-Path $t 'settings.json');               default = '{"historyDays":90,"alerts":{"enabled":true}}'; note = 'sensor settings back to defaults' }
        [pscustomobject]@{ id = 'records';         zip = 'telemetry\records.json';        path = (Join-Path $t 'records.json');                default = $records;                         note = 'records start empty' }
        [pscustomobject]@{ id = 'sessions';        zip = 'telemetry\sessions.json';       path = (Join-Path $t 'sessions.json');               default = '[]';                             note = 'game session list starts empty' }
        [pscustomobject]@{ id = 'crash-index';     zip = 'telemetry\crashes\index.json';  path = (Join-Path $t 'crashes\index.json');          default = '[]';                             note = 'crash list starts empty (crash files stay on disk)' }
        [pscustomobject]@{ id = 'state';           zip = $null;                           path = (Join-Path $t 'state.json');                  default = '{}';                             note = 'collector rebuilds its state' }
        [pscustomobject]@{ id = 'gamemode-config'; zip = 'GameMode\config.json';          path = (Join-Path $P.GameModeDir 'config.json');     default = $null;                            note = 'Game Mode will show its setup screen again' }
        [pscustomobject]@{ id = 'widget';          zip = $null;                           path = (Join-Path $P.AppDir 'widget\widget.json');   default = '{}';                             note = 'widget goes back to its default corner' }
        [pscustomobject]@{ id = 'bench-results';   zip = $null;                           path = (Join-Path $P.AppDir 'bench\results.json');   default = '[]';                             note = 'benchmark history starts empty' }
        [pscustomobject]@{ id = 'phone-keys';      zip = $null;                           path = (Join-Path $P.AppDir 'phone\keys.json');      default = '{ "keys": [], "pairing": [] }';  note = 'phone must be paired again' }
    )
}

# ------------------------------------------------------------------ safe writes
# Write to <path>.integrity-tmp with write-through, then swap it in. A power cut leaves either the old or the new file.
function Write-HGFileAtomic([string]$Path, [byte[]]$Bytes) {
    $dir = Split-Path $Path -Parent
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $tmp = $Path + '.integrity-tmp'
    $fs = New-Object IO.FileStream($tmp, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None, 65536, [IO.FileOptions]::WriteThrough)
    try { $fs.Write($Bytes, 0, $Bytes.Length); $fs.Flush($true) } finally { $fs.Dispose() }
    $last = $null
    for ($i = 0; $i -lt 6; $i++) {
        try {
            if (Test-Path -LiteralPath $Path) { [IO.File]::Replace($tmp, $Path, [NullString]::Value, $true) } else { [IO.File]::Move($tmp, $Path) }
            return
        } catch { $last = $_; Start-Sleep -Milliseconds 60 }
    }
    try { Copy-Item -LiteralPath $tmp -Destination $Path -Force -ErrorAction Stop; Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue; return } catch { $last = $_ }
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    throw $last
}

function Write-HGTextAtomic([string]$Path, [string]$Text) {
    Write-HGFileAtomic $Path ((New-Object Text.UTF8Encoding($false)).GetBytes($Text))
}

# Copy a file into place safely. If the target is locked (a loaded DLL), rename it aside first; Windows allows that.
function Copy-HGFileAtomic([string]$Source, [string]$Dest) {
    $bytes = [IO.File]::ReadAllBytes($Source)
    try { Write-HGFileAtomic $Dest $bytes }
    catch {
        if (-not (Test-Path -LiteralPath $Dest)) { throw }
        $aside = $Dest + '.integrity-old-' + (Get-HGStamp)
        [IO.File]::Move($Dest, $aside)
        try { Write-HGFileAtomic $Dest $bytes } catch { [IO.File]::Move($aside, $Dest); throw }
    }
    try { (Get-Item -LiteralPath $Dest -Force).LastWriteTimeUtc = (Get-Item -LiteralPath $Source -Force).LastWriteTimeUtc } catch { }
}

# send a file to the Recycle Bin (never a permanent delete); falls back to nothing if the Bin is unavailable
function Remove-HGToBin([string]$Path) {
    try {
        Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction Stop
        if (Test-Path -LiteralPath $Path) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($Path, 'OnlyErrorDialogs', 'SendToRecycleBin') }
    } catch { }
}

# keep only the newest $Keep files matching "<leaf><suffix>*"
function Limit-HGSiblings([string]$Path, [string]$Suffix, [int]$Keep) {
    $dir = Split-Path $Path -Parent; $leaf = Split-Path $Path -Leaf
    if (-not (Test-Path -LiteralPath $dir)) { return }
    Get-ChildItem -LiteralPath $dir -File -Force -Filter ($leaf + $Suffix + '*') -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTimeUtc -Descending | Select-Object -Skip $Keep |
        ForEach-Object { Remove-HGToBin $_.FullName }
}

# ------------------------------------------------------------------ one run at a time
function Enter-HGIntegrityLock([int]$TimeoutMs = 60000) {
    $m = New-Object System.Threading.Mutex($false, 'Local\PCManager.Integrity')
    $got = $false
    try { $got = $m.WaitOne($TimeoutMs) } catch [System.Threading.AbandonedMutexException] { $got = $true }
    if (-not $got) { $m.Dispose(); return $null }
    return $m
}
function Exit-HGIntegrityLock($M) { if ($M) { try { $M.ReleaseMutex() } catch { }; $M.Dispose() } }

function ConvertTo-HGJson($Obj) { ConvertTo-Json -InputObject $Obj -Depth 8 }
