# Run-Integrity.ps1 - what the "PCManager-Integrity" scheduled task runs (through Run-Integrity.vbs, so no window flashes).
# 1. Test-Integrity.ps1 -Repair   2. Backup-UserData.ps1   Log: app\integrity\integrity.log (capped at 256 KB).
# Runs at low priority so games and the PC are not slowed down.
$ErrorActionPreference = 'Continue'
try { (Get-Process -Id $PID).PriorityClass = 'BelowNormal' } catch { }
$here = $PSScriptRoot
$log = Join-Path $here 'integrity.log'
function Write-RunLog([string]$m) {
    try {
        if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 256KB) {
            Move-Item -LiteralPath $log -Destination ($log + '.old') -Force
        }
        Add-Content -LiteralPath $log -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $m) -Encoding UTF8
    } catch { }
}
Write-RunLog 'run start'
try {
    $out = & (Join-Path $here 'Test-Integrity.ps1') -Repair -Json 2>&1 | Out-String
    $code = $LASTEXITCODE
    $status = '?'
    try { $status = ($out | ConvertFrom-Json).status } catch { }
    Write-RunLog ("Test-Integrity -Repair: exit $code, status $status")
    if ($status -ne 'clean') {
        try { foreach ($l in (($out | ConvertFrom-Json).summary -split "`n")) { Write-RunLog ('  ' + $l) } } catch { Write-RunLog ('  ' + $out.Trim()) }
    }
} catch { Write-RunLog ('Test-Integrity failed: ' + $_.Exception.Message) }
try {
    $out = & (Join-Path $here 'Backup-UserData.ps1') -Json 2>&1 | Out-String
    Write-RunLog ("Backup-UserData: exit $LASTEXITCODE")
} catch { Write-RunLog ('Backup-UserData failed: ' + $_.Exception.Message) }
Write-RunLog 'run end'
exit 0
