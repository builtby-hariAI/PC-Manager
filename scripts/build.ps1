# Built by Hari - MIT License
# Local build, local only, no CI for the current OS.
#   scripts/build.ps1 [-AppDir .] [-Kind beta|stable|dev] [-Version 1.2.3] [-Dir] [-SkipInstall]
# beta   -> package.json version if it already is X.Y.Z-beta.N (PC Manager: 0.2.0-beta.1), else <version>-beta.<N>, N = git commit count; yml files renamed to beta*.yml
# stable -> -Version required; latest*.yml plus beta*.yml copies
# -Dir   -> unpacked folder only (fast)
# Nothing is uploaded. Publish by hand with `gh release create` if/when Hari says so.
param([string]$AppDir = '.', [ValidateSet('beta','stable','dev')][string]$Kind = 'dev', [string]$Version = '', [switch]$Dir, [switch]$SkipInstall)
$ErrorActionPreference = 'Stop'
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
Push-Location $AppDir
try {
  $base = (node -p "require('./package.json').version.split('-')[0]").Trim()
  $n = (git rev-list --count HEAD).Trim()
  $cur = (node -p "require('./package.json').version").Trim()
  if (-not $Version) {
    $Version = switch ($Kind) { 'beta' { if ($cur -match '^\d+\.\d+\.\d+-beta\.\d+$') { $cur } else { "$base-beta.$n" } } 'dev' { "$base-dev.$n" } default { throw 'stable needs -Version' } }
  }
  if (-not $SkipInstall) { npm ci; if ($LASTEXITCODE) { throw 'npm ci failed' } }
  $ebArgs = @('electron-builder', '--publish', 'never', "-c.extraMetadata.version=$Version")
  if ($IsMacOS) { $ebArgs += @('--mac', '--universal') } else { $ebArgs += @('--win', '--x64') }
  if ($Dir) { $ebArgs += '--dir' }
  Remove-Item dist -Recurse -Force -ErrorAction SilentlyContinue
  npx @ebArgs
  if ($LASTEXITCODE) { throw 'electron-builder failed' }
  Get-ChildItem dist -Filter 'latest*.yml' | ForEach-Object {
    $b = Join-Path dist ($_.Name -replace '^latest', 'beta')
    if ($Kind -eq 'beta') { Move-Item $_.FullName $b -Force } else { Copy-Item $_.FullName $b -Force }
  }
  "Built $Version in $((Resolve-Path dist).Path)"
} finally { Pop-Location }
