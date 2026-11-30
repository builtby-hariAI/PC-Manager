# Register-IntegrityTask.ps1 - creates the per-user, NON-elevated scheduled task "PCManager-Integrity".
# It runs Run-Integrity.vbs (Test-Integrity.ps1 -Repair, then Backup-UserData.ps1):
#   at logon (5 minute delay) and daily at 3:00 AM (runs later if the PC was off at 3:00).
# Safe to run again: it replaces the task. Remove with:  Unregister-ScheduledTask -TaskName PCManager-Integrity -Confirm:$false
# Writes register-result.txt next to this file.
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$res = Join-Path $here 'register-result.txt'
try {
    $user = "$env:USERDOMAIN\$env:USERNAME"
    $vbs = Join-Path $here 'Run-Integrity.vbs'
    $action = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\wscript.exe" -Argument ('"' + $vbs + '"') -WorkingDirectory $here
    $tLogon = New-ScheduledTaskTrigger -AtLogOn -User $user
    $tLogon.Delay = 'PT5M'
    $tDaily = New-ScheduledTaskTrigger -Daily -At '3:00 AM'
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -MultipleInstances IgnoreNew -Priority 7
    $task = New-ScheduledTask -Action $action -Trigger @($tLogon, $tDaily) -Principal $principal -Settings $settings `
        -Description "PC Manager self-repair: checks app code and user data, fixes damaged files, keeps daily backups. Offline, no admin."
    Register-ScheduledTask -TaskName 'PCManager-Integrity' -InputObject $task -Force | Out-Null
    $t = Get-ScheduledTask -TaskName 'PCManager-Integrity'
    Set-Content -LiteralPath $res -Value ("OK " + (Get-Date -Format s) + " state=" + $t.State + " user=" + $t.Principal.UserId + " runlevel=" + $t.Principal.RunLevel) -Encoding UTF8
} catch {
    Set-Content -LiteralPath $res -Value ("FAIL " + (Get-Date -Format s) + " " + $_.Exception.Message) -Encoding UTF8
    exit 1
}
