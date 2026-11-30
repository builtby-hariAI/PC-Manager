# Built by Hari - MIT License
# Shared helpers for the fix scripts. Dot-sourced; never run on its own.
function Backup-RegKey([string]$Key, [string]$BackupDir, [string]$Name) {
    # Key like 'HKCU\Software\...'. Exports to <BackupDir>\<Name>.reg (skipped under -WhatIf). A key that does not exist yet exports nothing:
    # that case is covered by Save-RegValue (existed=false -> undo deletes the value).
    if ($WhatIfPreference) { Write-Host "WOULD back up $Key"; return }
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    reg export $Key (Join-Path $BackupDir "$Name.reg") /y 2>$null | Out-Null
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
