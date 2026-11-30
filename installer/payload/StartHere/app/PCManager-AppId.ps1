<#
  PC Manager: give the Edge --app window its own taskbar identity and icon (instead of Edge's).
    -Mode Window  (Start-PCManager.vbs / first open, hidden): make sure the .ico, shortcut AUMID and registry are
                  in place, wait up to -WaitSec for the app window, set AUMID PCManager.App + relaunch command /
                  icon / name on it (SHGetPropertyStoreForWindow) and WM_SETICON; then stays (hidden, single
                  instance) while an app window is open, re-applying if Edge resets it and following the icon
                  picker / rename live; exits -WatchSec after the last app window closes.
    -Mode Apply   (server set-icon / rename-app): rebuild the .ico (from -IconFile/-IconIndex or -SourcePng),
                  update the desktop + Start Menu shortcuts (icon + AUMID), HKCU AppUserModelId\PCManager.App
                  (DisplayName, IconUri) and the property store of any open app window, live (the watcher swaps
                  the WM_SETICON icons within 3 s; the server starts one if none is running).
    -Mode Verify  prints JSON: shortcut AUMID/icon, registry, open app windows' property store + WM_GETICON.
  Official shell APIs only (see HGAppId.cs). No windows are opened.
#>
param(
    [ValidateSet('Window', 'Apply', 'Verify')][string]$Mode = 'Window',
    [string]$IconId, [string]$IconFile, [int]$IconIndex = 0, [string]$SourcePng, [string]$AppName,
    [int]$WaitSec = 20, [int]$WatchSec = 10, [string]$OutFile
)
$ErrorActionPreference = 'Stop'
$AppDir = $PSScriptRoot
$IconsDir = Join-Path $AppDir 'icons'
$Aumid = 'PCManager.App'
$Vbs = Join-Path $AppDir 'Start-PCManager.vbs'
$WScript = Join-Path $env:WINDIR 'System32\wscript.exe'
$RelaunchCmd = '"' + $WScript + '" "' + $Vbs + '"'
$RegKey = 'HKCU:\Software\Classes\AppUserModelId\' + $Aumid
$Log = Join-Path $IconsDir 'appid.log'
if (-not (Test-Path -LiteralPath $IconsDir)) { New-Item -ItemType Directory -Path $IconsDir -Force | Out-Null }

function Write-Log([string]$m) {
    try {
        $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + " [$Mode] $m"
        $old = @(); if (Test-Path -LiteralPath $Log) { $old = @(Get-Content -LiteralPath $Log -Tail 300) }
        Set-Content -LiteralPath $Log -Value ($old + $line) -Encoding UTF8
    } catch { }
}

# ---- native helper (compiled once to HGAppId.dll, rebuilt when the .cs is newer)
$cs = Join-Path $AppDir 'HGAppId.cs'; $dll = Join-Path $AppDir 'HGAppId.dll'
if (-not ('HGAppId' -as [type])) {
    if (-not (Test-Path -LiteralPath $dll) -or (Get-Item -LiteralPath $dll).LastWriteTimeUtc -lt (Get-Item -LiteralPath $cs).LastWriteTimeUtc) {
        $tmp = Join-Path $env:TEMP "HGAppId-$PID.dll"
        Add-Type -Path $cs -ReferencedAssemblies System.Drawing -OutputAssembly $tmp -OutputType Library
        try { Copy-Item -LiteralPath $tmp -Destination $dll -Force } catch { }
        Add-Type -Path $tmp
    } else { Add-Type -Path $dll }
}

function Get-Settings {
    $s = $null; try { $s = Get-Content -LiteralPath (Join-Path $AppDir 'settings.json') -Raw | ConvertFrom-Json } catch { }
    $n = "PC Manager"; $i = 'star'
    if ($s -and $s.appName) { $n = [string]$s.appName }; if ($s -and $s.iconId) { $i = [string]$s.iconId }
    @{ appName = $n; iconId = $i }
}
$st = Get-Settings
if (-not $AppName) { $AppName = $st.appName }
if (-not $IconId) { $IconId = $st.iconId }
$IconId = ($IconId -replace '[^A-Za-z0-9_-]', '')
if (-not $IconId) { $IconId = 'custom' }
$Ico = Join-Path $IconsDir "PCManager-$IconId.ico"

function Test-OurLink([string]$p) {
    try { $r = [HGAppId]::ReadLink($p); return ($r -like '*Start-PCManager.vbs*') } catch { return $false }
}
function Get-DesktopLinks {
    $d = [Environment]::GetFolderPath('Desktop')
    @(Get-ChildItem -LiteralPath $d -Filter *.lnk -ErrorAction SilentlyContinue | Where-Object { Test-OurLink $_.FullName } | ForEach-Object FullName)
}
function Get-StartMenuDir { Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Microsoft\Windows\Start Menu\Programs' }
function Get-StartLinks { @(Get-ChildItem -LiteralPath (Get-StartMenuDir) -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | Where-Object { Test-OurLink $_.FullName } | ForEach-Object FullName) }

function Update-Ico([switch]$Force) {
    if (-not $Force -and (Test-Path -LiteralPath $Ico)) { return }
    if ($IconFile -and (Test-Path -LiteralPath $IconFile) -and ((Resolve-Path -LiteralPath $IconFile).Path -ieq $Ico)) { return }   # the icon is already this .ico (gift / taskmgr)
    if ($SourcePng -and (Test-Path -LiteralPath $SourcePng)) { [void][HGAppId]::IcoFromPng($SourcePng, $Ico) }
    elseif ($IconFile) { [void][HGAppId]::IcoFromResource($IconFile, $IconIndex, $Ico) }
    else {
        # no source given: take the icon the desktop shortcut currently shows (a dll resource before the first Apply)
        $src = $null
        foreach ($l in Get-DesktopLinks) { $parts = ([HGAppId]::ReadLink($l)).Split('|'); if ($parts.Count -ge 2) { $src = $parts[1] }; break }
        if ($src -and $src -match '^(.*\.ico),-?\d+$' -and (Test-Path -LiteralPath $Matches[1])) { Copy-Item -LiteralPath $Matches[1] -Destination $Ico -Force }
        elseif ($src -and $src -match '^(.*),(-?\d+)$' -and $Matches[1] -and (Test-Path -LiteralPath $Matches[1])) {
            [void][HGAppId]::IcoFromResource($Matches[1], [int]$Matches[2], $Ico)
        } else { [void][HGAppId]::IcoFromResource((Join-Path $env:WINDIR 'System32\imageres.dll'), 204, $Ico) }
    }
    Write-Log "ico written: $Ico ($([HGAppId]::IcoSizes($Ico)))"
}

function Update-Links([switch]$Force) {
    $n = 0
    foreach ($l in Get-DesktopLinks) {
        $cur = [HGAppId]::ReadLink($l)
        if ($Force -or -not $cur.StartsWith("$Aumid|$Ico,0|")) { [HGAppId]::SetLinkAppId($l, $Aumid, $Ico, 0); $n++; Write-Log "shortcut updated: $l" }
    }
    # Start Menu copy: the shell maps the window's AUMID to this shortcut (taskbar, pins, Start search)
    $sm = Get-StartMenuDir
    $links = Get-StartLinks
    if (-not $links) {
        $p = Join-Path $sm "$AppName.lnk"
        [HGAppId]::CreateLink($p, $WScript, '"' + $Vbs + '"', $AppDir, $AppName, $Ico, 0, $Aumid); $n++
        Write-Log "start menu shortcut created: $p"
    } else {
        foreach ($l in $links) {
            $want = Join-Path (Split-Path $l) "$AppName.lnk"
            if ($l -ne $want -and -not (Test-Path -LiteralPath $want)) { Rename-Item -LiteralPath $l -NewName "$AppName.lnk"; Write-Log "start menu shortcut renamed: $l -> $want"; $l = $want }
            $cur = [HGAppId]::ReadLink($l)
            if ($Force -or -not $cur.StartsWith("$Aumid|$Ico,0|")) { [HGAppId]::SetLinkAppId($l, $Aumid, $Ico, 0); $n++; Write-Log "start menu shortcut updated: $l" }
        }
    }
    $n
}

function Update-Registry {
    if (-not (Test-Path -LiteralPath $RegKey)) { New-Item -Path $RegKey -Force | Out-Null }
    $p = Get-ItemProperty -LiteralPath $RegKey -ErrorAction SilentlyContinue
    if (-not $p -or $p.DisplayName -ne $AppName -or $p.IconUri -ne $Ico) {
        Set-ItemProperty -LiteralPath $RegKey -Name DisplayName -Value $AppName
        Set-ItemProperty -LiteralPath $RegKey -Name IconUri -Value $Ico
        Write-Log "registry: DisplayName='$AppName' IconUri='$Ico'"
    }
}

function Get-Titles { @($AppName, "PC Manager") | Select-Object -Unique }
function Update-Windows([switch]$Force, [switch]$SetIcons) {
    $n = 0
    foreach ($h in [HGAppId]::FindAppWindows([string[]](Get-Titles), $Aumid)) {
        $need = $Force
        if (-not $need) { $r = ([HGAppId]::ReadWindow($h)).Split('|'); $need = ($r[0] -ne $Aumid -or $r[1] -ne "$Ico,0" -or $r[3] -ne $AppName) }
        if ($need) { [HGAppId]::ApplyWindow($h, $Aumid, $Ico, $RelaunchCmd, $AppName); $n++; Write-Log ("window 0x{0:X} set: {1}" -f [int64]$h, [HGAppId]::ReadWindow($h)) }
        # WM_SETICON only from the long-lived watcher (an HICON dies with the process that loaded it)
        if ($SetIcons -and [HGAppId]::SetWindowIcon($h, $Ico)) { Write-Log ("window 0x{0:X} WM_SETICON {1}" -f [int64]$h, $Ico) }
    }
    $n
}

function Get-Report {
    $links = @(); foreach ($l in @(Get-DesktopLinks) + @(Get-StartLinks)) { $r = ([HGAppId]::ReadLink($l)).Split('|'); $links += [ordered]@{ path = $l; aumid = $r[0]; icon = $r[1]; target = $r[2] } }
    $reg = $null; try { $p = Get-ItemProperty -LiteralPath $RegKey -ErrorAction Stop; $reg = [ordered]@{ DisplayName = $p.DisplayName; IconUri = $p.IconUri } } catch { }
    $wins = @(); foreach ($h in [HGAppId]::FindAppWindows([string[]](Get-Titles), $Aumid)) {
        $r = ([HGAppId]::ReadWindow($h)).Split('|')
        $wins += [ordered]@{ hwnd = ('0x{0:X}' -f [int64]$h); aumid = $r[0]; relaunchIcon = $r[1]; relaunchCommand = $r[2]; relaunchName = $r[3]; wmIconBig = $r[4]; wmIconSmall = $r[5]; wmIconsAlive = ([HGAppId]::IconValid([IntPtr][Convert]::ToInt64($r[4].Substring(2), 16)) -and [HGAppId]::IconValid([IntPtr][Convert]::ToInt64($r[5].Substring(2), 16))); title = $r[6] }
    }
    [ordered]@{ ok = $true; aumid = $Aumid; appName = $AppName; iconId = $IconId; ico = $Ico; icoExists = (Test-Path -LiteralPath $Ico); icoSizes = $(if (Test-Path -LiteralPath $Ico) { [HGAppId]::IcoSizes($Ico) } else { $null }); links = $links; registry = $reg; windows = $wins }
}

try {
    switch ($Mode) {
        'Apply' {
            Update-Ico -Force
            $l = Update-Links -Force
            Update-Registry
            $w = Update-Windows -Force
            [HGAppId]::RefreshShell()
            Write-Log "apply done: icon=$IconId name='$AppName' shortcuts=$l windows=$w"
            $rep = Get-Report; $rep.updatedShortcuts = $l; $rep.updatedWindows = $w
            $json = $rep | ConvertTo-Json -Depth 5 -Compress
        }
        'Verify' { $json = Get-Report | ConvertTo-Json -Depth 5 -Compress }
        'Window' {
            # one watcher at a time; it stays while an app window is open because the HICONs it sends die with it
            $mx = New-Object System.Threading.Mutex($false, 'Local\PCManager.AppIdWatch')
            $got = $false; try { $got = $mx.WaitOne(1000 * ($WaitSec + 5)) } catch [System.Threading.AbandonedMutexException] { $got = $true }
            if (-not $got) { $json = '{"ok":true,"watcher":"another watcher is running"}'; break }
            try {
                try { Update-Ico; [void](Update-Links); Update-Registry } catch { Write-Log "ensure: $($_.Exception.Message)" }
                $start = Get-Date; $lastSeen = $null
                while ($true) {
                    # follow the icon picker and rename-app live (Apply writes settings.json and the new .ico first)
                    $s2 = Get-Settings; $AppName = $s2.appName
                    $id2 = ($s2.iconId -replace '[^A-Za-z0-9_-]', ''); $ico2 = Join-Path $IconsDir "PCManager-$id2.ico"
                    if ($id2 -and $ico2 -ne $Ico -and (Test-Path -LiteralPath $ico2)) { $IconId = $id2; $Ico = $ico2; Write-Log "icon now $Ico" }
                    $wins = @(); try { $wins = @([HGAppId]::FindAppWindows([string[]](Get-Titles), $Aumid)) } catch { }
                    if ($wins.Count) {
                        if (-not $lastSeen) { Write-Log "app window found ($($wins.Count))" }
                        $lastSeen = Get-Date
                        try { [void](Update-Windows -SetIcons) } catch { Write-Log "window: $($_.Exception.Message)" }
                    } elseif ($lastSeen) { if (((Get-Date) - $lastSeen).TotalSeconds -ge $WatchSec) { Write-Log 'app window closed; watcher exits'; break } }
                    elseif (((Get-Date) - $start).TotalSeconds -ge $WaitSec) { Write-Log 'no app window appeared'; break }
                    Start-Sleep -Milliseconds $(if ($lastSeen) { 3000 } else { 300 })
                }
                $json = Get-Report | ConvertTo-Json -Depth 5 -Compress
            } finally { try { $mx.ReleaseMutex() } catch { } }
        }
    }
} catch {
    Write-Log "error: $($_.Exception.Message)"
    $json = ([ordered]@{ ok = $false; error = $_.Exception.Message }) | ConvertTo-Json -Compress
    if ($OutFile) { Set-Content -LiteralPath $OutFile -Value $json -Encoding UTF8 }
    Write-Output $json; exit 1
}
if ($OutFile) { Set-Content -LiteralPath $OutFile -Value $json -Encoding UTF8 }
Write-Output $json
