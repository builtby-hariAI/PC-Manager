# Built by Hari - MIT License
# Game Mode's ONE admin step. Lives in ProgramData\PCManager\trusted (admin-only, copied there by trust-setup.ps1) and is the ONLY thing the app elevates:
#   powershell -File <trusted>\gm-run.ps1 -Action Pause|Resume
# It re-verifies the folder (owner, no links, nobody else can write), checks GameModeUpdates.ps1 against the pin written at setup, then runs it. The action is a
# two-value enum: nothing else from the app or the user's profile reaches this process. Exit 6 = the anchor is not trusted.
param([Parameter(Mandatory)][ValidateSet('Pause', 'Resume')][string]$Action)
# PSModulePath hardening: an elevated process inherits the USER's PSModulePath, so a user-writable module could shadow Get-Acl and run as administrator. Pin the system modules, switch autoloading off, import by absolute path.
$env:PSModulePath = "$([Environment]::GetFolderPath('System'))\WindowsPowerShell\v1.0\Modules"; $PSModuleAutoLoadingPreference = 'None'
foreach ($m in 'Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Security') { Import-Module -Name "$([Environment]::GetFolderPath('System'))\WindowsPowerShell\v1.0\Modules\$m\$m.psd1" -ErrorAction Stop }
# ---- shared trust check (identical in gm-run.ps1, fix-run.ps1 and trust-setup.ps1; a test keeps them in step) ----
$TrustedSids = @('S-1-5-32-544', 'S-1-5-18', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')   # Administrators, SYSTEM, TrustedInstaller
$WriteMask = [int64]1342177280 + 852310   # GenericAll/GenericWrite + WriteData, AppendData, WriteEA, DeleteChild, WriteAttributes, Delete, ChangePermissions, TakeOwnership
function Test-TrustedItem([string]$Path) {
    # $null = trusted, otherwise the reason: no link, owner Administrators/SYSTEM/TrustedInstaller, and no allow-rule that lets anyone else write, delete or re-ACL it
    $i = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) { return "link: $Path" }
    $acl = Get-Acl -LiteralPath $Path
    $own = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if ($TrustedSids -notcontains $own) { return "not owned by an administrator: $Path" }
    foreach ($r in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($r.AccessControlType -ne 'Allow' -or ($r.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { continue }   # inherit-only entries (CREATOR OWNER) do not apply to this item; its children are checked on their own
        if (([int64]$r.FileSystemRights -band 0xFFFFFFFFL -band $WriteMask) -ne 0 -and $TrustedSids -notcontains $r.IdentityReference.Value) { return "writable by $($r.IdentityReference.Value): $Path" }
    }
    return $null
}
function Test-TrustedDir([string]$Root) {
    # the parent (ProgramData\PCManager) and every folder and file below Root must pass; anything else = the anchor is not trusted and nothing is run
    $bad = Test-TrustedItem (Split-Path -Parent $Root); if ($bad) { return $bad }
    $bad = Test-TrustedItem $Root; if ($bad) { return $bad }
    $n = 0
    foreach ($e in (Get-ChildItem -LiteralPath $Root -Recurse -Force -ErrorAction Stop)) {
        if ((++$n) -gt 5000) { return 'too many entries' }
        $bad = Test-TrustedItem $e.FullName; if ($bad) { return $bad }
    }
    return $null
}
function Get-CanonHash([string]$Path) {
    $b = [IO.File]::ReadAllBytes($Path); $lat = [Text.Encoding]::GetEncoding(28591); $b = $lat.GetBytes($lat.GetString($b).Replace([string][char]13 + [string][char]10, [string][char]10))
    return [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-', '')
}
# ---- end shared trust check ----
$ErrorActionPreference = 'Stop'
$rc = 4
try {
    $root = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'PCManager\trusted'
    $bad = Test-TrustedDir $root
    if ($bad) { $rc = 6; throw "the admin anchor is not trusted ($bad); nothing was run" }
    $pins = Get-Content -LiteralPath (Join-Path $root 'pins.json') -Raw | ConvertFrom-Json
    $f = Join-Path $root 'gm\GameModeUpdates.ps1'
    $want = [string]$pins.'gm/GameModeUpdates.ps1'
    if ($want -notmatch '^[0-9A-F]{64}$' -or (Get-CanonHash $f) -ne $want) { $rc = 6; throw 'hash mismatch: the Game Mode script does not match its pin; nothing was run' }
    $ps = Join-Path ([Environment]::GetFolderPath('Windows')) 'System32\WindowsPowerShell\v1.0\powershell.exe'
    & $ps -NoProfile -ExecutionPolicy Bypass -File $f -Action $Action
    $rc = $LASTEXITCODE
} catch { if ($rc -eq 4) { $rc = 4 } }
exit $rc
