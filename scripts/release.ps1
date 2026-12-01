# Built by Hari - MIT License
# Release pipeline: test -> scan -> build -> RAM gate -> SHA-256 list -> draft-release plan.
# DRY-RUN BY DEFAULT: nothing is created or uploaded. Only an explicit -Publish runs `gh`.
#   scripts/release.ps1 -Kind beta|stable [-Version 1.2.3] [-Repo owner/name] [-SkipRam] [-SkipInstall] [-Publish]
# PC Manager: app dir is the repo root, release repo builtby-hariAI/PC-Manager. e.g. `scripts/release.ps1 -Kind beta` (a dry run).
# Manifests: build.ps1 renames electron-builder's latest*.yml to beta*.yml for beta builds
# (electron-updater on the beta channel reads beta.yml); stable uploads latest*.yml and beta*.yml.
param([string]$AppDir = '.', [ValidateSet('beta', 'stable')][string]$Kind = 'beta', [string]$Version = '',
  [string]$Repo = 'builtby-hariAI/PC-Manager', [int]$MaxMB = 200, [int]$RamSeconds = 60, [switch]$SkipRam, [switch]$SkipInstall, [switch]$Publish)
$ErrorActionPreference = 'Stop'
$S = $PSScriptRoot
Set-Location (Split-Path $S -Parent)

"`n##### test"
& "$S/test.ps1"; if ($LASTEXITCODE) { throw 'test failed' }
"`n##### scan"
& "$S/scan.ps1"; if ($LASTEXITCODE) { throw 'scan failed' }
"`n##### licences"
& node (Join-Path $S 'gen-notices.js'); if ($LASTEXITCODE) { throw 'licence check failed (GPL/AGPL/NC/UNLICENSED dependency)' }
"`n##### build"
& "$S/build.ps1" -AppDir $AppDir -Kind $Kind -Version $Version -SkipInstall:$SkipInstall; if ($LASTEXITCODE) { throw 'build failed' }
if (-not $SkipRam) {
  "`n##### ram-check"
  & "$S/ram-check.ps1" -AppDir $AppDir -Seconds $RamSeconds -MaxMB $MaxMB; if ($LASTEXITCODE) { throw 'ram-check failed' }
}

$dist = Join-Path $AppDir 'dist'

##### Sign update manifests (Ed25519). Key path from env, key stays outside the repo. See docs/UPDATE-SIGNING.md
# Hari has not created the signing key yet: a dry run continues UNSIGNED (the app ships with an empty public key, so its updater is off anyway); -Publish refuses.
if (-not $env:HARI_UPDATE_KEY_FILE) {
  if ($Publish) { throw 'Set HARI_UPDATE_KEY_FILE to the private update key (outside the repo). Unsigned updates are refused by the apps.' }
  Write-Warning 'HARI_UPDATE_KEY_FILE not set: manifests NOT signed (dry run only). Create the key with scripts/gen-update-key.js, see docs/UPDATE-SIGNING.md.'
} else {
  # The signature is bound to the app: hariAppId = owner/repo (the app refuses any other id).
  if (-not $env:HARI_UPDATE_APP_ID) { $env:HARI_UPDATE_APP_ID = $Repo }
  & node (Join-Path $S 'sign-update.js') $dist; if ($LASTEXITCODE) { throw 'sign-update failed' }
}
$files = @(Get-ChildItem $dist -File | Where-Object { $_.Name -match '\.(exe|zip|blockmap|dmg)$' -or $_.Name -match '^(latest|beta)(-mac|-linux)?\.yml(\.sig)?$' })
$ver = (Get-Content (Join-Path $AppDir 'package.json') -Raw | ConvertFrom-Json).version
$m = Get-ChildItem $dist -Filter '*.yml' | Where-Object { $_.Name -match '^(latest|beta)\.yml$' } | Select-Object -First 1
if ($m) { $v = (Select-String -Path $m.FullName -Pattern '^version:\s*(.+)$').Matches[0].Groups[1].Value.Trim(); if ($v) { $ver = $v } }
$tag = "v$ver"

"`n##### SHA-256"
$sums = @($files | ForEach-Object { "$((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower())  $($_.Name)" })
$sums
$sumFile = Join-Path $dist 'SHA256SUMS.txt'
Set-Content $sumFile $sums
$repoArg = if ($Repo) { " --repo $Repo" } else { '' }
$pre = if ($Kind -eq 'beta') { ' --prerelease' } else { '' }
$paths = @($files | ForEach-Object { $_.FullName }) + (Resolve-Path $sumFile).Path
$up = ($paths | ForEach-Object { "`"$_`"" }) -join ' '
$create = "gh release create $tag --draft$pre$repoArg --title `"$tag`" --generate-notes $up"
"`n##### Plan (Windows side)"
$create
"Then the Mac session: gh release upload $tag <mac files> --clobber$repoArg ; update updates/appcast.xml (Sparkle)"
"Whoever finishes second: gh release edit $tag --draft=false$repoArg"
if ($Publish) {
  "`n##### -Publish given: creating the DRAFT release"
  Invoke-Expression $create
  if ($LASTEXITCODE) { throw 'gh release create failed' }
} else { "`nDRY RUN: nothing uploaded. Re-run with -Publish only when Hari says so." }
