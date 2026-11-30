# PC Manager - Coding stats endpoint snippet (GET /api/codestats)
#
# For the agent wiring this into server.ps1:
#   1. Paste everything between the BEGIN and END markers near the other helper functions.
#   2. In the request router add a branch like the example at the bottom of this file.
#
# Rules this code keeps: read-only, offline, runs nothing except git.exe,
# every git call has a 5 second timeout and is killed if it runs over,
# results are cached for 5 minutes. Works on Windows PowerShell 5.1 and PowerShell 7.

# ---------------- BEGIN codestats ----------------
# Developer root: the helper's $State.DevDir when wired in, else three folders up from this file (gift-modules -> Tools -> Developer - Hari -> Developer)
$script:HGCodeStatsDev = if ($State -and $State.DevDir) { $State.DevDir } else { Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) }
$script:HGCodeStatsRoots = @(
    (Join-Path $script:HGCodeStatsDev 'Playground'),
    (Join-Path $script:HGCodeStatsDev 'Personal')
)
$script:HGCodeStatsCache = $null
$script:HGCodeStatsCacheAt = [datetime]::MinValue

function Get-HGGitExe {
    $c = Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) { return $c.Source }
    foreach ($p in @("$env:ProgramFiles\Git\cmd\git.exe", "${env:ProgramFiles(x86)}\Git\cmd\git.exe", "$env:LOCALAPPDATA\Programs\Git\cmd\git.exe")) {
        if ($p -and (Test-Path -LiteralPath $p)) { return $p }
    }
    return $null
}

# Runs git with a hard timeout. Returns stdout as a string, or $null on failure or timeout.
function Invoke-HGGit([string]$GitExe, [string]$Repo, [string[]]$GitArgs, [int]$TimeoutMs = 5000) {
    $quoted = @('-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=NUL', '-c', 'protocol.file.allow=never', '-C', $Repo, '-c', 'core.quotepath=off', '--no-pager') + $GitArgs | ForEach-Object {
        if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $GitExe
    $psi.Arguments = ($quoted -join ' ')
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'
    $psi.EnvironmentVariables['GIT_OPTIONAL_LOCKS'] = '0'
    $psi.EnvironmentVariables['GIT_CONFIG_NOSYSTEM'] = '1'
    $p = $null
    try {
        $p = [System.Diagnostics.Process]::Start($psi)
        $out = $p.StandardOutput.ReadToEndAsync()
        $null = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit($TimeoutMs)) {
            try { $p.Kill() } catch {}
            return $null
        }
        $p.WaitForExit()
        if ($p.ExitCode -ne 0) { return $null }
        return $out.Result
    } catch {
        if ($p -and -not $p.HasExited) { try { $p.Kill() } catch {} }
        return $null
    } finally {
        if ($p) { $p.Dispose() }
    }
}

function Find-HGGitRepos([string[]]$Roots, [int]$MaxDepth = 3) {
    $found = New-Object System.Collections.Generic.List[string]
    $skip = @('node_modules', '.venv', 'venv', '__pycache__', 'bin', 'obj', 'dist', 'build', '.next', 'target')
    foreach ($root in $Roots) {
        if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
        $queue = New-Object System.Collections.Generic.Queue[object]
        $queue.Enqueue(@($root, 0))
        while ($queue.Count -gt 0) {
            $item = $queue.Dequeue(); $dir = $item[0]; $depth = $item[1]
            if (Test-Path -LiteralPath (Join-Path $dir '.git')) { $found.Add($dir); continue }
            if ($depth -ge $MaxDepth) { continue }
            try { $subs = [System.IO.Directory]::GetDirectories($dir) } catch { continue }
            foreach ($s in $subs) {
                $n = [System.IO.Path]::GetFileName($s)
                if ($n.StartsWith('.') -or $skip -contains $n) { continue }
                try { if (([System.IO.File]::GetAttributes($s) -band [System.IO.FileAttributes]::ReparsePoint)) { continue } } catch { continue }
                $queue.Enqueue(@($s, $depth + 1))
            }
        }
    }
    return $found
}

function Get-HGLangName([string]$ext) {
    switch ($ext) {
        { $_ -in 'js', 'mjs', 'cjs', 'jsx' } { return 'JavaScript' }
        { $_ -in 'ts', 'tsx' } { return 'TypeScript' }
        'py' { return 'Python' } 'ipynb' { return 'Jupyter' }
        'java' { return 'Java' } { $_ -in 'kt', 'kts' } { return 'Kotlin' }
        { $_ -in 'c', 'h' } { return 'C' } { $_ -in 'cpp', 'cc', 'cxx', 'hpp', 'hh' } { return 'C++' }
        'cs' { return 'C#' } 'go' { return 'Go' } 'rs' { return 'Rust' } 'rb' { return 'Ruby' }
        'php' { return 'PHP' } 'swift' { return 'Swift' } 'dart' { return 'Dart' } 'lua' { return 'Lua' }
        { $_ -in 'html', 'htm' } { return 'HTML' } { $_ -in 'css', 'scss', 'sass', 'less' } { return 'CSS' }
        { $_ -in 'ps1', 'psm1', 'psd1' } { return 'PowerShell' } { $_ -in 'sh', 'bash', 'zsh' } { return 'Shell' }
        { $_ -in 'bat', 'cmd' } { return 'Batch' } 'sql' { return 'SQL' } 'r' { return 'R' }
        { $_ -in 'md', 'markdown', 'txt', 'rst' } { return 'Docs' }
        { $_ -in 'json', 'yaml', 'yml', 'toml', 'xml', 'ini', 'cfg' } { return 'Config' }
        'vue' { return 'Vue' } 'svelte' { return 'Svelte' } 'hs' { return 'Haskell' } 'scala' { return 'Scala' }
        'm' { return 'MATLAB' } 'jl' { return 'Julia' } 'asm' { return 'Assembly' } 's' { return 'Assembly' }
        default { return $null }
    }
}

function Get-HGCodeStats([switch]$NoCache) {
    $now = Get-Date
    if (-not $NoCache -and $script:HGCodeStatsCache -and ($now - $script:HGCodeStatsCacheAt).TotalSeconds -lt 300) {
        return $script:HGCodeStatsCache
    }
    $git = Get-HGGitExe
    $today = $now.Date
    $start = $today.AddDays(-364)
    $dayCount = @{}
    $hours = [int[]]::new(24)   # not New-Object: its PSObject wrapper made PS 5.1 serialize {"value":[...],"Count":24}
    $weekStart0 = $start.AddDays(-[int]$start.DayOfWeek)   # Sunday on or before the first day
    $weekAdd = @{}; $weekDel = @{}
    $repoCommits = @{}
    $langFiles = @{}
    $seen = New-Object System.Collections.Generic.HashSet[string]
    $total = 0; $totalAdd = 0; $totalDel = 0
    $repos = @()
    $timedOut = @()
    if ($git) { $repos = @(Find-HGGitRepos $script:HGCodeStatsRoots 3) }

    foreach ($repo in $repos) {
        $name = [System.IO.Path]::GetFileName($repo)
        $log = Invoke-HGGit $git $repo @('log', '--all', '--since=1.year', '--pretty=format:%H|%ct|%s', '--numstat', '--no-renames')
        if ($null -eq $log) { $timedOut += $name }
        $n = 0; $wk = $null; $counted = $false
        if ($log) {
            foreach ($line in $log -split "`n") {
                $line = $line.TrimEnd("`r")
                if ($line.Length -eq 0) { continue }
                if ($line -match '^([0-9a-f]{40})\|(\d+)\|') {
                    $counted = $seen.Add($Matches[1])
                    $wk = $null
                    if (-not $counted) { continue }
                    $t = [DateTimeOffset]::FromUnixTimeSeconds([long]$Matches[2]).LocalDateTime
                    if ($t.Date -lt $start -or $t.Date -gt $today) { $counted = $false; continue }
                    $k = $t.ToString('yyyy-MM-dd')
                    $dayCount[$k] = 1 + [int]$dayCount[$k]
                    $hours[$t.Hour]++
                    $wk = $t.Date.AddDays(-[int]$t.DayOfWeek).ToString('yyyy-MM-dd')
                    $n++; $total++
                } elseif ($counted -and $wk -and $line -match '^(\d+|-)\t(\d+|-)\t') {
                    $a = if ($Matches[1] -eq '-') { 0 } else { [int]$Matches[1] }
                    $d = if ($Matches[2] -eq '-') { 0 } else { [int]$Matches[2] }
                    $weekAdd[$wk] = $a + [int]$weekAdd[$wk]; $weekDel[$wk] = $d + [int]$weekDel[$wk]
                    $totalAdd += $a; $totalDel += $d
                }
            }
        }
        $repoCommits[$repo] = @{ name = $name; commits = $n }
        $files = Invoke-HGGit $git $repo @('ls-files')
        if ($files) {
            foreach ($f in $files -split "`n") {
                $f = $f.Trim(); if (-not $f) { continue }
                $ext = [System.IO.Path]::GetExtension($f).TrimStart('.').ToLowerInvariant()
                $lang = Get-HGLangName $ext
                if (-not $lang) { $lang = 'Other' }
                $langFiles[$lang] = 1 + [int]$langFiles[$lang]
            }
        }
    }

    $days = New-Object System.Collections.Generic.List[object]
    $longest = 0; $run = 0
    for ($i = 0; $i -lt 365; $i++) {
        $k = $start.AddDays($i).ToString('yyyy-MM-dd')
        $c = [int]$dayCount[$k]
        $days.Add(@{ date = $k; count = $c })
        if ($c -gt 0) { $run++; if ($run -gt $longest) { $longest = $run } } else { $run = 0 }
    }
    # current streak counts back from today, or from yesterday if nothing yet today
    $current = 0; $j = 364
    if ($days[$j].count -eq 0) { $j-- }
    while ($j -ge 0 -and $days[$j].count -gt 0) { $current++; $j-- }

    $weeks = New-Object System.Collections.Generic.List[object]
    for ($w = $weekStart0; $w -le $today; $w = $w.AddDays(7)) {
        $k = $w.ToString('yyyy-MM-dd')
        $weeks.Add(@{ week = $k; added = [int]$weekAdd[$k]; removed = [int]$weekDel[$k] })
    }

    $langs = @($langFiles.GetEnumerator() | Sort-Object Value -Descending | ForEach-Object { @{ name = $_.Key; files = $_.Value } })
    $repoList = @($repoCommits.Values | Sort-Object { $_.commits } -Descending)
    $most = $null
    if ($repoList.Count -and $repoList[0].commits -gt 0) { $most = $repoList[0] }
    $busy = $null
    if ($total -gt 0) { $mx = ($hours | Measure-Object -Maximum).Maximum; $busy = [array]::IndexOf($hours, [int]$mx) }

    $result = [ordered]@{
        ok            = $true
        gitFound      = [bool]$git
        generatedAt   = $now.ToString('s')
        roots         = @($script:HGCodeStatsRoots)
        repoCount     = $repos.Count
        repos         = $repoList
        skipped       = @($timedOut)
        totalCommits  = $total
        linesAdded    = $totalAdd
        linesRemoved  = $totalDel
        days          = @($days.ToArray())
        weeks         = @($weeks.ToArray())
        hours         = @($hours | ForEach-Object { [int]$_ })
        busiestHour   = $busy
        streak        = @{ current = $current; longest = $longest }
        mostActiveRepo = $most
        languages     = $langs
    }
    $script:HGCodeStatsCache = $result
    $script:HGCodeStatsCacheAt = $now
    return $result
}
# ---------------- END codestats ----------------

<# Example router branch (adapt names to server.ps1):

    elseif ($method -eq 'GET' -and $path -eq '/api/codestats') {
        try   { $body = Get-HGCodeStats | ConvertTo-Json -Depth 6 -Compress }
        catch { $body = '{"ok":false,"error":"codestats failed"}' }
        Send-Json $ctx $body
    }
#>
