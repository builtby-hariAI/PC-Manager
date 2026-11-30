<#
.SYNOPSIS
    Smoke test: runs Install-PCManager.ps1 -WhatIf against the installer package and proves it exits 0 and installs nothing.

.DESCRIPTION
    Pass 1: the package as it is (config.json unchanged).
    Pass 2: a temp copy of config.json with "mole": true, -SkipAI, and LOCALAPPDATA pointed at an empty temp folder,
            so the Mole plan branch (not "already installed") and the "HariAI ignored" branch are exercised.
    Before and after each pass it fingerprints everything an install would touch on this PC:
      PCManager-* and legacy HarisGift-* scheduled tasks (definition XML), Desktop / Start menu shortcuts, C:\Program Files\PCManager (and \HarisGift),
      the Backups folder list, install/mole logs in the app folder, %LOCALAPPDATA%\Programs\mole-cli,
      %USERPROFILE%\.continue\rules, the user environment (PATH etc.), leftover temp plan/config files.
    Exit 0 = both passes exited 0, printed the dry-run line, and nothing changed. No admin, no popups.
#>
param(
    [string]$Package,   # default: the installer folder of this repo (..\installer)
    [switch]$Quiet,     # do not echo the installer output
    [string]$LiveDev    # optional: another live Developer folder to fingerprint as well (must not change)
)
$ErrorActionPreference = 'Stop'
if (-not $Package) { $Package = Join-Path (Split-Path -Parent $PSScriptRoot) 'installer' }
$ps = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
$inst = Join-Path $Package 'Install-PCManager.ps1'
if (-not (Test-Path -LiteralPath $inst)) { throw "not found: $inst" }
$fail = New-Object System.Collections.Generic.List[string]

function Get-Fingerprint {
    $h = [ordered]@{}
    $h.tasks = @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskName -like 'PCManager*' -or $_.TaskName -like 'HarisGift*' } | ForEach-Object {
        $x = try { Export-ScheduledTask -TaskName $_.TaskName -TaskPath $_.TaskPath } catch { "$($_.State)" }; "$($_.TaskName) " + [BitConverter]::ToString((New-Object Security.Cryptography.SHA1Managed).ComputeHash([Text.Encoding]::UTF8.GetBytes($x))) }) -join "`n"
    $lnkDirs = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('StartMenu'), [Environment]::GetFolderPath('Startup'))
    $h.shortcuts = @($lnkDirs | ForEach-Object { Get-ChildItem -LiteralPath $_ -Filter *.lnk -Recurse -ErrorAction SilentlyContinue } | ForEach-Object { "$($_.FullName)|$($_.Length)|$($_.LastWriteTimeUtc.Ticks)" }) -join "`n"
    $h.programFiles = @(Get-ChildItem -LiteralPath 'C:\Program Files\PCManager', 'C:\Program Files\HarisGift' -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { "$($_.FullName)|$($_.Length)|$($_.LastWriteTimeUtc.Ticks)" }) -join "`n"
    $dev = Join-Path ([Environment]::GetFolderPath('UserProfile')) 'Developer'
    $h.backups = @(Get-ChildItem -LiteralPath (Join-Path $dev 'Developer - Hari\Changelog\Backups') -Directory -ErrorAction SilentlyContinue | ForEach-Object Name) -join ','
    $h.appLogs = @(Get-ChildItem -Path (Join-Path $dev 'Start Here\app') -Filter '*install-*.log' -ErrorAction SilentlyContinue | ForEach-Object Name) -join ','
    $h.appData = @('pc-info.json', 'gift-config.json') | ForEach-Object { $f = Join-Path $dev "Start Here\app\$_"; if (Test-Path -LiteralPath $f) { "$_|$((Get-Item -LiteralPath $f).LastWriteTimeUtc.Ticks)" } }
    $mole = Join-Path $env:LOCALAPPDATA 'Programs\mole-cli'
    $h.mole = $(if (Test-Path -LiteralPath $mole) { "present|" + (Get-Item -LiteralPath $mole).LastWriteTimeUtc.Ticks } else { 'absent' })
    $h.continue = @(Get-ChildItem -LiteralPath (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.continue\rules') -File -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name)|$((Get-FileHash -LiteralPath $_.FullName).Hash)" }) -join "`n"
    # Life AI step: Obsidian's vault list, the AI folders, the launcher and importer files, vault folders named "* AI"
    $ob = Join-Path $env:APPDATA 'obsidian\obsidian.json'
    $h.obsidian = $(if (Test-Path -LiteralPath $ob) { "$((Get-FileHash -LiteralPath $ob).Hash)" } else { 'absent' })
    $h.lifeAI = @(Get-ChildItem -LiteralPath $dev -Directory -Filter '* AI' -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name)|$($_.LastWriteTimeUtc.Ticks)" }) -join ','
    $h.lifeFiles = @('AI\Voice\voice_service.py', 'AI\Launchers\Start AI.vbs', 'AI\Launchers\Start AI.ps1', 'AI\Life-Importers\run_importers.py', 'AI\Life-Importers\.venv') | ForEach-Object { $f = Join-Path $dev $_; if (Test-Path -LiteralPath $f) { "$_|$((Get-Item -LiteralPath $f).LastWriteTimeUtc.Ticks)" } else { "$_|absent" } }
    if ($LiveDev -and (Test-Path -LiteralPath $LiveDev) -and $LiveDev -ne $dev) {
        $h.liveBackups = @(Get-ChildItem -LiteralPath (Join-Path $LiveDev 'Developer - Hari\Changelog\Backups') -Directory -ErrorAction SilentlyContinue | ForEach-Object Name) -join ','
        $h.liveAppLogs = @(Get-ChildItem -Path (Join-Path $LiveDev 'Start Here\app') -Filter '*install-*.log' -ErrorAction SilentlyContinue | ForEach-Object Name) -join ','
        $h.liveAppData = @('pc-info.json', 'gift-config.json', 'settings.json', 'server.ps1', 'index.html') | ForEach-Object { foreach ($f in (Join-Path $LiveDev "Start Here\app\$_"), (Join-Path $LiveDev "Start Here\$_")) { if (Test-Path -LiteralPath $f) { "$f|$((Get-Item -LiteralPath $f).LastWriteTimeUtc.Ticks)" } } }
        $h.liveAI = @(Get-ChildItem -LiteralPath $LiveDev -Directory -Filter '* AI' -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name)|$($_.LastWriteTimeUtc.Ticks)" }) -join ','
    }
    $h.userEnv = @((Get-Item 'HKCU:\Environment').Property | Sort-Object | ForEach-Object { "$_=" + (Get-ItemProperty 'HKCU:\Environment').$_ }) -join "`n"
    $h.tempPlans = @(Get-ChildItem -Path $env:TEMP -Filter 'PCManager-*' -File -ErrorAction SilentlyContinue | ForEach-Object Name) -join ','
    $h
}

function Invoke-Pass([string]$name, [string[]]$extra, [hashtable]$envOverride) {
    Write-Host "== $name" -ForegroundColor Cyan
    $before = Get-Fingerprint
    $saved = @{}
    foreach ($k in $envOverride.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k, 'Process'); [Environment]::SetEnvironmentVariable($k, $envOverride[$k], 'Process') }
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
        # stdin from an empty string: any Read-Host that slipped past -WhatIf would get EOF instead of waiting
        $out = '' | & $ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $inst -WhatIf @extra 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $eap
        foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k], 'Process') }
    }
    $sw.Stop()
    if (-not $Quiet) { $out | ForEach-Object { Write-Host "   | $_" -ForegroundColor DarkGray } }
    $after = Get-Fingerprint
    $r = [ordered]@{ pass = $name; exit = $code; seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1)
                     whatifLines = @($out | Where-Object { $_ -match 'WHATIF:' }).Count; changed = @() }
    foreach ($k in $before.Keys) { if ("$($before[$k])" -ne "$($after[$k])") { $r.changed += $k } }
    if ($code -ne 0) { $fail.Add("$name : exit code $code") }
    if (-not ($out -match 'Dry run only: nothing was installed or changed')) { $fail.Add("$name : no 'Dry run only' line") }
    if ($out -match 'UAC was cancelled|elevated part') { $fail.Add("$name : tried to elevate") }
    if ($out -match '(?i)\bException\b|ParserError|is not recognized') { $fail.Add("$name : error text in output: " + (($out -match '(?i)\bException\b|ParserError|is not recognized') | Select-Object -First 1)) }
    foreach ($c in $r.changed) { $fail.Add("$name : changed on this PC: $c") }
    $r.output = $out
    $r
}

$results = @()
# pass 1: package as is
$results += Invoke-Pass 'pass 1: package as is (-WhatIf)' @() @{}

# pass 2: Mole branch, HariAI ignored
$tmpDir = Join-Path $env:TEMP ("PCM-smoke-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tmpDir, (Join-Path $tmpDir 'LocalAppData') | Out-Null
try {
    $c = Get-Content -Raw -LiteralPath (Join-Path $Package 'config.json') | ConvertFrom-Json
    $c | Add-Member -NotePropertyName mole -NotePropertyValue $true -Force
    $cfg2 = Join-Path $tmpDir 'config.json'
    [IO.File]::WriteAllText($cfg2, ($c | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
    $r2 = Invoke-Pass 'pass 2: mole=true, -SkipAI, empty LOCALAPPDATA (-WhatIf)' @('-ConfigPath', $cfg2, '-SkipAI') @{ LOCALAPPDATA = (Join-Path $tmpDir 'LocalAppData') }
    $results += $r2
    $hasGit = [bool](Get-Command git.exe -ErrorAction SilentlyContinue)
    $moleLine = $(if ($hasGit) { 'WHATIF: ask .Install Mole now' } else { 'git is not installed' })
    if (-not ($r2.output -match $moleLine)) { $fail.Add("pass 2 : Mole step did not print its plan ($moleLine)") }
    if (-not ($results[0].output -match '== 10\. HariAI add-on')) { $fail.Add('pass 1 : HariAI add-on step (10) missing') }
    if (-not ($r2.output -match 'found, but ignored|not installed: skipped')) { $fail.Add('pass 2 : HariAI add-on step did not skip') }
    # the Windows Python install-manager shim drops Python/_cache/last_welcome.txt when the installer probes for python: not the installer's doing
    if (@(Get-ChildItem -LiteralPath (Join-Path $tmpDir 'LocalAppData') -Recurse -Force -File | Where-Object { $_.FullName -notlike '*Python*_cache*' }).Count -ne 0) { $fail.Add('pass 2 : something was written under the redirected LOCALAPPDATA') }
} finally {
    Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host ''
Write-Host 'Summary' -ForegroundColor Cyan
foreach ($r in $results) { Write-Host ("   {0}: exit {1}, {2} s, {3} WHATIF lines, changed on PC: {4}" -f $r.pass, $r.exit, $r.seconds, $r.whatifLines, $(if ($r.changed.Count) { $r.changed -join ', ' } else { 'nothing' })) }
foreach ($r in $results) { $r.output | Where-Object { $_ -match '^== (9|10)\.' -or $_ -match 'Mole|HariAI' } | Select-Object -Unique | ForEach-Object { Write-Host "   [$($r.pass.Split(':')[0])] $_" } }
if ($fail.Count) { $fail | ForEach-Object { Write-Host "FAIL: $_" -ForegroundColor Red }; exit 1 }
Write-Host 'SMOKE TEST PASSED: exit 0, dry run only, nothing installed or changed.' -ForegroundColor Green
exit 0
