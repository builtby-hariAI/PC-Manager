# Built by Hari - MIT License
# Shared helpers for the fix scripts. Dot-sourced; never run on its own.
function ConvertTo-RegPsPath([string]$Key) {
    # 'HKCU\Software\X' -> 'HKCU:\Software\X' (the form Test-Path and Get-ItemProperty use)
    return ($Key -replace '^(HKCU|HKLM)\\', '$1:\')
}
function Backup-RegKey([string]$Key, [string]$BackupDir, [string]$Name) {
    # Key like 'HKCU\Software\...'. Call BEFORE any change. Under -WhatIf it only reports.
    # Key exists: reg export to <BackupDir>\<Name>.reg. Throws if the export fails, so nothing is changed without a backup.
    # Key absent: writes <BackupDir>\<Name>.absent.txt (the values the fix creates are recorded by Save-RegValue, so undo deletes them).
    if ($WhatIfPreference) { Write-Host "WOULD back up $Key"; return }
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    if (-not (Test-Path (ConvertTo-RegPsPath $Key))) {
        "Key did not exist before this change: $Key`r`nUndo: the values this fix created are deleted (values.json)." |
            Set-Content -Path (Join-Path $BackupDir "$Name.absent.txt") -Encoding ascii
        return
    }
    & "$([Environment]::GetFolderPath('System'))\reg.exe" export $Key (Join-Path $BackupDir "$Name.reg") /y | Out-Null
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
function Save-RegValue([string]$Path, [string]$Name, [string]$BackupDir) {
    # Records { path, name, existed, kind, prev } for ONE value in <BackupDir>\values.json BEFORE it is changed, so undo can restore the old
    # value, or DELETE the value when it never existed (a .reg export cannot say "this was absent"). Skipped under -WhatIf.
    if ($WhatIfPreference -or -not $BackupDir) { return }
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    $file = Join-Path $BackupDir 'values.json'
    $list = @(); if (Test-Path -LiteralPath $file) { $list = @(Get-Content -LiteralPath $file -Raw | ConvertFrom-Json | ForEach-Object { $_ }) }
    if ($list | Where-Object { $_.path -eq $Path -and $_.name -eq $Name }) { return }   # keep the FIRST (original) state
    $existed = $false; $kind = $null; $prev = $null
    try {
        $k = Get-Item -LiteralPath $Path -ErrorAction Stop
        if ($k.GetValueNames() -contains $Name) {
            $existed = $true; $kind = [string]$k.GetValueKind($Name); $raw = $k.GetValue($Name, $null, 'DoNotExpandEnvironmentNames')
            $prev = $(if ($raw -is [byte[]]) { [Convert]::ToBase64String($raw) } else { $raw })
        }
    } catch { }
    $list += [pscustomobject]@{ path = $Path; name = $Name; existed = $existed; kind = $kind; prev = $prev }
    ConvertTo-Json -InputObject @($list) -Depth 4 | Set-Content -LiteralPath $file -Encoding UTF8
}
function Set-RegDwordSafe([string]$Path, [string]$Name, [int]$Value, [System.Management.Automation.PSCmdlet]$Cmd) {
    if ($Cmd.ShouldProcess("$Path\$Name", "Set to $Value")) {
        Save-RegValue $Path $Name $BackupDir
        if (-not (Test-Path $Path)) { New-Item -Path $Path -Force | Out-Null }
        New-ItemProperty -Path $Path -Name $Name -Value $Value -PropertyType DWord -Force | Out-Null
        Write-Host "SET $Name = $Value"
    }
}
