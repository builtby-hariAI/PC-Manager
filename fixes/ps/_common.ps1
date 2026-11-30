# Built by Hari - MIT License
# Shared helpers for the fix scripts. Dot-sourced; never run on its own.
function ConvertTo-RegPsPath([string]$Key) {
    # 'HKCU\Software\X' -> 'HKCU:\Software\X' (the form Test-Path and Get-ItemProperty use)
    return ($Key -replace '^(HKCU|HKLM)\\', '$1:\')
}
function Backup-RegKey([string]$Key, [string]$BackupDir, [string]$Name) {
    # Key like 'HKCU\Software\...'. Call BEFORE any change. Under -WhatIf it only reports.
    # Key exists: reg export to <BackupDir>\<Name>.reg. Throws if the export fails, so nothing is changed without a backup.
    # Key absent: writes <BackupDir>\<Name>.absent.txt, so undo knows to delete the key instead.
    if ($WhatIfPreference) { Write-Host "WOULD back up $Key"; return }
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    if (-not (Test-Path (ConvertTo-RegPsPath $Key))) {
        "Key did not exist before this change: $Key`r`nUndo: delete the key." |
            Set-Content -Path (Join-Path $BackupDir "$Name.absent.txt") -Encoding ascii
        return
    }
    reg export $Key (Join-Path $BackupDir "$Name.reg") /y | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Backup failed for $Key (reg export exit $LASTEXITCODE). Nothing was changed." }
}
function Assert-Admin {
    # Admin fixes call this first. Preview (-WhatIf) runs without elevation, so it is allowed.
    if ($WhatIfPreference) { return }
    $p = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    if (-not $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'This fix needs administrator rights. Approve the Windows prompt and try again. Nothing was changed.'
    }
}
function Set-RegDwordSafe([string]$Path, [string]$Name, [int]$Value, [System.Management.Automation.PSCmdlet]$Cmd) {
    if ($Cmd.ShouldProcess("$Path\$Name", "Set to $Value")) {
        if (-not (Test-Path $Path)) { New-Item -Path $Path -Force | Out-Null }
        New-ItemProperty -Path $Path -Name $Name -Value $Value -PropertyType DWord -Force | Out-Null
        Write-Host "SET $Name = $Value"
    }
}
