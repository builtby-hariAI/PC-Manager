# PC Manager - Storage endpoint snippet. Append to server-ext.ps1 (function library) and route it.
# Read-only: it only lists and measures files. The one file it writes is
#   <app>\telemetry\storage-history.csv  (one row per day of free space).
#
# Route (add inside Invoke-HGExtRoute, GET branch):
#   'storage' { Send-HGJson $ctx (Get-HGStorage ((Get-HGQuery $ctx 'refresh') -eq '1')); return }
#
# Response: { ok, generatedAt, scanMs, partial, cached, drives[], folders[], models[], types{}, history[] }

$HGStorWalkSrc = @'
using System;
using System.IO;
using System.Collections.Generic;
public class HGStorResult {
    public string Path; public long Bytes; public long Files; public bool Partial; public long Denied;
    public Dictionary<string, long> Children = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, long> Sub = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase);
}
public static class HGStorWalk {
    public static long[] Types = new long[6]; // video, images, games, models, code, other
    static readonly HashSet<string> Vid = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { ".mp4",".mkv",".mov",".avi",".webm",".m4v",".wmv",".flv",".mts",".m2ts",".ts" };
    static readonly HashSet<string> Img = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { ".jpg",".jpeg",".png",".gif",".bmp",".webp",".heic",".tif",".tiff",".raw",".cr2",".nef",".arw",".psd",".svg",".ico" };
    static readonly HashSet<string> Gam = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { ".pak",".vpk",".bundle",".assets",".ucas",".utoc",".bsa",".ba2",".wad",".forge",".rpf",".big",".gcf" };
    static readonly HashSet<string> Mdl = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { ".safetensors",".gguf",".ckpt",".pt",".pth",".onnx",".ggml" };
    static readonly HashSet<string> Cod = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { ".js",".mjs",".ts",".tsx",".jsx",".py",".pyc",".cs",".cpp",".c",".h",".hpp",".java",".go",".rs",".json",".md",".html",".css",".ps1",".psm1",".sh",".bat",".cmd",".vbs",".xml",".yml",".yaml",".toml",".lock",".ipynb",".sql",".rb",".php",".kt",".swift",".lua",".map" };
    public static void Reset() { Types = new long[6]; }
    static int Kind(string ext, bool inModels, bool inGames) {
        if (inModels) return 3;
        if (Mdl.Contains(ext)) return 3;
        if (Vid.Contains(ext)) return 0;
        if (Img.Contains(ext)) return 1;
        if (inGames || Gam.Contains(ext)) return 2;
        if (Cod.Contains(ext)) return 4;
        return 5;
    }
    struct Item { public string P; public string L1; public string Sub; public bool M; }
    // root: folder to measure. subRoot: optional nested folder (e.g. AI\Models) whose first-level children get their own totals.
    public static HGStorResult Walk(string root, string subRoot, bool gamesRoot, DateTime deadline) {
        var r = new HGStorResult(); r.Path = root;
        if (!Directory.Exists(root)) return r;
        string subNorm = string.IsNullOrEmpty(subRoot) ? null : subRoot.TrimEnd('\\') + "\\";
        var st = new Stack<Item>();
        st.Push(new Item { P = root, L1 = null, Sub = null, M = false });
        long n = 0;
        while (st.Count > 0) {
            if ((++n & 63) == 0 && DateTime.UtcNow > deadline) { r.Partial = true; break; }
            var it = st.Pop();
            IEnumerable<FileSystemInfo> en;
            try { en = new DirectoryInfo(it.P).EnumerateFileSystemInfos(); } catch { r.Denied++; continue; }
            try {
                foreach (var fsi in en) {
                    FileAttributes a;
                    try { a = fsi.Attributes; } catch { continue; }
                    if ((a & FileAttributes.ReparsePoint) != 0) continue; // junctions, symlinks, cloud placeholders
                    if ((a & FileAttributes.Directory) != 0) {
                        string l1 = it.L1 ?? fsi.Name;
                        string sub = it.Sub; bool m = it.M;
                        string full = fsi.FullName;
                        if (subNorm != null) {
                            if (sub == null && m) sub = fsi.Name;
                            if (!m && string.Equals(full.TrimEnd('\\') + "\\", subNorm, StringComparison.OrdinalIgnoreCase)) m = true;
                        }
                        st.Push(new Item { P = full, L1 = l1, Sub = sub, M = m });
                    } else {
                        long len = 0;
                        try { len = ((FileInfo)fsi).Length; } catch { continue; }
                        r.Bytes += len; r.Files++;
                        string key = it.L1 ?? "(files here)";
                        long cur; r.Children.TryGetValue(key, out cur); r.Children[key] = cur + len;
                        if (it.M) { string sk = it.Sub ?? "(files here)"; long sc; r.Sub.TryGetValue(sk, out sc); r.Sub[sk] = sc + len; }
                        Types[Kind(fsi.Extension, it.M, gamesRoot)] += len;
                    }
                }
            } catch { r.Denied++; }
        }
        return r;
    }
}
'@

function Invoke-HGStorageScan {
    $prof = [Environment]::GetFolderPath('UserProfile')
    $models = Join-Path $prof 'Developer\AI\Models'
    $targets = New-Object System.Collections.ArrayList
    foreach ($n in 'Developer', 'Downloads', 'Videos', 'Pictures', 'AppData\Local') {
        $sub = $null; if ($n -eq 'Developer') { $sub = $models }
        [void]$targets.Add(@{ drive = 'C:'; name = $n; path = (Join-Path $prof $n); sub = $sub; games = $false })
    }
    [void]$targets.Add(@{ drive = 'C:'; name = 'Games'; path = 'C:\Games'; sub = $null; games = $true })
    [void]$targets.Add(@{ drive = 'C:'; name = 'Program Files'; path = 'C:\Program Files'; sub = $null; games = $false })
    [void]$targets.Add(@{ drive = 'C:'; name = 'Program Files (x86)'; path = 'C:\Program Files (x86)'; sub = $null; games = $false })
    [void]$targets.Add(@{ drive = 'C:'; name = 'Windows'; path = 'C:\Windows'; sub = $null; games = $false })
    $DD = 'G:'; try { $DD = Get-HGDataDrive } catch { }   # data drive: {{GAMES_DRIVE}} before the move, D: after
    if (Test-Path -LiteralPath ($DD + '\')) {
        foreach ($d in @(Get-ChildItem -LiteralPath ($DD + '\') -Directory -Force -ErrorAction SilentlyContinue)) {
            if ($d.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
            if ($d.Name -in '$RECYCLE.BIN', 'System Volume Information') { continue }
            [void]$targets.Add(@{ drive = $DD; name = $d.Name; path = $d.FullName; sub = $null; games = $true })
        }
    }

    # Background runspace with a hard 60 s budget; the walker also stops itself at the deadline (partial results).
    $ps = [PowerShell]::Create()
    [void]$ps.AddScript({
        param($src, $targets)
        if (-not ('HGStorWalk' -as [type])) { Add-Type -TypeDefinition $src -Language CSharp }
        [HGStorWalk]::Reset()
        $deadline = [DateTime]::UtcNow.AddSeconds(55)
        $out = foreach ($t in $targets) {
            $r = [HGStorWalk]::Walk($t.path, $t.sub, [bool]$t.games, $deadline)
            [pscustomobject]@{ t = $t; r = $r }
        }
        [pscustomobject]@{ items = @($out); types = [HGStorWalk]::Types }
    }).AddArgument($HGStorWalkSrc).AddArgument($targets.ToArray())
    $h = $ps.BeginInvoke()
    $done = $h.AsyncWaitHandle.WaitOne(60000)
    $res = $null; $timedOut = -not $done
    if ($done) { try { $res = $ps.EndInvoke($h) | Select-Object -Last 1 } catch { } } else { try { $ps.Stop() } catch { } }
    $ps.Dispose()

    $folders = New-Object System.Collections.ArrayList; $modelsList = @(); $partial = $timedOut
    $types = [ordered]@{ video = 0; images = 0; games = 0; models = 0; code = 0; other = 0 }
    if ($res) {
        $k = 0; foreach ($key in @($types.Keys)) { $types[$key] = [int64]$res.types[$k]; $k++ }
        foreach ($x in $res.items) {
            $r = $x.r; $t = $x.t
            if (-not (Test-Path -LiteralPath $t.path)) { continue }
            if ($r.Partial) { $partial = $true }
            $kids = @($r.Children.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 40 | ForEach-Object { [ordered]@{ name = $_.Key; bytes = [int64]$_.Value } })
            [void]$folders.Add([ordered]@{ drive = $t.drive; name = $t.name; path = $t.path; bytes = [int64]$r.Bytes; files = [int64]$r.Files; partial = [bool]$r.Partial; denied = [int64]$r.Denied; children = $kids })
            if ($t.sub) { $modelsList = @($r.Sub.GetEnumerator() | Sort-Object Value -Descending | ForEach-Object { [ordered]@{ name = $_.Key; bytes = [int64]$_.Value } }) }
        }
    }
    @{ folders = @($folders); models = $modelsList; types = $types; partial = [bool]$partial }
}

function Get-HGStorageDrives {
    $live = $null
    try { $live = Read-HGJsonFile (Join-Path $State.Telemetry 'live.json') } catch { }
    $DD = 'G:'; try { $DD = Get-HGDataDrive } catch { }
    $meta = @{ 'C:' = @{ label = 'Main Drive'; kind = '1 TB NVMe' }; $DD = @{ label = 'Data'; kind = '1 TB SATA' } }
    foreach ($L in 'C:', $DD) {
        $di = $null; try { $di = New-Object IO.DriveInfo $L } catch { }
        if (-not $di -or -not $di.IsReady) { continue }
        $tele = $null
        if ($live -and $live.drives) { $tele = @($live.drives | Where-Object { @($_.letters) -contains $L }) | Select-Object -First 1 }
        [ordered]@{
            letter = $L; label = $meta[$L].label; kind = $meta[$L].kind; volume = $di.VolumeLabel
            totalBytes = [int64]$di.TotalSize; freeBytes = [int64]$di.AvailableFreeSpace; usedBytes = [int64]($di.TotalSize - $di.TotalFreeSpace)
            model = $(if ($tele) { $tele.name } else { $null }); temp = $(if ($tele) { $tele.temp } else { $null })
            lifePct = $(if ($tele) { $tele.lifePct } else { $null }); sparePct = $(if ($tele) { $tele.availableSparePct } else { $null })
            tbw = $(if ($tele) { $tele.tbw } else { $null })
        }
    }
}

function Update-HGStorageHistory($drives) {
    $f = Join-Path $State.Telemetry 'storage-history.csv'
    $today = (Get-Date).ToString('yyyy-MM-dd')
    $rows = @()
    try { if (Test-Path -LiteralPath $f) { $rows = @([IO.File]::ReadAllLines($f) | Select-Object -Skip 1 | Where-Object { $_ -match '^\d{4}-\d\d-\d\d,' }) } } catch { }
    if (-not ($rows | Where-Object { $_.StartsWith($today + ',') })) {
        $c = $drives | Where-Object { $_.letter -eq 'C:' }; $g = $drives | Where-Object { $_.letter -ne 'C:' } | Select-Object -First 1
        $gb = { param($v) if ($v -eq $null) { '' } else { [math]::Round($v / 1GB, 2).ToString([Globalization.CultureInfo]::InvariantCulture) } }
        $line = $today + ',' + (& $gb $c.freeBytes) + ',' + (& $gb $c.usedBytes) + ',' + (& $gb $g.freeBytes) + ',' + (& $gb $g.usedBytes)
        try {
            if (-not (Test-Path -LiteralPath $f)) { [IO.File]::WriteAllText($f, "date,c_free_gb,c_used_gb,g_free_gb,g_used_gb`r`n") }
            [IO.File]::AppendAllText($f, $line + "`r`n")
        } catch { }
        $rows += $line
    }
    $inv = [Globalization.CultureInfo]::InvariantCulture
    $num = { param($s) $o = 0.0; if ([double]::TryParse($s, [Globalization.NumberStyles]::Float, $inv, [ref]$o)) { $o } else { $null } }
    @($rows | Select-Object -Last 400 | ForEach-Object { $p = $_.Split(','); [ordered]@{ date = $p[0]; cFreeGB = (& $num $p[1]); cUsedGB = (& $num $p[2]); gFreeGB = (& $num $p[3]); gUsedGB = (& $num $p[4]) } })
}

function Get-HGStorage([bool]$refresh = $false) {
    $drives = @(Get-HGStorageDrives)           # cheap: always live
    $history = @(Update-HGStorageHistory $drives)   # @(): one row must still be a JSON array
    $c = $State.Cache['storage']
    $cached = $true
    if ($refresh -or -not $c -or ((Get-Date) - $c.at).TotalMinutes -ge 30) {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $scan = Invoke-HGStorageScan
        $sw.Stop()
        $c = @{ at = Get-Date; scan = $scan; ms = [int]$sw.ElapsedMilliseconds }
        $State.Cache['storage'] = $c; $cached = $false
    }
    [ordered]@{
        ok = $true; generatedAt = $c.at.ToString('o'); scanMs = $c.ms; cached = $cached; partial = $c.scan.partial
        drives = @($drives); folders = @($c.scan.folders); models = @($c.scan.models); types = $c.scan.types; history = $history
    }
}
