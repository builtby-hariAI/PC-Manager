# PC Manager - start the mini widget if it is not already running. Prints one JSON line.
# Usage: powershell.exe -NoProfile -ExecutionPolicy Bypass -File "...\app\widget\widget-on.ps1"
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
function Test-Running { $m = $null; if ([System.Threading.Mutex]::TryOpenExisting('Local\PCManager.Widget', [ref]$m)) { $m.Dispose(); $true } else { $false } }
try {
    if (Test-Running) { '{"ok":true,"running":true,"action":"already-running"}'; exit 0 }
    Start-Process -FilePath 'wscript.exe' -ArgumentList ('"' + (Join-Path $here 'Widget.vbs') + '"')
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt 10) { if (Test-Running) { '{"ok":true,"running":true,"action":"started"}'; exit 0 }; Start-Sleep -Milliseconds 250 }
    '{"ok":false,"running":false,"action":"start-timeout"}'; exit 1
} catch {
    '{"ok":false,"running":false,"action":"error","error":' + (ConvertTo-Json ([string]$_.Exception.Message)) + '}'; exit 1
}
