# Built by Hari - MIT License
# ONE-TIME (and after an app update) admin setup. Copies the admin scripts and the fix scripts into ProgramData\PCManager\trusted, an admin-owned folder that a
# normal user process cannot write, and records their SHA-256 pins there. Every later elevation runs ONLY from that folder (gm-run.ps1 / fix-run.ps1), so
# malware that edits the per-user app folder can no longer change what runs as administrator.
# Limit: this step itself trusts the app files as they are at this moment (the same trust as installing the app). It is only ever started by an explicit
# user action in PC Manager, never silently, and it refuses when a copy does not match the hash the app shipped.
param([Parameter(Mandatory)][string]$Spec, [ValidateSet('', 'SensorsInstall', 'SensorsRemove')][string]$After = '', [string]$UserSid = '', [switch]$CheckSpec)
# NOTE: PowerShell variable names are case-insensitive. Never assign to a name that is also a parameter ($spec IS $Spec, a [string]): that silently turned the
# parsed spec back into a string and made every setup fail with 'bad target'. A test refuses any such assignment in the elevated scripts.
# -CheckSpec: decode and validate the spec, print the forwarded sensors-run arguments as JSON, change nothing, exit 0 (tests; needs no elevation).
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
$Icacls = Join-Path ([Environment]::GetFolderPath('System')) 'icacls.exe'   # absolute: never a PATH lookup in an elevated process
function Set-AdminOnlyAcl([string]$Path) {
    & $Icacls $Path /setowner '*S-1-5-32-544' /C /Q | Out-Null          # enables the take-ownership privilege and makes Administrators the owner
    $sec = New-Object System.Security.AccessControl.DirectorySecurity    # a FRESH ACL: planted entries cannot survive
    $sec.SetAccessRuleProtection($true, $false)                          # inheritance off
    foreach ($r in @(@('S-1-5-32-544', 'FullControl'), @('S-1-5-18', 'FullControl'), @('S-1-5-32-545', 'ReadAndExecute'))) {
        $sec.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($r[0])), $r[1], 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
    }
    Set-Acl -LiteralPath $Path -AclObject $sec
}
# ---- setup log (identical in trust-setup.ps1 and sensors-run.ps1; a test keeps them in step) ----
# ProgramData\PCManager\logs\sensor-setup.log: an admin-only folder (Users may read), so the app can show the last error line after a failed setup.
# Only steps, exit codes and error messages; nothing from the user's profile. Lines are buffered and written only into a verified admin-owned folder.
$SetupLog = New-Object System.Collections.ArrayList
function Write-SetupLog([string]$Level, [string]$Text) { [void]$SetupLog.Add(('{0} {1} {2}: {3}' -f [DateTime]::Now.ToString('s'), $Level, (Split-Path -Leaf $PSCommandPath), ($Text -replace '[\r\n]+', ' '))) }
function Save-SetupLog {
    if ($CheckSpec) { return }
    try {
        if (-not $SetupLog.Count) { return }
        $p = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'PCManager'
        if (-not (Test-Path -LiteralPath $p) -or (Test-TrustedItem $p)) { return }
        $d = Join-Path $p 'logs'
        if ((Test-Path -LiteralPath $d) -and (Test-TrustedItem $d)) { Move-Item -LiteralPath $d -Destination ("$d.untrusted-" + [guid]::NewGuid().ToString('N').Substring(0, 8)) -ErrorAction Stop }
        if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Path $d | Out-Null; Set-AdminOnlyAcl $d }
        $f = Join-Path $d 'sensor-setup.log'
        if (Test-Path -LiteralPath $f) {
            $i = Get-Item -LiteralPath $f -Force
            if ($i.PSIsContainer -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return }
            if ($i.Length -gt 65536) { Remove-Item -LiteralPath $f -Force }
        }
        [IO.File]::AppendAllText($f, (($SetupLog -join "`r`n") + "`r`n"), (New-Object Text.UTF8Encoding($false)))
        $SetupLog.Clear()
    } catch { }
}
# ---- end setup log ----
# the arguments forwarded to sensors-run.ps1: an optional value is passed ONLY when it is set. (`-UserSid $UserSid` with an empty value makes Windows PowerShell
# drop the empty string, so sensors-run.ps1 failed with "Missing an argument for parameter 'UserSid'" = exit 1, which the app read as "declined".)
function Get-SensorsRunArgs([string]$After, [string]$UserSid) {
    $a = @('-Action', ($After -replace '^Sensors', ''))
    if ($UserSid) { $a += @('-UserSid', $UserSid) }
    return , $a
}
$ErrorActionPreference = 'Stop'
$rc = 4
try {
    $req = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Spec)) | ConvertFrom-Json   # NOT $spec: that is the [string] parameter $Spec
    $files = @($req.files)
    if (-not $files.Count -or $files.Count -gt 100) { throw 'bad file list' }
    foreach ($f in $files) {
        if ([string]$f.rel -notmatch '^(gm-run\.ps1|fix-run\.ps1|sensors-run\.ps1|(gm|fixes)/[A-Za-z0-9_.-]+|telemetry/(lib/)?[A-Za-z0-9_.-]+)$') { throw "bad target: $($f.rel)" }
        if ([string]$f.sha -notmatch '^[0-9A-F]{64}$') { throw "bad hash for $($f.rel)" }
        if (-not [IO.Path]::IsPathRooted([string]$f.src)) { throw "bad source for $($f.rel)" }
    }
    if ($UserSid -and $UserSid -notmatch '^S-1-5-21-[0-9]+-[0-9]+-[0-9]+-[0-9]+$') { throw 'bad user id' }
    $fwd = if ($After) { Get-SensorsRunArgs $After $UserSid } else { @() }
    if ($CheckSpec) {
        [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject @{ files = $files.Count; rels = @($files | ForEach-Object { [string]$_.rel }); forward = @($fwd) }))
        exit 0
    }
    $me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'not running as administrator (the Windows prompt was not approved); nothing was changed' }
    Write-SetupLog 'INFO' "start: $($files.Count) files, after '$After'"
    $parent = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'PCManager'
    $root = Join-Path $parent 'trusted'
    # anything not provably admin-owned is moved aside (never followed) and re-created; a trusted old folder is simply replaced
    if (Test-Path -LiteralPath $root) {
        $bad = Test-TrustedDir $root
        $aside = "$root.old-" + [guid]::NewGuid().ToString('N').Substring(0, 8)
        Move-Item -LiteralPath $root -Destination $aside -ErrorAction Stop
        if (-not $bad) { Remove-Item -LiteralPath $aside -Recurse -Force -ErrorAction SilentlyContinue }
    }
    if (Test-Path -LiteralPath $parent) {
        $bad = Test-TrustedItem $parent
        if ($bad) { Move-Item -LiteralPath $parent -Destination ("$parent.untrusted-" + [guid]::NewGuid().ToString('N').Substring(0, 8)) -ErrorAction Stop }
    }
    if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent | Out-Null; Set-AdminOnlyAcl $parent }
    New-Item -ItemType Directory -Path $root | Out-Null
    Set-AdminOnlyAcl $root
    $pins = [ordered]@{}
    foreach ($f in $files) {
        $dest = Join-Path $root ([string]$f.rel -replace '/', '\')
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
        Copy-Item -LiteralPath ([string]$f.src) -Destination $dest -Force
        $h = Get-CanonHash $dest
        if ($h -ne [string]$f.sha) { throw "hash mismatch: $($f.rel) is not what the app shipped; nothing was installed" }
        $pins[[string]$f.rel] = $h
    }
    Set-Content -LiteralPath (Join-Path $root 'pins.json') -Value (ConvertTo-Json -InputObject $pins) -Encoding UTF8
    $bad = Test-TrustedDir $root
    if ($bad) { throw "not trusted after setup: $bad" }
    $rc = 0
    Write-SetupLog 'INFO' 'trusted folder ready'
    # optional second step in the SAME elevated process (one UAC prompt): the sensors install/remove, run from the freshly verified trusted copy
    if ($After) {
        Save-SetupLog   # sensors-run.ps1 appends to the same log
        $ps = Join-Path ([Environment]::GetFolderPath('System')) 'WindowsPowerShell\v1.0\powershell.exe'
        & $ps -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'sensors-run.ps1') @fwd
        $rc = $LASTEXITCODE
        Write-SetupLog 'INFO' "sensors-run.ps1 exit $rc"   # its own ERROR line (the reason) stays the last one
    }
} catch { $rc = 4; Write-SetupLog 'ERROR' $_.Exception.Message }
finally { Write-SetupLog 'INFO' "exit $rc"; Save-SetupLog }
exit $rc
