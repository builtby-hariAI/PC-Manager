# PC Manager add-on: "Inbox" page (inbox.js). {{OWNER_PLAIN}} drops or picks ANY files; they are saved to <Developer>\Inbox.
# The Inbox folder sits inside the Developer folder, so it inherits its private ACL. Its path comes from $State.DevDir
# (resolved from the script location), never from a fixed drive letter.
#
# Routes (all after the shell's Host/Origin/X-HG-Token checks; loopback only like every other route):
#   GET  /api/inbox/list                    -> { ok, folder, freeBytes, maxBytes, chunkBytes, items:[{ name, size, ext, modified }] }
#   POST /api/inbox/begin  { name, total }  -> { ok, u, name, chunkBytes }  checks the size (20 GB max) and free space, makes an empty .part
#   POST /api/inbox/upload?u=<id>&off=<n>   raw bytes of one piece (up to 64 MB). The shell does NOT read this body (Read-HGBody skips this
#        one route): it is copied straight from the request stream into <Inbox>\.uploading\<id>.part, never held in memory.
#        The last piece moves the finished file into the Inbox under a clean, unique name.  -> { ok, done, received, name }
#   POST /api/inbox/cancel { u }            -> drops an unfinished upload (its own .part scratch file only)
#   POST /api/inbox/open   { name }         -> opens with the default app. Programs and scripts are refused: nothing uploaded is ever run from here.
#   POST /api/inbox/reveal { name }         -> File Explorer with the file selected
#   POST /api/inbox/remove { name }         -> Recycle Bin only, never a permanent delete (refused if the Recycle Bin could not take it)
#   POST /api/inbox/folder                  -> opens the Inbox folder in File Explorer
# Names: only a plain file name is accepted for open/reveal/remove (no \ / : .. device names). Upload names are cleaned the same way.

function Get-HGInboxDir {
    $d = Join-Path $State.DevDir 'Inbox'
    if (-not [IO.Directory]::Exists($d)) { [void][IO.Directory]::CreateDirectory($d) }
    [IO.Path]::GetFullPath($d).TrimEnd('\')
}
function Get-HGInboxPartDir {
    $p = Join-Path (Get-HGInboxDir) '.uploading'
    if (-not [IO.Directory]::Exists($p)) { $di = [IO.Directory]::CreateDirectory($p); try { $di.Attributes = $di.Attributes -bor [IO.FileAttributes]::Hidden } catch { } }
    $p
}
function Get-HGInboxMaxBytes { [long]20GB }
function Get-HGInboxChunkBytes { [long]32MB }
function Get-HGInboxChunkLimit { [long]64MB }
function Format-HGInboxGB([long]$b) { ([math]::Round($b / 1GB, 1)).ToString('0.0', [Globalization.CultureInfo]::InvariantCulture) + ' GB' }

# programs and scripts: never started from the Inbox (Show in folder still works)
function Get-HGInboxNoOpenExt {
    @('exe', 'com', 'bat', 'cmd', 'ps1', 'psm1', 'psd1', 'ps1xml', 'psc1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'msi', 'msp', 'mst', 'scr', 'pif', 'lnk', 'url',
      'hta', 'cpl', 'reg', 'jar', 'appx', 'appxbundle', 'msix', 'msixbundle', 'appinstaller', 'application', 'inf', 'scf', 'chm', 'gadget', 'msc', 'sys', 'dll',
      'ocx', 'py', 'pyw', 'settingcontent-ms', 'library-ms', 'search-ms', 'diagcab', 'xll', 'iqy', 'slk',
      'appref-ms', 'ws', 'wsc', 'sct', 'shb', 'shs', 'xbap', 'website', 'msu', 'psc2', 'ps2', 'ps2xml', 'mde', 'ade', 'adp')
}

# A safe plain file name: last path part only, no invalid or control characters, no device names, sane length.
function ConvertTo-HGInboxName([string]$raw) {
    $n = "$raw".Replace('/', '\')
    $i = $n.LastIndexOf('\'); if ($i -ge 0) { $n = $n.Substring($i + 1) }
    $bad = [IO.Path]::GetInvalidFileNameChars()
    $sb = New-Object Text.StringBuilder
    foreach ($ch in $n.ToCharArray()) { if ([int]$ch -lt 32 -or [int]$ch -eq 127 -or $bad -contains $ch) { continue }; [void]$sb.Append($ch) }
    $n = $sb.ToString().Trim().TrimEnd('.', ' ').Trim()
    if (-not $n) { $n = 'file' }
    $base = [IO.Path]::GetFileNameWithoutExtension($n); $ext = [IO.Path]::GetExtension($n)
    if (-not $base -or $ext.Length -gt 24) { $base = $n; $ext = '' }
    if ($base -match '\A(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])\z') { $base = '_' + $base }
    if ($base.Length -gt 180) { $base = $base.Substring(0, 180); if ([char]::IsHighSurrogate($base[$base.Length - 1])) { $base = $base.Substring(0, 179) }; $base = $base.TrimEnd('.', ' ') }
    $n = $base + $ext
    # a device name before the first dot (aux.tar.gz, "con .txt") is still a device on older Windows: never a plain file
    if ($n -match '\A(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])[ .]*(\.|\z)') { $n = '_' + $n }
    $n
}

# An existing Inbox file from a { name } body, or $null. Refuses anything that is not a plain name directly inside the Inbox.
function Resolve-HGInboxFile($body) {
    $n = $null; if ($body -and $body.name -is [string]) { $n = $body.name }
    if (-not $n -or $n.Length -gt 255 -or $n -match '[\\/:*?"<>|\x00-\x1f]' -or $n -eq '.' -or $n -eq '..' -or $n.StartsWith('.uploading')) { return $null }
    $dir = Get-HGInboxDir
    $full = $null; try { $full = [IO.Path]::GetFullPath((Join-Path $dir $n)) } catch { return $null }
    if (-not [string]::Equals([IO.Path]::GetDirectoryName($full), $dir, [StringComparison]::OrdinalIgnoreCase)) { return $null }
    if (-not [IO.File]::Exists($full)) { return $null }
    if (([IO.File]::GetAttributes($full) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $null }   # no links that point out of the Inbox
    $full
}

# unfinished uploads older than a day (tab closed mid-upload) are scratch data: cleared
function Clear-HGInboxStale {
    try {
        $pd = Join-Path (Get-HGInboxDir) '.uploading'
        if (-not [IO.Directory]::Exists($pd)) { return }
        $cut = (Get-Date).AddDays(-1)
        foreach ($f in ([IO.DirectoryInfo]$pd).GetFiles()) {
            if ($f.Name -match '\A[a-f0-9]{32}\.(part|json)\z' -and $f.LastWriteTime -lt $cut) { try { $f.Delete() } catch { } }
        }
    } catch { }
}

function Get-HGInboxList {
    $dir = Get-HGInboxDir
    Clear-HGInboxStale
    $items = New-Object System.Collections.ArrayList
    foreach ($f in (([IO.DirectoryInfo]$dir).GetFiles() | Sort-Object LastWriteTimeUtc -Descending)) {
        if (($f.Attributes -band ([IO.FileAttributes]::Hidden -bor [IO.FileAttributes]::System)) -ne 0) { continue }
        [void]$items.Add([ordered]@{ name = $f.Name; size = $f.Length; ext = $f.Extension.TrimStart('.').ToLowerInvariant(); modified = $f.LastWriteTime.ToString('s') })
    }
    $free = $null; try { $free = (New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($dir))).AvailableFreeSpace } catch { }
    [ordered]@{ ok = $true; folder = $dir; freeBytes = $free; maxBytes = (Get-HGInboxMaxBytes); chunkBytes = (Get-HGInboxChunkBytes); noOpen = @(Get-HGInboxNoOpenExt); items = @($items) }
}

function Start-HGInboxUpload($body) {
    if (-not $body -or -not ($body.name -is [string])) { return [ordered]@{ ok = $false; message = 'That file had no name.'; code = 400 } }
    [long]$total = -1; try { $total = [long]$body.total } catch { $total = -1 }
    if ($total -lt 0) { return [ordered]@{ ok = $false; message = 'That file size looks wrong.'; code = 400 } }
    $name = ConvertTo-HGInboxName $body.name
    if ($total -gt (Get-HGInboxMaxBytes)) { return [ordered]@{ ok = $false; message = "That file is $(Format-HGInboxGB $total). The Inbox takes files up to 20 GB each."; code = 413 } }
    $dir = Get-HGInboxDir
    $free = (New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($dir))).AvailableFreeSpace
    if ($free - $total -lt [long]1GB) { return [ordered]@{ ok = $false; message = "Not enough free space for this one. It needs $(Format-HGInboxGB $total) and only $(Format-HGInboxGB $free) is free. Clear some space and try again."; code = 507 } }
    $bytes = New-Object byte[] 16; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $u = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    $pd = Get-HGInboxPartDir
    [IO.File]::WriteAllText((Join-Path $pd "$u.json"), (ConvertTo-HGJson ([ordered]@{ name = $name; total = $total; started = (Get-Date).ToString('s') })), (New-Object Text.UTF8Encoding($false)))
    $fs = [IO.File]::Create((Join-Path $pd "$u.part")); $fs.Dispose()
    [ordered]@{ ok = $true; u = $u; name = $name; chunkBytes = (Get-HGInboxChunkBytes) }
}

# moves a finished .part into the Inbox: original name, or "name (2).ext", "name (3).ext" ... if taken
function Move-HGInboxPart([string]$part, [string]$name) {
    $dir = Get-HGInboxDir; $name = ConvertTo-HGInboxName $name
    $base = [IO.Path]::GetFileNameWithoutExtension($name); $ext = [IO.Path]::GetExtension($name)
    if (-not $base) { $base = $name; $ext = '' }
    for ($i = 1; $i -lt 10000; $i++) {
        $cand = if ($i -eq 1) { $name } else { "$base ($i)$ext" }
        $dest = Join-Path $dir $cand
        if ([IO.File]::Exists($dest) -or [IO.Directory]::Exists($dest)) { continue }
        try { [IO.File]::Move($part, $dest); return $dest } catch [IO.IOException] { if ([IO.File]::Exists($dest) -or [IO.Directory]::Exists($dest)) { continue }; throw }
    }
    throw 'no free name left'
}

function Invoke-HGInboxChunk($ctx) {
    $req = $ctx.Request; $q = $req.QueryString
    $u = "$($q['u'])"; [long]$off = -1
    if ($u -cnotmatch '\A[a-f0-9]{32}\z' -or -not [long]::TryParse("$($q['off'])", [ref]$off) -or $off -lt 0) { return [ordered]@{ ok = $false; message = 'Bad upload request.'; code = 400 } }
    $pd = Get-HGInboxPartDir; $part = Join-Path $pd "$u.part"; $metaP = Join-Path $pd "$u.json"
    if (-not [IO.File]::Exists($part) -or -not [IO.File]::Exists($metaP)) { return [ordered]@{ ok = $false; message = 'That upload was stopped. Try the file again.'; code = 404 } }
    $meta = [IO.File]::ReadAllText($metaP) | ConvertFrom-Json
    [long]$total = $meta.total
    [long]$len = $req.ContentLength64
    if ($len -lt 0 -or $len -gt (Get-HGInboxChunkLimit) -or ($off + $len) -gt $total) { return [ordered]@{ ok = $false; message = 'Bad upload piece.'; code = 400 } }
    $fs = $null
    try {
        $fs = New-Object IO.FileStream($part, [IO.FileMode]::Open, [IO.FileAccess]::Write, [IO.FileShare]::None, 1048576)
        if ($fs.Length -ne $off) { return [ordered]@{ ok = $false; message = 'The upload got out of step.'; received = $fs.Length; code = 409 } }
        [void]$fs.Seek($off, [IO.SeekOrigin]::Begin)
        if ($len -gt 0) {
            try { $req.InputStream.CopyTo($fs, 1048576); $fs.Flush() }
            catch {
                $full = ($_.Exception.HResult -band 0xFFFF) -in 0x70, 0x27   # disk full / handle disk full
                try { $fs.SetLength($off) } catch { }
                if ($full) { return [ordered]@{ ok = $false; message = 'The drive ran out of space. Clear some space and try again.'; code = 507 } }
                throw
            }
        }
        if ($fs.Length -ne ($off + $len)) { try { $fs.SetLength($off) } catch { }; return [ordered]@{ ok = $false; message = 'A piece of the file arrived incomplete.'; received = $off; code = 400 } }
    } finally { if ($fs) { $fs.Dispose() } }
    $have = $off + $len
    if ($have -lt $total) { return [ordered]@{ ok = $true; done = $false; received = $have } }
    $dest = Move-HGInboxPart $part "$($meta.name)"
    try { [IO.File]::Delete($metaP) } catch { }
    Write-HGLog ('inbox: saved a file of ' + (Format-HGInboxGB $total))
    [ordered]@{ ok = $true; done = $true; received = $have; name = [IO.Path]::GetFileName($dest) }
}

function Stop-HGInboxUpload($body) {
    $u = $null; if ($body -and $body.u -is [string]) { $u = $body.u }
    if (-not $u -or $u -cnotmatch '\A[a-f0-9]{32}\z') { return [ordered]@{ ok = $false; message = 'Bad upload id.'; code = 400 } }
    $pd = Join-Path (Get-HGInboxDir) '.uploading'
    foreach ($x in "$u.part", "$u.json") { $p = Join-Path $pd $x; if ([IO.File]::Exists($p)) { try { [IO.File]::Delete($p) } catch { } } }
    [ordered]@{ ok = $true; message = 'Upload stopped.' }
}

# ---- Recycle Bin (never a permanent delete)
function Get-HGInboxBinSrc {
@'
using System;
using System.Runtime.InteropServices;
public static class HGInboxBin {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct SHFILEOPSTRUCT { public IntPtr hwnd; public uint wFunc; public string pFrom; public string pTo; public ushort fFlags; [MarshalAs(UnmanagedType.Bool)] public bool fAnyOperationsAborted; public IntPtr hNameMappings; public string lpszProgressTitle; }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHFileOperation(ref SHFILEOPSTRUCT op);
    // FO_DELETE with ALLOWUNDO (Recycle Bin), NOCONFIRMATION, SILENT, NOERRORUI. WANTNUKEWARNING: Windows asks instead of ever deleting for good.
    public static int Recycle(string path) {
        var op = new SHFILEOPSTRUCT();
        op.wFunc = 3; op.pFrom = path + "\0\0";
        op.fFlags = (ushort)(0x0040 | 0x0010 | 0x0004 | 0x0400 | 0x4000);
        int r = SHFileOperation(ref op);
        if (r == 0 && op.fAnyOperationsAborted) return -1;
        return r;
    }
}
'@
}
# $false when the Recycle Bin on that drive is off or too small for the file (Windows would otherwise delete it for good)
function Test-HGInboxFitsBin([string]$full, [long]$size) {
    try {
        $dl = [IO.Path]::GetPathRoot($full).Substring(0, 2)
        $vol = Get-CimInstance Win32_Volume -Filter ("DriveLetter='" + $dl + "'") -ErrorAction Stop | Select-Object -First 1
        if (-not $vol) { return $true }
        $guid = $null; if ("$($vol.DeviceID)" -match '(\{[0-9A-Fa-f-]{36}\})') { $guid = $Matches[1] }
        $k = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\$guid"
        if ($guid -and (Test-Path -LiteralPath $k)) {
            $p = Get-ItemProperty -LiteralPath $k
            if ($p.NukeOnDelete -eq 1) { return $false }
            if ($p.MaxCapacity) { return ($size -le ([long]$p.MaxCapacity * 1MB)) }
        }
        return ($size -le [long]($vol.Capacity * 0.05))   # Windows default: about 5 percent of the drive
    } catch { return $true }   # unknown: WANTNUKEWARNING still stops a silent permanent delete
}
function Remove-HGInboxFile($body) {
    $full = Resolve-HGInboxFile $body
    if (-not $full) { return [ordered]@{ ok = $false; message = 'That file is not in the Inbox any more. Refresh the list.'; code = 404 } }
    $name = [IO.Path]::GetFileName($full); $size = ([IO.FileInfo]$full).Length
    if (-not (Test-HGInboxFitsBin $full $size)) { return [ordered]@{ ok = $false; message = "$name is too big for the Recycle Bin, so it was left alone. Use Show in folder if you really want it gone." } }
    if (-not ('HGInboxBin' -as [type])) { Add-Type -TypeDefinition (Get-HGInboxBinSrc) -ErrorAction Stop }
    $r = [HGInboxBin]::Recycle($full)
    if ($r -ne 0 -or [IO.File]::Exists($full)) { Write-HGLog "inbox: recycle returned $r"; return [ordered]@{ ok = $false; message = "Couldn't move $name to the Recycle Bin. Is it open in another app?" } }
    [ordered]@{ ok = $true; message = "$name is in the Recycle Bin." }
}

function Open-HGInboxFile($body, [string]$mode) {
    $full = Resolve-HGInboxFile $body
    if (-not $full) { return [ordered]@{ ok = $false; message = 'That file is not in the Inbox any more. Refresh the list.'; code = 404 } }
    $name = [IO.Path]::GetFileName($full)
    $explorer = Join-Path $env:WINDIR 'explorer.exe'
    if ($mode -eq 'reveal') { Start-Process -FilePath $explorer -ArgumentList ('/select,"' + $full + '"'); return [ordered]@{ ok = $true; message = "Showing $name in the Inbox folder..." } }
    $ext = [IO.Path]::GetExtension($full).TrimStart('.').ToLowerInvariant()
    if (-not $ext -or (Get-HGInboxNoOpenExt) -contains $ext) { return [ordered]@{ ok = $false; message = "$name is a program or script (or has no type), so it is never started from here. Use Show in folder." } }
    try { Start-Process -FilePath $full -ErrorAction Stop } catch { return [ordered]@{ ok = $false; message = "Windows has no app for this type of file yet. Use Show in folder." } }
    [ordered]@{ ok = $true; message = "Opening $name..." }
}

function Invoke-HGExtraRouteInbox($ctx, $method, $ep, $body) {
    if (-not $ep.StartsWith('inbox/', [StringComparison]::Ordinal)) { return $false }
    $send = { param($r) $code = 200; if ($r -is [System.Collections.IDictionary] -and $r.Contains('code')) { $c = $r['code']; if ($c -is [int]) { $code = $c; $r.Remove('code') } }; Send-HGJson $ctx $r $code }
    try {
        if ($method -eq 'GET' -and $ep -ceq 'inbox/list') { & $send (Get-HGInboxList); return $true }
        if ($method -eq 'POST') {
            switch -CaseSensitive ($ep) {
                'inbox/upload' { & $send (Invoke-HGInboxChunk $ctx); return $true }
                'inbox/begin'  { & $send (Start-HGInboxUpload $body); return $true }
                'inbox/cancel' { & $send (Stop-HGInboxUpload $body); return $true }
                'inbox/open'   { & $send (Open-HGInboxFile $body 'open'); return $true }
                'inbox/reveal' { & $send (Open-HGInboxFile $body 'reveal'); return $true }
                'inbox/remove' { & $send (Remove-HGInboxFile $body); return $true }
                'inbox/folder' { Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('"' + (Get-HGInboxDir) + '"'); & $send ([ordered]@{ ok = $true; message = 'Opening your Inbox folder...' }); return $true }
            }
        }
    } catch {
        Write-HGLog "inbox $method $ep : $($_.Exception.Message)"
        Send-HGJson $ctx @{ ok = $false; message = 'Something went wrong with the Inbox. Details are in server.log.' } 500; return $true
    }
    $false
}
