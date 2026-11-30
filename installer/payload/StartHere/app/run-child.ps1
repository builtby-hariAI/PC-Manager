# PC Manager - runs one heavy, read-only server function in a short-lived child process and prints its JSON.
# Used by server.ps1 so health/components/storage/codestats code and data do not stay resident in the background helper.
# Only these fixed names are accepted; no other input. -OutFile: also save the JSON there (atomic temp + replace),
# used by the server's stale-while-revalidate cache (app\cache\<what>.json); only a good result (ok not false) is saved.
param(
    [ValidateSet('health', 'components', 'storage', 'storage-refresh', 'codestats')][string]$What,
    [string]$OutFile
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# PS 5.1: arrays wrapped in PSObject (New-Object, Write-Output -NoEnumerate) serialize as {"value":[...],"Count":n}
# because of the System.Array type data. Dropping it here makes every array in the child's JSON a plain array.
try { Remove-TypeData -TypeName System.Array -ErrorAction Stop } catch { }
$AppDir = $PSScriptRoot; $Root = Split-Path $AppDir -Parent
if ($OutFile) {
    $full = [IO.Path]::GetFullPath($OutFile); $cacheDir = [IO.Path]::GetFullPath((Join-Path $AppDir 'cache')).TrimEnd('\') + '\'
    if (-not $full.StartsWith($cacheDir, [StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetExtension($full) -ne '.json') { $OutFile = $null }   # only app\cache\*.json
    else { $OutFile = $full }
}
try {
    $src = [IO.File]::ReadAllText((Join-Path $AppDir 'server.ps1'))
    # shared state block + function library, exactly as the server builds them
    $s1 = $src.IndexOf('# ---------------- shared state'); $s2 = $src.IndexOf('# ---------------- library', $s1)
    $Helper = $false
    . ([scriptblock]::Create($src.Substring($s1, $s2 - $s1)))
    $a = $src.IndexOf("`$Lib = @'") + 9; $b = $src.IndexOf("`n'@", $a)
    $Lib = $src.Substring($a, $b - $a) + "`n" + [IO.File]::ReadAllText((Join-Path $AppDir 'server-ext.ps1'))
    $mods = @{ 'storage' = 'storage-server-snippet.ps1'; 'storage-refresh' = 'storage-server-snippet.ps1'; 'codestats' = 'codestats-server-snippet.ps1' }
    if ($mods.ContainsKey($What)) {
        $mp = Join-Path $State.DevDir ("Developer - Hari\Tools\gift-modules\" + $mods[$What])
        if (Test-Path -LiteralPath $mp) { $Lib += "`n" + [IO.File]::ReadAllText($mp) }
    }
    . ([scriptblock]::Create($Lib))
    $dll = Join-Path $AppDir 'HGNative.dll'; if (Test-Path -LiteralPath $dll) { try { Add-Type -Path $dll } catch { } }
    $r = switch ($What) {
        'health' { Get-HGHealth }
        'components' { Get-HGComponents }
        'storage' { Get-HGStorage $false }
        'storage-refresh' { Get-HGStorage $true }
        'codestats' { Get-HGCodeStats }
    }
    $json = ConvertTo-Json -InputObject $r -Depth 8 -Compress
    if ($OutFile -and -not ($r -is [System.Collections.IDictionary] -and $r.Contains('ok') -and $r['ok'] -eq $false)) {
        $dir = Split-Path $OutFile -Parent; if (-not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
        $tmp = "$OutFile.tmp-$PID"
        [IO.File]::WriteAllText($tmp, $json, (New-Object Text.UTF8Encoding($false)))
        if ([IO.File]::Exists($OutFile)) { [IO.File]::Replace($tmp, $OutFile, [NullString]::Value) } else { [IO.File]::Move($tmp, $OutFile) }
    }
    [Console]::Out.Write($json)
} catch {
    [Console]::Out.Write((ConvertTo-Json -InputObject @{ ok = $false; error = "$($_.Exception.Message)" } -Compress))
    exit 1
}