# Built by Hari - MIT License
<#
  Game Mode: the Windows extras. Called by PC Manager (electron/api/gamemode.js); it prints ONE JSON line.
    -Action Engage   high-performance power plan, notifications off (Focus Assist style), pause Windows Update for the session
    -Action Restore  put back exactly what Engage changed (read from -StateFile), then delete the state file
    -Action Status   what is in effect right now
    -DryRun          change nothing: report what would happen (use this for tests)
  Everything is per-user except pausing Windows Update, which writes HKLM and so needs admin. THIS script never elevates and never writes HKLM:
    that step is reported as "needs-admin". The app (electron/api/gm-elevate.js) then runs the separate GameModeUpdates.ps1 through ONE UAC prompt,
    from an admin-only, hash-verified copy; its "previous values" live in an admin-owned file, not in -StateFile.
    -AllowElevate is accepted for compatibility and ignored here.
  -StateFile lives in the user's profile, so it is treated as untrusted data: every value read from it is validated (GUID / 0-1 / marker only).
#>
param(
    [ValidateSet('Engage', 'Restore', 'Status')][string]$Action = 'Status',
    [string]$StateFile = (Join-Path $env:LOCALAPPDATA 'PC Manager\gamemode-state.json'),
    [switch]$DryRun,
    [switch]$AllowElevate,
    [switch]$SkipUpdates,
    [switch]$OnlyUpdates
)
$ErrorActionPreference = 'Stop'
$HighPerf = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
$ToastKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\PushNotifications'
$WuKey = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
$WuNames = 'PauseUpdatesExpiryTime', 'PauseFeatureUpdatesEndTime', 'PauseQualityUpdatesEndTime', 'PauseUpdatesStartTime'

function Test-Admin { try { ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } catch { $false } }
$GuidRx = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
function Get-State {
    # Only known fields of a known shape survive: a forged state file cannot carry a powercfg argument or a registry value. The Windows Update values are NOT here at all
    # (they are kept in an admin-owned file by GameModeUpdates.ps1); `updates` is only a marker that the pause was made.
    if (-not (Test-Path -LiteralPath $StateFile)) { return $null }
    try { $raw = Get-Content -LiteralPath $StateFile -Raw | ConvertFrom-Json } catch { return $null }
    $s = [ordered]@{}
    if (([string]$raw.startedAt) -match '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$') { $s['startedAt'] = [string]$raw.startedAt }
    if ($raw.power -and (([string]$raw.power.previous) -match $GuidRx)) { $s['power'] = [ordered]@{ previous = ([string]$raw.power.previous).ToLower() } }
    if ($raw.toasts -and ($raw.toasts.previous -eq 0 -or $raw.toasts.previous -eq 1)) { $s['toasts'] = [ordered]@{ previous = [int]$raw.toasts.previous } }
    if ($raw.updates) { $s['updates'] = [ordered]@{ adminHeld = $true } }
    if ($s.Count -eq 0) { return $null }
    return [pscustomobject]$s
}
function Save-State($s) { $d = Split-Path -Parent $StateFile; if (-not (Test-Path -LiteralPath $d)) { [void](New-Item -ItemType Directory -Path $d -Force) }; $s | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $StateFile -Encoding UTF8 }
function Get-ActivePlan { $o = (& powercfg.exe /getactivescheme) 2>$null | Out-String; if ($o -match '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') { return $Matches[1].ToLower() }; return $null }
function Get-ToastsOn { try { $v = (Get-ItemProperty -LiteralPath $ToastKey -Name ToastEnabled -ErrorAction Stop).ToastEnabled; return ($v -ne 0) } catch { return $true } }
function Get-Paused { try { $v = (Get-ItemProperty -LiteralPath $WuKey -Name PauseUpdatesExpiryTime -ErrorAction Stop).PauseUpdatesExpiryTime; if (-not $v) { return $false }; return ([datetime]::Parse([string]$v).ToUniversalTime() -gt (Get-Date).ToUniversalTime()) } catch { return $false } }   # an EXPIRED pause is not a pause

$res = [ordered]@{ ok = $true; action = $Action; dryRun = [bool]$DryRun; steps = [ordered]@{} }
function Step($name, $status, $detail) { $res.steps[$name] = [ordered]@{ status = $status; detail = $detail } }

try {
    if ($Action -eq 'Status') {
        $st = Get-State
        $res.active = [bool]$st
        $res.power = Get-ActivePlan; $res.toastsOn = Get-ToastsOn; $res.updatesPaused = Get-Paused; $res.admin = Test-Admin
    }
    elseif ($Action -eq 'Engage') {
        $state = [ordered]@{ startedAt = (Get-Date).ToString('s') }
        $old = Get-State
        if ($old) { foreach ($p in $old.PSObject.Properties) { $state[$p.Name] = $p.Value } }   # a second Engage never overwrites what the first one saved
        if (-not $OnlyUpdates) {
            # 1. high-performance power plan (per user, no admin)
            $cur = Get-ActivePlan
            if (-not $cur) { Step 'power' 'unavailable' 'Could not read the power plan.' }
            elseif ($cur -eq $HighPerf) { Step 'power' 'already' 'Already on High performance.' }
            elseif ($DryRun) { Step 'power' 'would-change' "Would switch from $cur to High performance." }
            else {
                & powercfg.exe /setactive $HighPerf 2>$null
                if ($LASTEXITCODE -eq 0) { if (-not $state.Contains('power')) { $state['power'] = [ordered]@{ previous = $cur } }; Step 'power' 'done' 'High performance on.' }
                else { Step 'power' 'unavailable' 'This PC has no High performance plan.' }
            }
            # 2. notifications off (per user)
            if (-not (Get-ToastsOn)) { Step 'notifications' 'already' 'Notifications were already off.' }
            elseif ($DryRun) { Step 'notifications' 'would-change' 'Would turn app notifications off.' }
            else {
                if (-not (Test-Path -LiteralPath $ToastKey)) { [void](New-Item -Path $ToastKey -Force) }
                if (-not $state.Contains('toasts')) { $state['toasts'] = [ordered]@{ previous = 1 } }
                Set-ItemProperty -LiteralPath $ToastKey -Name ToastEnabled -Value 0 -Type DWord
                Step 'notifications' 'done' 'App notifications off.'
            }
        }
        # 3. pause Windows Update for the session (HKLM: admin only)
        if ($SkipUpdates) { Step 'windowsUpdate' 'skipped' 'Not asked to pause updates.' }
        elseif (Get-Paused) { Step 'windowsUpdate' 'already' 'Updates were already paused.' }
        elseif ($DryRun) { Step 'windowsUpdate' $(if (Test-Admin) { 'would-change' } else { 'needs-admin' }) 'Would pause Windows Update until Game Mode is turned off (writes HKLM, needs admin).' }
        else { Step 'windowsUpdate' 'needs-admin' 'Pausing Windows Update needs admin: the app asks for it (one Windows prompt) when you allowed it in Settings.' }
        if (-not $DryRun) { Save-State $state }
    }
    else {   # Restore
        $state = Get-State
        if (-not $state) { Step 'restore' 'nothing' 'Game Mode had changed nothing on this PC.' }
        else {
            if ($state.power -and $state.power.previous) {
                if ($DryRun) { Step 'power' 'would-change' "Would switch back to $($state.power.previous)." }
                else { & powercfg.exe /setactive $state.power.previous 2>$null; Step 'power' $(if ($LASTEXITCODE -eq 0) { 'done' } else { 'failed' }) 'Power plan put back.' }
            }
            if ($state.toasts) {
                if ($DryRun) { Step 'notifications' 'would-change' 'Would turn app notifications back on.' }
                else { Set-ItemProperty -LiteralPath $ToastKey -Name ToastEnabled -Value ([int]$state.toasts.previous) -Type DWord; Step 'notifications' 'done' 'App notifications back on.' }
            }
            if ($state.updates) {
                # the saved Windows Update values are in the admin-owned file; only the elevated GameModeUpdates.ps1 may put them back (the app runs it before this script)
                if ($DryRun) { Step 'windowsUpdate' 'would-change' 'Would resume Windows Update.' }
                else { Step 'windowsUpdate' 'needs-admin' 'Windows Update resumes by itself when its pause runs out.' }
            }
            if (-not $DryRun -and -not $state.updates) { Remove-Item -LiteralPath $StateFile -Force -ErrorAction SilentlyContinue }
        }
    }
}
catch { $res.ok = $false; $res.error = "$($_.Exception.Message)" }
$res | ConvertTo-Json -Depth 6 -Compress
