# Built by Hari - MIT License
# Shared helpers for the fix scripts. Dot-sourced; never run on its own.
function Backup-RegKey([string]$Key, [string]$BackupDir, [string]$Name) {
    # Key like 'HKCU\Software\...'. Exports to <BackupDir>\<Name>.reg (skipped under -WhatIf).
    if ($WhatIfPreference) { Write-Host "WOULD back up $Key"; return }
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    reg export $Key (Join-Path $BackupDir "$Name.reg") /y 2>$null | Out-Null
}
function Set-RegDwordSafe([string]$Path, [string]$Name, [int]$Value, [System.Management.Automation.PSCmdlet]$Cmd) {
    if ($Cmd.ShouldProcess("$Path\$Name", "Set to $Value")) {
        if (-not (Test-Path $Path)) { New-Item -Path $Path -Force | Out-Null }
        New-ItemProperty -Path $Path -Name $Name -Value $Value -PropertyType DWord -Force | Out-Null
        Write-Host "SET $Name = $Value"
    }
}
