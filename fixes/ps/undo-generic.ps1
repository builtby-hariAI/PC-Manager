# Built by Hari - MIT License
<#
.SYNOPSIS  Undoes a fix from its backup folder: restores every value recorded in values.json (old value back, or the value DELETED when it never
           existed), imports every saved .reg, and re-activates the saved power plan. Supports -WhatIf. Exits 1 (and says FAILED) when any
           step did not work, so "undone" is never reported for a setting that is still changed.
#>
[CmdletBinding(SupportsShouldProcess)]
param([Parameter(Mandatory)][string]$BackupDir)
$failed = 0
if ($BackupDir -match '(^|[\\/])\.\.([\\/]|$)') { Write-Host 'REFUSED: BackupDir must not contain ..'; exit 1 }
# only values under HKLM:\SOFTWARE|System or HKCU:\Software|System, of a known kind, may be written back (values.json is data, never a free registry address)
$PathOk = '^(HKLM|HKCU):\\(SOFTWARE|System)\\[A-Za-z0-9 _.{}\\-]+$'
$KindOk = 'String', 'ExpandString', 'Binary', 'DWord', 'QWord', 'MultiString'
$vj = Join-Path $BackupDir 'values.json'
if (Test-Path -LiteralPath $vj) {
    $list = @(Get-Content -LiteralPath $vj -Raw | ConvertFrom-Json | ForEach-Object { $_ })   # unrolled: Windows PowerShell 5.1 returns a JSON array as ONE object
    [array]::Reverse($list)
    foreach ($e in $list) {
        $label = "$($e.path)\$($e.name)"
        if (([string]$e.path -notmatch $PathOk) -or ([string]$e.path -match '\\\.\.') -or ([string]$e.name -notmatch '^[A-Za-z0-9 _.-]{1,128}$') -or ($e.existed -and $KindOk -notcontains [string]$e.kind)) { Write-Host "FAILED $label : not an allowed registry value"; $failed++; continue }
        if (-not $PSCmdlet.ShouldProcess($label, $(if ($e.existed) { 'restore old value' } else { 'delete (it did not exist before)' }))) { continue }
        try {
            if ($e.existed) {
                $v = $e.prev; if ($e.kind -eq 'Binary') { $v = [Convert]::FromBase64String([string]$e.prev) }
                if (-not (Test-Path -LiteralPath $e.path)) { New-Item -Path $e.path -Force | Out-Null }
                New-ItemProperty -LiteralPath $e.path -Name $e.name -Value $v -PropertyType $e.kind -Force | Out-Null
                Write-Host "RESTORED $label"
            } else {
                Remove-ItemProperty -LiteralPath $e.path -Name $e.name -ErrorAction SilentlyContinue
                Write-Host "REMOVED $label (it did not exist before)"
            }
        } catch { Write-Host "FAILED $label : $($_.Exception.Message)"; $failed++ }
    }
}
foreach ($f in Get-ChildItem $BackupDir -Filter *.reg -ErrorAction SilentlyContinue) {
    if ($PSCmdlet.ShouldProcess($f.Name, 'reg import')) {
        & "$([Environment]::GetFolderPath('System'))\reg.exe" import $f.FullName 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) { Write-Host "FAILED reg import $($f.Name)"; $failed++ } else { Write-Host "RESTORED $($f.Name)" }
    }
}
foreach ($f in Get-ChildItem $BackupDir -Filter *.absent.txt -ErrorAction SilentlyContinue) { Write-Host "NOTE: $($f.BaseName) did not exist before; the values this fix created were removed (an empty key may remain)." }
$plan = Join-Path $BackupDir 'plan.txt'
if (Test-Path $plan) {
    $g = (Get-Content $plan -Raw).Trim()
    if ($PSCmdlet.ShouldProcess($g, 'powercfg /setactive')) {
        & "$([Environment]::GetFolderPath('System'))\powercfg.exe" /setactive $g
        if ($LASTEXITCODE -ne 0) { Write-Host "FAILED power plan $g"; $failed++ } else { Write-Host "RESTORED power plan $g" }
    }
}
if ($failed) { Write-Host "UNDO FAILED: $failed step(s) did not work"; exit 1 }
exit 0
