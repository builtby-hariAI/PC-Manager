# Built by Hari - MIT License
# The fix runner's ONE admin batch. Lives in ProgramData\PCManager\trusted (admin-only, copied there by trust-setup.ps1) and is the only thing the app elevates:
#   powershell -File <trusted>\fix-run.ps1 -Mode run|undo -RunId <yyyyMMdd_HHmmss> -ResultFile result.json -Plan <base64 JSON {steps:[{id,pairs}]}>
# The plan is only a REQUEST. Every id, script name and parameter name is checked against the trusted catalog.json (pinned at setup), values are plain-text only,
# and each script is hash-checked against its pin and run IN PLACE (the folder is admin-only, verified first, so nothing can be swapped). Backups and undo data
# live in the admin-only Program Files\PCManager\fix-runs\<RunId> folder.
param([Parameter(Mandatory)][ValidateSet('run', 'undo')][string]$Mode, [Parameter(Mandatory)][string]$RunId, [Parameter(Mandatory)][string]$ResultFile, [Parameter(Mandatory)][string]$Plan)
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
# The fix scripts run IN this elevated process, which inherited the USER's environment: give them the machine's real system folders, never the user's values,
# and call system tools by absolute path (never a PATH lookup).
$env:WINDIR = [Environment]::GetFolderPath('Windows'); $env:SystemRoot = [Environment]::GetFolderPath('Windows')
$env:ProgramData = [Environment]::GetFolderPath('CommonApplicationData'); $env:ALLUSERSPROFILE = [Environment]::GetFolderPath('CommonApplicationData')
$env:TEMP = Join-Path ([Environment]::GetFolderPath('Windows')) 'Temp'; $env:TMP = Join-Path ([Environment]::GetFolderPath('Windows')) 'Temp'
$Icacls = Join-Path ([Environment]::GetFolderPath('System')) 'icacls.exe'
$ErrorActionPreference = 'Stop'
$res = New-Object System.Collections.ArrayList
$run = $null
function Add-Row([string]$id, [bool]$ok, [string]$out) { [void]$res.Add([pscustomobject]@{ id = $id; ok = $ok; out = $out }) }
function Test-AdminDir([string]$d) {
    $i = Get-Item -LiteralPath $d -Force -ErrorAction Stop
    if (-not $i.PSIsContainer -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
    return ($TrustedSids -contains (Get-Acl -LiteralPath $d).GetOwner([Security.Principal.SecurityIdentifier]).Value)
}
try {
    if ($RunId -notmatch '^[0-9]{8}_[0-9]{6}$') { throw 'bad run id' }
    if ($ResultFile -notmatch '^result(-undo)?\.json$') { throw 'bad result file' }
    $root = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'PCManager\trusted'
    $pcm = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'PCManager'
    $run = Join-Path $pcm ('fix-runs\' + $RunId)
    # the run folder is made FIRST so that a refusal (untrusted anchor, forged plan, hash mismatch) is also reported back in its result file
    if ($Mode -eq 'undo') { if (-not (Test-AdminDir $run)) { throw 'no admin-owned fix-run folder for this run: nothing was undone' } }
    else {
        New-Item -ItemType Directory -Force -Path $run | Out-Null
        & $Icacls $run /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /C /Q | Out-Null
    }
    $bad = Test-TrustedDir $root
    if ($bad) { throw "the admin anchor is not trusted ($bad); nothing was run" }
    $pins = Get-Content -LiteralPath (Join-Path $root 'pins.json') -Raw | ConvertFrom-Json
    $catalog = (Get-Content -LiteralPath (Join-Path $root 'fixes\catalog.json') -Raw | ConvertFrom-Json).fixes
    $req = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Plan)) | ConvertFrom-Json
    # every step is checked against the TRUSTED catalog, never against what the app sent: the id must be a known admin fix, the script is the catalog's own
    $steps = @()
    foreach ($s in @($req.steps)) {
        $id = [string]$s.id
        if ($id -notmatch '^[a-z0-9-]+$') { throw 'bad fix id' }
        $fix = $catalog | Where-Object { $_.id -eq $id } | Select-Object -First 1
        if (-not $fix -or -not $fix.admin) { throw "not an admin fix: $id" }
        if ($Mode -eq 'undo') { if ($fix.undo.type -ne 'script') { throw "no script undo for $id" }; $script = [string]$fix.undo.script } else { $script = [string]$fix.script }
        if ($script -notmatch '^[A-Za-z0-9_-]+\.ps1$') { throw 'bad script name' }
        $allowed = @($fix.params)
        $splat = @{}
        if ($Mode -ne 'undo') {
            foreach ($p in @($s.pairs)) {
                $n = [string]$p[0]; $v = [string]$p[1]
                if ($n -notmatch '^[A-Za-z][A-Za-z0-9]*$' -or $allowed -notcontains $n) { throw "parameter not allowed: $n" }
                if ($v -match '[\r\n\0"`$;|&<>]') { throw "bad value for $n" }
                $splat[$n] = $v
            }
        }
        $steps += [pscustomobject]@{ id = $id; script = $script; splat = $splat }
    }
    if (-not $steps.Count) { throw 'no steps' }
    foreach ($n in (@('_common.ps1') + @($steps | ForEach-Object { $_.script }) | Select-Object -Unique)) {
        $want = [string]$pins.('fixes/' + $n)
        if ($want -notmatch '^[0-9A-F]{64}$' -or (Get-CanonHash (Join-Path $root ('fixes\' + $n))) -ne $want) { throw ('hash mismatch: ' + $n + ' does not match its pin; nothing was run') }
    }
    foreach ($s in $steps) {
        try {
            $bd = [IO.Path]::GetFullPath((Join-Path $run $s.id))
            if (-not $bd.StartsWith($run.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'undo folder is outside the run folder' }
            if ($Mode -eq 'undo' -and -not (Test-AdminDir $bd)) { throw 'no admin-owned undo data for this fix' }
            $call = $s.splat; $call['BackupDir'] = $bd
            $o = & (Join-Path $root ('fixes\' + $s.script)) @call *>&1 | Out-String
            Add-Row $s.id $true $o
        } catch { Add-Row $s.id $false $_.Exception.Message }
    }
} catch { Add-Row '*' $false $_.Exception.Message }
finally {
    if ($run -and (Test-Path -LiteralPath $run)) { ConvertTo-Json -InputObject @($res) -Compress | Set-Content -Encoding utf8 -LiteralPath (Join-Path $run $ResultFile) }
}
exit 0
