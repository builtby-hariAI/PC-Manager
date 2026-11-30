# recenter-gift.ps1 - run after changing the screen resolution (e.g. 1920x1080 -> 2560x1440).
#  * puts "PC Manager" and "Game Mode" side by side as a pair, centered on the primary screen's work area
#    (Gift half a cell left of center, Game Mode half a cell right; same row)
#  * re-pins the game/launcher columns to the right edge (same rows as before)
#  * left app columns are untouched (they are measured from the left edge already)
# Run: right-click > Run with PowerShell   (or: powershell -ExecutionPolicy Bypass -File recenter-gift.ps1)
# Undo: reg import "..\Changelog\Reg-Backups\desktop-icon-layout-before-gift.reg" and restart Explorer.
param([string]$AppName)   # shortcut name of the app (default: appName from app\settings.json, else PC Manager)
$ErrorActionPreference = 'Stop'
$tools = $PSScriptRoot
if (-not $AppName) { try { $AppName = (Get-Content -Raw (Join-Path $env:USERPROFILE 'Developer\Start Here\app\settings.json') | ConvertFrom-Json).appName } catch { } }
if (-not $AppName) { $AppName = "PC Manager" }
Add-Type -Path (Join-Path $tools 'DesktopIcons.cs')
Add-Type -Path (Join-Path $tools 'DesktopGrid.cs')
Add-Type -AssemblyName System.Windows.Forms

$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$sp = ([DesktopIcons]::List() -split "`n")[0]          # "spacing 78x98 autoArrange=False"
if ($sp -match 'spacing (\d+)x(\d+)') { $iw = [int]$Matches[1]; $ih = [int]$Matches[2] } else { $iw = 78; $ih = 98 }

# "Align icons to grid" would snap the gift off-center, so keep it off (auto-arrange stays off too)
[void][DesktopGrid]::SetSnapToGrid($false)

# Right-side columns, measured from the right edge (on 1720 px: x=1575 -> 145, x=1497 -> 223)
$right = @(
    @{ off = 145; items = [ordered]@{ 'Steam' = 2; 'Epic Games Launcher' = 100; 'Battle.net' = 198; 'Riot Client' = 296;
                                       'Ubisoft Connect' = 394; 'Rockstar Games Launcher' = 492; 'Minecraft Launcher' = 590 } }
)
$names = New-Object System.Collections.Generic.List[string]; $xs = New-Object System.Collections.Generic.List[int]; $ys = New-Object System.Collections.Generic.List[int]
foreach ($col in $right) { foreach ($k in $col.items.Keys) { $names.Add($k); $xs.Add($wa.Width - $col.off); $ys.Add($col.items[$k]) } }

$cx = [int][math]::Floor(($wa.Width - $iw) / 2); $gy = [int][math]::Floor(($wa.Height - $ih) / 2)
$gx = $cx - [int][math]::Floor($iw / 2)          # PC Manager: half a cell left of center
$mx = $cx + [int][math]::Ceiling($iw / 2)        # Game Mode:   half a cell right of center
$names.Add($AppName); $xs.Add($gx); $ys.Add($gy)
$names.Add("Game Mode");   $xs.Add($mx); $ys.Add($gy)

[DesktopIcons]::Place($names.ToArray(), $xs.ToArray(), $ys.ToArray())
Write-Host ("Work area {0}x{1}, icon {2}x{3} -> $AppName at {4},{5}; Game Mode at {6},{5}" -f $wa.Width, $wa.Height, $iw, $ih, $gx, $gy, $mx)
Start-Sleep -Milliseconds 800
[DesktopIcons]::List()
