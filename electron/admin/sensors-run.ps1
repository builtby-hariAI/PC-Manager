# Built by Hari - MIT License
# The sensor collector's ONE admin step (install or remove). Lives in ProgramData\PCManager\trusted (admin-only, copied there by trust-setup.ps1) and is
# the ONLY thing the app elevates for detailed sensors:
#   powershell -File <trusted>\sensors-run.ps1 -Action Install|Remove
# It re-verifies the trusted folder (owner, no links, nobody else can write), checks every telemetry file against the pin written at setup, then
#   Install: copies the collector into C:\Program Files\PCManager\telemetry (admin-only), writes a launcher that clears the inherited environment (run-collector.cmd)
#            and the hidden starter for it (run-collector.vbs, run by System32\wscript.exe), and registers (replacing any old one)
#            the scheduled task PCManager-Sensors (ON DEMAND ONLY: no logon trigger, nothing starts at sign-in; the app runs it while its window is open).
#   Remove:  stops and unregisters the task and deletes C:\Program Files\PCManager\telemetry. The collected history (ProgramData\PCManager\telemetry) is kept.
# The action is a two-value enum: nothing else from the app or the user's profile reaches this process.
# Exit codes: 0 done, 4 failed, 6 the anchor is not trusted / a pin does not match (nothing was changed), 7 PowerShell 7 is not installed (Install only),
#   8 the person who uses the app is not an administrator on this PC (Install only; the collector needs an administrator's rights to read the sensors).
# Every step and error is written to ProgramData\PCManager\logs\sensor-setup.log (admin-only folder, Users may read).
# NOTE: variable names are case-insensitive: never assign to a parameter name ($action IS $Action, which only accepts Install/Remove).
param([Parameter(Mandatory)][ValidateSet('Install', 'Remove')][string]$Action, [string]$UserSid = '')
# PSModulePath hardening: an elevated process inherits the USER's PSModulePath, so a user-writable module could shadow Get-Acl and run as administrator. Pin the system modules, switch autoloading off, import by absolute path.
$env:PSModulePath = "$([Environment]::GetFolderPath('System'))\WindowsPowerShell\v1.0\Modules"; $PSModuleAutoLoadingPreference = 'None'
foreach ($m in 'Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Security', 'ScheduledTasks', 'CimCmdlets') { Import-Module -Name "$([Environment]::GetFolderPath('System'))\WindowsPowerShell\v1.0\Modules\$m\$m.psd1" -ErrorAction Stop }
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
    & $Icacls $Path /setowner '*S-1-5-32-544' /C /Q | Out-Null
    $sec = New-Object System.Security.AccessControl.DirectorySecurity
    $sec.SetAccessRuleProtection($true, $false)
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
function Test-IsLink([string]$Path) { (Test-Path -LiteralPath $Path) -and ((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) }
# the collector's launcher: the on-demand task runs with the USER's environment (HKCU\Environment can inject DOTNET_STARTUP_HOOKS, CORECLR_PROFILER ...), so the launcher
# first deletes EVERY inherited variable and sets a small fixed one, then starts the pinned pwsh.exe with the pinned collector.ps1
function New-CollectorLauncher([string]$Pwsh, [string]$CodeDir, [string]$WinDir, [string]$PfDir, [string]$PdDir, [string]$TmpDir, [string]$StoreArch = '') {
    $blocked = 'DOTNET_STARTUP_HOOKS', 'DOTNET_ADDITIONAL_DEPS', 'DOTNET_SHARED_STORE', 'DOTNET_ROOT', 'COR_ENABLE_PROFILING', 'COR_PROFILER', 'COR_PROFILER_PATH', 'CORECLR_ENABLE_PROFILING', 'CORECLR_PROFILER', 'CORECLR_PROFILER_PATH', 'CORECLR_PROFILER_PATH_32', 'CORECLR_PROFILER_PATH_64', 'COMPlus_ReadyToRun', 'COMPlus_EnableDiagnostics', 'PSModulePath', 'PATHEXT', 'PSExecutionPolicyPreference'
    $L = @('@echo off', 'rem Built by Hari - MIT License. Written by sensors-run.ps1 into the admin-only code folder; do not edit.',
        'setlocal DisableDelayedExpansion',
        'for /f "delims==" %%V in (''set'') do set "%%V="')
    foreach ($b in $blocked) { $L += "set `"$b=`"" }
    $L += @("set `"SystemRoot=$WinDir`"", "set `"windir=$WinDir`"", "set `"SystemDrive=$($WinDir.Substring(0, 2))`"", "set `"ComSpec=$WinDir\System32\cmd.exe`"",
        "set `"PATH=$WinDir\System32;$WinDir;$WinDir\System32\Wbem;$WinDir\System32\WindowsPowerShell\v1.0;$([IO.Path]::GetDirectoryName($Pwsh))`"",
        'set "PATHEXT=.COM;.EXE;.BAT;.CMD"',
        "set `"PSModulePath=$PfDir\PowerShell\Modules;$([IO.Path]::GetDirectoryName($Pwsh))\Modules;$WinDir\System32\WindowsPowerShell\v1.0\Modules`"",
        "set `"ProgramFiles=$PfDir`"", "set `"ProgramData=$PdDir`"", "set `"ALLUSERSPROFILE=$PdDir`"", "set `"TEMP=$TmpDir`"", "set `"TMP=$TmpDir`"",
        'set "DOTNET_GCgen0size=0x400000"', 'set "DOTNET_CLI_TELEMETRY_OPTOUT=1"', 'set "POWERSHELL_TELEMETRY_OPTOUT=1"',
        "set `"PWSH=$Pwsh`"")
    # PowerShell 7 from the Microsoft Store lives in a versioned WindowsApps folder (TrustedInstaller-owned) that changes on every update: when the pinned one
    # is gone, take the current package name from the machine's package repository (HKLM, admin-only; the folder itself cannot be listed) - same rule as at install
    if ($StoreArch) {
        $q = "'^`"`"$WinDir\System32\reg.exe`" query `"HKLM\SOFTWARE\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\PackageRepository\Packages`" /k /f `"Microsoft.PowerShell_`" ^| `"$WinDir\System32\findstr.exe`" /r /e /c:`"Microsoft\.PowerShell_[0-9.]*_$($StoreArch)__8wekyb3d8bbwe`"^`"'"
        $L += "if not exist `"%PWSH%`" for /f `"delims=`" %%K in ($q) do if exist `"$PfDir\WindowsApps\%%~nxK\pwsh.exe`" set `"PWSH=$PfDir\WindowsApps\%%~nxK\pwsh.exe`""
    }
    $L += @("`"%PWSH%`" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$CodeDir\collector.ps1`" %*", 'exit /b %ERRORLEVEL%')
    return ($L -join "`r`n") + "`r`n"
}
# ---- hidden task launcher (identical in sensors-run.ps1 and ElevatedInstall.ps1; a test keeps them in step) ----
# The task's action: System32\wscript.exe //B //Nologo //E:VBScript <code>\run-collector.vbs. It starts the .cmd launcher with NO window (style 0) and waits for it
# (True), so the task stays Running while the collector runs. (conhost.exe --headless exits at once and runs nothing on Windows 10 19045.) Every path is
# baked in here (no arguments): DataDir included. The collector gets -StopWithLauncher and exits by itself as soon as this wscript.exe is gone, which is
# what `schtasks /end` ends (only the task's top process).
function New-CollectorVbs([string]$WinDir, [string]$Launcher, [string]$DataDir) {
    $cmd = '"' + "$WinDir\System32\cmd.exe" + '" /d /c ""' + $Launcher + '" -DataDir "' + $DataDir + '" -StopWithLauncher"'
    $L = @("' Built by Hari - MIT License. Written into the admin-only code folder by the elevated setup; do not edit.", 'Option Explicit',
        ('WScript.Quit CreateObject("WScript.Shell").Run("' + $cmd.Replace('"', '""') + '", 0, True)'))
    return ($L -join "`r`n") + "`r`n"
}
function Get-CollectorTaskArgument([string]$Vbs) { return "//B //Nologo //E:VBScript `"$Vbs`"" }
# ---- end hidden task launcher ----
# is this account (SID) an administrator on this PC? The person who approved the prompt with their OWN account is (their elevated token is an administrator's).
# Otherwise (a standard user, someone else's admin password typed into the prompt) it must be a member of the local Administrators group, directly or through a group.
function Test-LocalAdmin([string]$Sid) {
    if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -eq $Sid) { return $true }
    try {
        Add-Type -AssemblyName System.DirectoryServices.AccountManagement
        $ctx = New-Object DirectoryServices.AccountManagement.PrincipalContext([DirectoryServices.AccountManagement.ContextType]::Machine)
        $g = [DirectoryServices.AccountManagement.GroupPrincipal]::FindByIdentity($ctx, [DirectoryServices.AccountManagement.IdentityType]::Sid, 'S-1-5-32-544')
        foreach ($m in $g.GetMembers($true)) { if ($m.Sid -and $m.Sid.Value -eq $Sid) { return $true } }
    } catch { }
    return $false
}
$ErrorActionPreference = 'Stop'
$rc = 4
try {
    $me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'not running as administrator; nothing was changed' }
    Write-SetupLog 'INFO' "start: $Action"
    # NOT $env:*: an elevated process started through UAC inherits the USER's environment, so every system folder comes from the shell API
    $pf = [IO.Path]::GetFullPath([Environment]::GetFolderPath('ProgramFiles')).TrimEnd('\')
    $winDir = [IO.Path]::GetFullPath([Environment]::GetFolderPath('Windows')).TrimEnd('\')
    $pd = [IO.Path]::GetFullPath([Environment]::GetFolderPath('CommonApplicationData')).TrimEnd('\')
    $root = Join-Path $pd 'PCManager\trusted'
    $bad = Test-TrustedDir $root
    if ($bad) { $rc = 6; throw "the admin anchor is not trusted ($bad); nothing was changed" }
    $code = Join-Path $pf 'PCManager\telemetry'
    $dataDir = Join-Path $pd 'PCManager\telemetry'
    $TaskName = 'PCManager-Sensors'
    $SafePath = '^[A-Za-z0-9 _.:()\\-]+$'   # these paths are written into a .cmd launcher and a task argument: no % ^ & " or other cmd metacharacters
    foreach ($x in @($pf, $winDir, $pd, $code, $dataDir)) { if ($x -notmatch $SafePath) { throw "path has characters that are not allowed: $x" } }

    # stop the collector in both actions (never leave an elevated poller behind)
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process -Filter "Name='pwsh.exe'" | Where-Object { $_.CommandLine -match 'PCManager\\telemetry\\collector\.ps1' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

    if ($Action -eq 'Remove') {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $code) {
            if (Test-IsLink $code) { throw "refusing to remove a link: $code" }
            Remove-Item -LiteralPath $code -Recurse -Force
        }
        $rc = 0
    } else {
        # PowerShell 7: an ABSOLUTE binary in an admin-only folder, never a PATH lookup
        $pwsh = $null
        # the task must run as an administrator: the collector loads the sensor driver and writes the admin-only data folder. A standard user would get a task
        # that never reads anything, so refuse clearly instead (before anything is changed).
        if ($UserSid -and -not (Test-LocalAdmin $UserSid)) { $rc = 8; throw 'the account that uses PC Manager is not an administrator on this PC' }
        $pwsh = $null; $storeArch = ''
        foreach ($c in @((Join-Path $pf 'PowerShell\7\pwsh.exe'), (Join-Path $pf 'PCManager\pwsh\pwsh.exe'))) { if (Test-Path -LiteralPath $c -PathType Leaf) { $pwsh = $c; break } }
        if (-not $pwsh) {
            # PowerShell 7 from the Microsoft Store (winget installs it there too): Program Files\WindowsApps\<package>, owned by TrustedInstaller/SYSTEM.
            # The WindowsApps folder itself cannot be listed (not even by an administrator), so the installed packages come from the machine's package
            # repository (HKLM, admin-only). Only the key NAME is used, and only when it is exactly a PowerShell 7+ package; the folder and pwsh.exe must
            # then pass the same owner/ACL check as everything else. Newest version first.
            $apps = Join-Path $pf 'WindowsApps'
            $repo = 'HKLM:\SOFTWARE\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\PackageRepository\Packages'
            $cands = @(Get-ChildItem -LiteralPath $repo -ErrorAction SilentlyContinue | ForEach-Object { $_.PSChildName } | Where-Object { $_ -match '^Microsoft\.PowerShell_([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)_(x64|arm64)__8wekyb3d8bbwe$' -and [int]($_.Split('_')[1].Split('.')[0]) -ge 7 } | Sort-Object { [version]$_.Split('_')[1] } -Descending)
            foreach ($n in $cands) {
                $d = Join-Path $apps $n; $c = Join-Path $d 'pwsh.exe'
                if ((Test-Path -LiteralPath $c -PathType Leaf) -and -not (Test-TrustedItem $d) -and -not (Test-TrustedItem $c)) { $pwsh = $c; $storeArch = $n.Split('_')[2]; break }
            }
        }
        if (-not $pwsh -or $pwsh -notmatch $SafePath) { $rc = 7; throw 'PowerShell 7 is not installed' }
        Write-SetupLog 'INFO' "PowerShell 7: $pwsh"
        # every telemetry file in the trusted folder must match the pin written at setup
        $pins = Get-Content -LiteralPath (Join-Path $root 'pins.json') -Raw | ConvertFrom-Json
        $names = @($pins.PSObject.Properties.Name | Where-Object { $_ -like 'telemetry/*' })
        if ($names -notcontains 'telemetry/collector.ps1') { $rc = 6; throw 'the collector is not in the trusted folder; run the setup again' }
        foreach ($n in $names) {
            if ($n -notmatch '^telemetry/(lib/)?[A-Za-z0-9_.-]+$') { $rc = 6; throw "bad pinned name: $n" }
            $f = Join-Path $root ($n -replace '/', '\')
            $want = [string]$pins.$n
            if ($want -notmatch '^[0-9A-F]{64}$' -or -not (Test-Path -LiteralPath $f -PathType Leaf) -or (Get-CanonHash $f) -ne $want) { $rc = 6; throw "hash mismatch: $n; nothing was installed" }
        }
        # fresh code folder
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
        $parent = Join-Path $pf 'PCManager'
        if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent | Out-Null }
        if (Test-IsLink $parent) { throw "refusing a link: $parent" }
        if (Test-Path -LiteralPath $code) { if (Test-IsLink $code) { throw "refusing a link: $code" }; Remove-Item -LiteralPath $code -Recurse -Force }
        New-Item -ItemType Directory -Force -Path (Join-Path $code 'lib') | Out-Null
        foreach ($n in $names) {
            Copy-Item -LiteralPath (Join-Path $root ($n -replace '/', '\')) -Destination (Join-Path $code (($n -replace '^telemetry/', '') -replace '/', '\')) -Force
        }
        foreach ($n in $names) {
            $h = Get-CanonHash (Join-Path $code (($n -replace '^telemetry/', '') -replace '/', '\'))
            if ($h -ne [string]$pins.$n) { throw "copy does not match its pin: $n" }
        }
        $tmpDir = Join-Path $parent 'tmp'
        New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
        $launcher = Join-Path $code 'run-collector.cmd'
        [IO.File]::WriteAllText($launcher, (New-CollectorLauncher $pwsh $code $winDir $pf $pd $tmpDir $storeArch), [Text.Encoding]::ASCII)
        $vbs = Join-Path $code 'run-collector.vbs'
        [IO.File]::WriteAllText($vbs, (New-CollectorVbs $winDir $launcher $dataDir), [Text.Encoding]::ASCII)
        Get-ChildItem -LiteralPath $code -Recurse -File | Unblock-File
        foreach ($p in @($parent, $code, $launcher, $vbs)) { $b = Test-TrustedItem $p; if ($b) { throw "not trusted after copy: $b" } }
        # the data folder is written by the elevated collector: admin-owned, Users read only. Anything else there is moved aside, never followed.
        if (Test-Path -LiteralPath $dataDir) {
            $it = Get-Item -LiteralPath $dataDir -Force
            if (($it.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $it.PSIsContainer -or (Test-TrustedItem $dataDir)) {
                Move-Item -LiteralPath $dataDir -Destination ("$dataDir.untrusted-" + [guid]::NewGuid().ToString('N').Substring(0, 8)) -ErrorAction Stop
            }
        }
        if (-not (Test-Path -LiteralPath $dataDir)) { New-Item -ItemType Directory -Path $dataDir | Out-Null }
        Set-AdminOnlyAcl $dataDir
        # the task: runs the admin-only launcher with the user's own highest rights; no trigger of any kind
        # the task belongs to the person who uses the app: the app (not elevated) passes their SID. A standard user who approved with ANOTHER admin account would otherwise get the task under that admin.
        # Absent = this process's own identity (the old behaviour). Present but not a local / domain account SID that resolves = refuse.
        if ($UserSid) {
            if ($UserSid -notmatch '^S-1-5-21-[0-9]+-[0-9]+-[0-9]+-[0-9]+$') { throw 'bad user id' }
            $user = (New-Object Security.Principal.SecurityIdentifier($UserSid)).Translate([Security.Principal.NTAccount]).Value
        } else { $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name }
        if ($user -notmatch '^[A-Za-z0-9._ \\@-]{1,100}$') { throw 'user name' }
        # hidden through wscript + run-collector.vbs (see New-CollectorVbs). Register -Force after the Unregister above: an old task (the conhost --headless
        # action that never ran on Windows 10) is always replaced by this one.
        $taskAction = New-ScheduledTaskAction -Execute "$winDir\System32\wscript.exe" -Argument (Get-CollectorTaskArgument $vbs) -WorkingDirectory $code
        $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
        $settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -Priority 7
        Register-ScheduledTask -TaskName $TaskName -Description 'PC Manager hardware telemetry collector (read-only sensors), on demand: started by the app while it is open.' -Action $taskAction -Principal $principal -Settings $settings -Force | Out-Null
        $rc = 0
    }
} catch { if ($rc -eq 0) { $rc = 4 }; Write-SetupLog 'ERROR' $_.Exception.Message }
finally { Write-SetupLog 'INFO' "exit $rc"; Save-SetupLog }
exit $rc
