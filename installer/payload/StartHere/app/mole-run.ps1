# PC Manager: runs one Mole command in a visible window that stays open (-NoExit).
# Only these three commands are allowed. Mole itself lives in %LOCALAPPDATA%\Programs\mole-cli.
# "clean" first shows Mole's own preview (--dry-run) and only cleans after the user types y.
param(
    [ValidateSet('clean', 'analyze', 'uninstall')][string]$Command,
    [string]$MoleDir = (Join-Path $env:LOCALAPPDATA 'Programs\mole-cli')
)
$mo = Join-Path $MoleDir 'mo.cmd'
try { $Host.UI.RawUI.WindowTitle = "Mole: $Command" } catch { }
if (-not (Test-Path -LiteralPath $mo -PathType Leaf)) {
    Write-Host "Mole is not installed on this PC ($MoleDir). Nothing was changed." -ForegroundColor Yellow
    return
}
Set-Location -LiteralPath $env:USERPROFILE
switch ($Command) {
    'clean' {
        Write-Host "Step 1 of 2: Mole is checking what it can clean. Nothing is removed yet." -ForegroundColor Cyan
        Write-Host ""
        & $mo clean --dry-run
        Write-Host ""
        $a = Read-Host "Step 2 of 2: Clean these now? Type y and press Enter to clean, or just press Enter to stop"
        if ($a -match '^\s*(y|yes)\s*$') { & $mo clean }
        else { Write-Host "OK, nothing was cleaned. You can close this window." -ForegroundColor Green }
    }
    'analyze' { & $mo analyze }
    'uninstall' { & $mo uninstall }
}
Write-Host ""
Write-Host "Mole has finished. You can close this window." -ForegroundColor DarkGray
