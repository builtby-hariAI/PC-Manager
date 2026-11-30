# PC Manager - remove the sensor collector (run elevated):
#   Start-Process pwsh -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','<this file>'
# Removes the scheduled task and stops the collector. Data files are left in place (delete the
# telemetry folder by hand if wanted). Crash-dump settings: if setup changed them, restore the .reg
# backup in Developer - Hari\Changelog\Reg-Backups (double-click it). FanControl/PawnIO are untouched.
Stop-ScheduledTask -TaskName 'PCManager-Sensors' -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName 'PCManager-Sensors' -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='pwsh.exe'" | Where-Object { $_.CommandLine -match 'collector\.ps1' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
if (Test-Path -LiteralPath 'C:\Program Files\PCManager\pwsh') { Remove-Item -LiteralPath 'C:\Program Files\PCManager\pwsh' -Recurse -Force }
if (Test-Path -LiteralPath 'C:\Program Files\PCManager\telemetry') { Remove-Item -LiteralPath 'C:\Program Files\PCManager\telemetry' -Recurse -Force }
Write-Host 'PCManager-Sensors removed (task + C:\Program Files\PCManager\telemetry). Data folder kept.'
