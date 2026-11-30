<#
  PC Manager - quick benchmark (~60-70 s, offline, no installs). Windows PowerShell 5.1.
  CPU  : SHA256 of a fixed 1 MiB buffer, all logical cores (runspaces) for 20 s + single thread for 5 s. Score = hashes/s.
  Disk : 1 GiB temp file on C: (%TEMP%) and the data drive ({{GAMES_DRIVE}} or D:, \.bench-tmp), 4 MiB blocks, unbuffered + write-through; MB/s; files removed.
  GPU  : 15 s fp16 matmul TFLOPS with ComfyUI's embedded python (torch+CUDA) - skipped if GPU util > 30 % before start.
  Output: one JSON object on stdout; appended to results.json next to this script. Mutex Local\PCManager.Bench (one at a time).
  Usage: powershell.exe -NoProfile -ExecutionPolicy Bypass -File "...\app\bench\Run-Benchmark.ps1" [-SkipGpu] [-SkipDisk]
#>
param([switch]$SkipGpu, [switch]$SkipDisk)
$DD = $null; try { $DD = Get-Volume -ErrorAction Stop | Where-Object { $_.DriveType -eq 'Fixed' -and $_.DriveLetter -and $_.FileSystemLabel -in 'Data', 'Gaming' } | Select-Object -First 1 -ExpandProperty DriveLetter } catch { }
if (-not $DD) { foreach ($c in 'G', 'D') { if ((Test-Path -LiteralPath "$($c):\AI") -or (Test-Path -LiteralPath "$($c):\Riot Games")) { $DD = $c; break } } }
if (-not $DD) { $DD = 'G' }; $DD = "$($DD):".ToUpper()   # data drive (label Data, was Gaming on {{GAMES_DRIVE}}): {{GAMES_DRIVE}} before the move, D: after
$ErrorActionPreference = 'Stop'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$Results = Join-Path $Here 'results.json'
$Live = Join-Path (Split-Path -Parent $Here) 'telemetry\live.json'
$Py = Join-Path (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $Here))) 'AI\ComfyUI\python_embeded\python.exe'   # bench -> app -> Start Here -> Developer
$notes = New-Object System.Collections.Generic.List[string]

$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\PCManager.Bench', [ref]$created)
if (-not $created) { '{"ok":false,"error":"A benchmark is already running."}'; exit 2 }

$nvsmi = @("$env:WINDIR\System32\nvidia-smi.exe", "$env:ProgramFiles\NVIDIA Corporation\NVSMI\nvidia-smi.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
function NvQuery([string]$q) {
    if (-not $nvsmi) { return $null }
    try { $o = & $nvsmi "--query-gpu=$q" '--format=csv,noheader,nounits' '-i' '0' 2>$null; return ($o | Select-Object -First 1).Split(',') | ForEach-Object { [double]::Parse($_.Trim(), [Globalization.CultureInfo]::InvariantCulture) } } catch { return $null }
}
$script:cpuTMax = $null; $script:gpuTMax = $null
function Sample-Temps {
    try {
        $fi = Get-Item $Live -EA Stop
        if (((Get-Date) - $fi.LastWriteTime).TotalSeconds -lt 10) {
            $j = Get-Content $Live -Raw | ConvertFrom-Json
            foreach ($t in @($j.cpu.packageTemp, $j.cpu.ccdTemp)) { if ($t -gt 0) { if ($null -eq $script:cpuTMax -or $t -gt $script:cpuTMax) { $script:cpuTMax = [double]$t }; break } }
            if ($j.gpu.temp -gt 0 -and ($null -eq $script:gpuTMax -or $j.gpu.temp -gt $script:gpuTMax)) { $script:gpuTMax = [double]$j.gpu.temp }
            return
        }
    } catch { }
    $g = NvQuery 'temperature.gpu'
    if ($g -and ($null -eq $script:gpuTMax -or $g[0] -gt $script:gpuTMax)) { $script:gpuTMax = $g[0] }
}

try {
    # ---------------- CPU
    $hashJob = {
        param([int]$secs)
        $buf = New-Object byte[] 1048576
        for ($i = 0; $i -lt $buf.Length; $i++) { $buf[$i] = [byte]($i % 251) }   # fixed, deterministic data
        $sha = [System.Security.Cryptography.SHA256]::Create()
        $sw = [Diagnostics.Stopwatch]::StartNew(); $n = 0
        while ($sw.Elapsed.TotalSeconds -lt $secs) { [void]$sha.ComputeHash($buf); $n++ }
        [pscustomobject]@{ n = $n; s = $sw.Elapsed.TotalSeconds }
    }
    $threads = [Environment]::ProcessorCount
    $pool = [RunspaceFactory]::CreateRunspacePool(1, $threads); $pool.Open()
    $jobs = foreach ($i in 1..$threads) { $ps = [PowerShell]::Create(); $ps.RunspacePool = $pool; [void]$ps.AddScript($hashJob).AddArgument(20); @{ ps = $ps; h = $ps.BeginInvoke() } }
    while (@($jobs | Where-Object { -not $_.h.IsCompleted }).Count) { Sample-Temps; Start-Sleep -Milliseconds 1000 }
    $multi = 0.0
    foreach ($j in $jobs) { $r = $j.ps.EndInvoke($j.h); foreach ($x in $r) { $multi += $x.n / $x.s }; $j.ps.Dispose() }
    $pool.Close(); $pool.Dispose()
    $single = & $hashJob 5; $singleOps = $single.n / $single.s
    $notes.Add("CPU: SHA256 of 1 MiB buffer, $threads threads x 20 s, 1 thread x 5 s (ops = MiB hashed per s)")

    # ---------------- Disk
    function Test-Disk([string]$dir) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $file = Join-Path $dir ("hg-bench-" + [guid]::NewGuid().ToString('N') + '.tmp')
        $block = 4MB; $total = 1GB; $buf = New-Object byte[] $block
        (New-Object Random 42).NextBytes($buf)
        $NoBuf = [IO.FileOptions]0x20000000
        $res = @{ w = $null; r = $null; note = $null }
        try {
            $opt = [IO.FileOptions]::WriteThrough -bor $NoBuf
            try { $fs = [IO.FileStream]::new($file, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None, [int]$block, [IO.FileOptions]($opt)) } catch { $opt = [IO.FileOptions]::WriteThrough; $fs = [IO.FileStream]::new($file, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None, [int]$block, [IO.FileOptions]($opt)); $res.note = 'buffered' }
            $sw = [Diagnostics.Stopwatch]::StartNew()
            try { for ($o = 0; $o -lt $total; $o += $block) { $fs.Write($buf, 0, $block) }; $fs.Flush($true) }
            catch { $fs.Dispose(); Remove-Item $file -Force -EA 0; $opt = [IO.FileOptions]::WriteThrough; $res.note = 'buffered'
                    $fs = [IO.FileStream]::new($file, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None, [int]$block, [IO.FileOptions]($opt)); $sw.Restart()
                    for ($o = 0; $o -lt $total; $o += $block) { $fs.Write($buf, 0, $block) }; $fs.Flush($true) }
            $res.w = [math]::Round(($total / 1MB) / $sw.Elapsed.TotalSeconds, 0); $fs.Dispose()
            try { $fs = [IO.FileStream]::new($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None, [int]$block, [IO.FileOptions]($NoBuf)) } catch { $fs = [IO.FileStream]::new($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None, [int]$block, [IO.FileOptions]([IO.FileOptions]::SequentialScan)); $res.note = 'read may be cached' }
            $sw.Restart(); $rd = 0
            try { while (($n = $fs.Read($buf, 0, $block)) -gt 0) { $rd += $n } }
            catch { $fs.Dispose(); $fs = [IO.FileStream]::new($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None, [int]$block, [IO.FileOptions]([IO.FileOptions]::SequentialScan)); $res.note = 'read may be cached'; $sw.Restart(); $rd = 0; while (($n = $fs.Read($buf, 0, $block)) -gt 0) { $rd += $n } }
            $res.r = [math]::Round(($rd / 1MB) / $sw.Elapsed.TotalSeconds, 0); $fs.Dispose()
        } finally { try { $fs.Dispose() } catch { }; Remove-Item $file -Force -EA 0 }
        $res
    }
    $dC = $null; $dG = $null
    if (-not $SkipDisk) {
        if ((Get-PSDrive C).Free -gt 3GB) { $dC = Test-Disk $env:TEMP; if ($dC.note) { $notes.Add("Disk C: $($dC.note)") } } else { $notes.Add('Disk C: skipped (less than 3 GB free)') }
        if ((Test-Path ($DD + '\')) -and (Get-PSDrive $DD.TrimEnd(':')).Free -gt 3GB) {
            try { $dG = Test-Disk ($DD + '\.bench-tmp'); if ($dG.note) { $notes.Add("Disk $DD $($dG.note)") } } finally { Remove-Item ($DD + '\.bench-tmp') -Recurse -Force -EA 0 }
        } else { $notes.Add("Disk $DD skipped (drive missing or less than 3 GB free)") }
        $notes.Add('Disk: 1 GiB, 4 MiB blocks, unbuffered + write-through')
    } else { $notes.Add('Disk: skipped (-SkipDisk)') }
    Sample-Temps

    # ---------------- GPU
    $tflops = $null
    if ($SkipGpu) { $notes.Add('GPU: skipped (-SkipGpu)') }
    else {
        $u = NvQuery 'utilization.gpu'
        if ($u -and $u[0] -gt 30) { $notes.Add("GPU: skipped (GPU busy at $($u[0]) % - game or Game Mode running)") }
        elseif (-not (Test-Path $Py)) { $notes.Add('GPU: skipped (ComfyUI python not found)') }
        else {
            $pyFile = Join-Path $Here 'gpu_matmul.py'
            $psi = New-Object Diagnostics.ProcessStartInfo($Py, "-s `"$pyFile`" 15")
            $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
            $p = [Diagnostics.Process]::Start($psi)
            $errTask = $p.StandardError.ReadToEndAsync(); $outTask = $p.StandardOutput.ReadToEndAsync()
            $sw = [Diagnostics.Stopwatch]::StartNew()
            while (-not $p.HasExited -and $sw.Elapsed.TotalSeconds -lt 90) { Sample-Temps; Start-Sleep -Milliseconds 1000 }
            if (-not $p.HasExited) { try { $p.Kill() } catch { }; $notes.Add('GPU: timed out') }
            else {
                $line = ($outTask.Result -split "`n" | Where-Object { $_ -match '^\{' } | Select-Object -Last 1)
                try { $g = $line | ConvertFrom-Json; if ($g.ok) { $tflops = [math]::Round([double]$g.tflops, 1); $notes.Add("GPU: fp16 matmul $($g.n)x$($g.n), $($g.secs) s, $($g.device), torch $($g.torch)") } else { $notes.Add("GPU: skipped ($($g.error))") } }
                catch { $notes.Add('GPU: skipped (no result from python)') }
            }
        }
    }
    Sample-Temps

    $rec = [ordered]@{
        date = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
        cpuMulti = [math]::Round($multi, 1); cpuSingle = [math]::Round($singleOps, 1)
        diskC_readMBs = $(if ($dC) { $dC.r } else { $null }); diskC_writeMBs = $(if ($dC) { $dC.w } else { $null })
        diskG_readMBs = $(if ($dG) { $dG.r } else { $null }); diskG_writeMBs = $(if ($dG) { $dG.w } else { $null })
        gpuTFLOPS = $tflops
        notes = ($notes -join '; ')
        cpuTempMaxC = $script:cpuTMax; gpuTempMaxC = $script:gpuTMax
    }
    # Overall score (same formula as the server's Get-HGBenchScore): 1000 x geometric mean of result / reference,
    # reference = cpuMulti 6000, cpuSingle 1000, diskC read 3500 MB/s, diskC write 3000 MB/s, GPU 40 TFLOPS. Missing parts skipped.
    $ref = [ordered]@{ cpuMulti = 6000.0; cpuSingle = 1000.0; diskC_readMBs = 3500.0; diskC_writeMBs = 3000.0; gpuTFLOPS = 40.0 }
    $lsum = 0.0; $ln = 0
    foreach ($k in $ref.Keys) { $v = $rec[$k]; if ($null -ne $v -and [double]$v -gt 0) { $lsum += [math]::Log([double]$v / $ref[$k]); $ln++ } }
    $rec['score'] = $(if ($ln) { [int][math]::Round(1000 * [math]::Exp($lsum / $ln)) } else { $null })
    $all = @()
    # PS 5.1 ConvertFrom-Json emits a JSON array as ONE object: pipe it through ForEach-Object so it is not nested
    if (Test-Path $Results) { try { $all = @(Get-Content $Results -Raw | ConvertFrom-Json | ForEach-Object { $_ }) } catch { Copy-Item $Results "$Results.bad-$(Get-Date -Format yyyyMMddHHmmss)" } }
    $all += [pscustomobject]$rec
    # atomic write: temp file then replace, so a crash or power cut never leaves a half-written results.json
    $tmpRes = "$Results.tmp-$PID"
    [IO.File]::WriteAllText($tmpRes, (ConvertTo-Json -InputObject @($all) -Depth 4), (New-Object Text.UTF8Encoding($false)))
    if ([IO.File]::Exists($Results)) { [IO.File]::Replace($tmpRes, $Results, [NullString]::Value) } else { [IO.File]::Move($tmpRes, $Results) }
    ConvertTo-Json -InputObject ([pscustomobject]$rec) -Depth 4 -Compress
} finally {
    Remove-Item ($DD + '\.bench-tmp') -Recurse -Force -EA 0
    try { $mutex.ReleaseMutex() } catch { }; $mutex.Dispose()
}
