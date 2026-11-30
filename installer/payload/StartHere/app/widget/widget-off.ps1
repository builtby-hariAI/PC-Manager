# PC Manager - close the mini widget gracefully (signals its named event; never kills a process). Prints one JSON line.
# Usage: powershell.exe -NoProfile -ExecutionPolicy Bypass -File "...\app\widget\widget-off.ps1"
$ErrorActionPreference = 'Stop'
function Test-Running { $m = $null; if ([System.Threading.Mutex]::TryOpenExisting('Local\PCManager.Widget', [ref]$m)) { $m.Dispose(); $true } else { $false } }
try {
    if (-not (Test-Running)) { '{"ok":true,"running":false,"action":"not-running"}'; exit 0 }
    $e = $null
    if (-not [System.Threading.EventWaitHandle]::TryOpenExisting('Local\PCManager.Widget.Close', [ref]$e)) { '{"ok":false,"running":true,"action":"no-close-event"}'; exit 1 }
    [void]$e.Set(); $e.Dispose()
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt 6) { if (-not (Test-Running)) { '{"ok":true,"running":false,"action":"closed"}'; exit 0 }; Start-Sleep -Milliseconds 200 }
    '{"ok":false,"running":true,"action":"close-timeout"}'; exit 1
} catch {
    '{"ok":false,"action":"error","error":' + (ConvertTo-Json ([string]$_.Exception.Message)) + '}'; exit 1
}
