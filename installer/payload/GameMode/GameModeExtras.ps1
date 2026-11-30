# Built by Hari - MIT License
<#
  Game Mode: the Windows extras. Called by PC Manager (electron/api/gamemode.js); it prints ONE JSON line.
    -Action Engage   high-performance power plan, notifications off (Focus Assist style), pause Windows Update for the session
    -Action Restore  put back exactly what Engage changed (read from -StateFile), then delete the state file
    -Action Status   what is in effect right now
    -DryRun          change nothing: report what would happen (use this for tests)
  Everything is per-user except pausing Windows Update, which writes HKLM and so needs admin:
    - not admin: that step is reported as "needs-admin" and skipped (no prompt, ever, unless -AllowElevate is given)
    - -AllowElevate: re-runs only that step through the normal Windows UAC prompt (the user sees it and can decline)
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
function Get-State { if (Test-Path -LiteralPath $StateFile) { try { return (Get-Content -LiteralPath $StateFile -Raw | ConvertFrom-Json) } catch { } }; return $null }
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
        elseif (Test-Admin) {
            $prev = [ordered]@{}; foreach ($n in $WuNames) { try { $prev[$n] = (Get-ItemProperty -LiteralPath $WuKey -Name $n -ErrorAction Stop).$n } catch { $prev[$n] = $null } }
            if (-not (Test-Path -LiteralPath $WuKey)) { [void](New-Item -Path $WuKey -Force) }
            $now = (Get-Date).ToUniversalTime(); $end = $now.AddHours(12).ToString("yyyy-MM-ddTHH:mm:ssZ"); $start = $now.ToString("yyyy-MM-ddTHH:mm:ssZ")
            Set-ItemProperty -LiteralPath $WuKey -Name PauseUpdatesStartTime -Value $start
            foreach ($n in 'PauseUpdatesExpiryTime', 'PauseFeatureUpdatesEndTime', 'PauseQualityUpdatesEndTime') { Set-ItemProperty -LiteralPath $WuKey -Name $n -Value $end }
            if (-not $state.Contains('updates')) { $state['updates'] = [ordered]@{ previous = $prev } }   # keep the user's ORIGINAL values: a second pause (or the elevated child) must not overwrite them with our own
            Step 'windowsUpdate' 'done' 'Windows Update paused for up to 12 hours (undone when Game Mode ends).'
        }
        elseif ($AllowElevate) {
            $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Action', 'Engage', '-OnlyUpdates', '-StateFile', "`"$StateFile`"")
            try {
                Start-Process -FilePath powershell.exe -ArgumentList $a -Verb RunAs -WindowStyle Hidden -Wait
                $after = Get-State; if ($after -and $after.updates) { $state['updates'] = $after.updates }   # the elevated child saved the previous values: merge them, do not overwrite them below
                Step 'windowsUpdate' $(if (Get-Paused) { 'done' } else { 'declined' }) 'Asked Windows for permission.'
            }
            catch { Step 'windowsUpdate' 'declined' 'Permission was not given.' }
        }
        else { Step 'windowsUpdate' 'needs-admin' 'Pausing Windows Update needs admin, so it was skipped.' }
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
                if ($DryRun) { Step 'windowsUpdate' 'would-change' 'Would resume Windows Update.' }
                elseif (Test-Admin) {
                    foreach ($n in $WuNames) { $pv = $state.updates.previous.$n; if ($null -eq $pv -or $pv -eq '') { Remove-ItemProperty -LiteralPath $WuKey -Name $n -ErrorAction SilentlyContinue } else { Set-ItemProperty -LiteralPath $WuKey -Name $n -Value $pv } }
                    Step 'windowsUpdate' 'done' 'Windows Update resumed.'
                }
                elseif ($AllowElevate) {
                    $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Action', 'Restore', '-StateFile', "`"$StateFile`"")
                    try { Start-Process -FilePath powershell.exe -ArgumentList $a -Verb RunAs -WindowStyle Hidden -Wait; Step 'windowsUpdate' 'done' 'Windows Update resumed.' } catch { Step 'windowsUpdate' 'declined' 'Permission was not given; the pause ends by itself.' }
                }
                else { Step 'windowsUpdate' 'needs-admin' 'Windows Update resumes by itself when its pause runs out.' }
            }
            if (-not $DryRun -and -not ($state.updates -and -not (Test-Admin) -and -not $AllowElevate)) { Remove-Item -LiteralPath $StateFile -Force -ErrorAction SilentlyContinue }
        }
    }
}
catch { $res.ok = $false; $res.error = "$($_.Exception.Message)" }
$res | ConvertTo-Json -Depth 6 -Compress
