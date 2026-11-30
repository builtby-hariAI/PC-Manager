# Registers the user task PCManager-Memory (no admin): runs aichat-memory.vbs hidden every night at 3:30 AM
# (ingest Continue sessions, learn from saved chats, file Brain Questions answers). StartWhenAvailable: a PC that was
# off catches up later; the script itself skips while Game Mode is on or a fullscreen game runs (leaving a pending marker), and never
# starts or stops Ollama (it only works when the AI is already on).
$ErrorActionPreference = 'Stop'
$vbs = Join-Path $PSScriptRoot 'aichat-memory.vbs'
$action = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'System32\wscript.exe') -Argument ('"' + $vbs + '"')
$trigger = New-ScheduledTaskTrigger -Daily -At ([datetime]::ParseExact('03:30', 'HH:mm', $null))
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1) -MultipleInstances IgnoreNew
$task = New-ScheduledTask -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description "{{AI_NAME}} memory step: learns from saved chats and Continue sessions into 02 Areas\Me\Profile.md (local Ollama only). Script: $PSScriptRoot\aichat-memory.ps1"
Register-ScheduledTask -TaskName 'PCManager-Memory' -InputObject $task -Force | Out-Null
$t = Get-ScheduledTask -TaskName 'PCManager-Memory'
[ordered]@{ ok = $true; task = $t.TaskName; state = "$($t.State)"; next = "$((Get-ScheduledTaskInfo -TaskName 'PCManager-Memory').NextRunTime)" } | ConvertTo-Json -Compress