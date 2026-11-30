# fit-wallpaper-to-screen.ps1 - pick (or render) the game-art wallpaper that matches the primary
# screen's native resolution and apply it with Fill. Run as the signed-in user (not elevated).
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "<Developer>\Developer - Hari\Tools\fit-wallpaper-to-screen.ps1"
# Optional: -Width 2560 -Height 1440 to force a size; -DetectOnly to just log the detected size.
# Log: Developer - Hari\Changelog\fit-wallpaper-last.txt
param([int]$Width = 0, [int]$Height = 0, [switch]$DetectOnly)
$ErrorActionPreference = 'Stop'
$Tools  = $PSScriptRoot                                     # ...\Developer\Developer - Hari\Tools
$Dev    = Split-Path -Parent (Split-Path -Parent $Tools)       # ...\Developer
$Dir    = "$env:USERPROFILE\Pictures\Wallpapers"
$Py     = Join-Path $Dev 'AI\ComfyUI\python_embeded\python.exe'
$Maker  = Join-Path $Tools 'make-games-wallpaper.py'
$Log    = Join-Path $Dev 'Developer - Hari\Changelog\fit-wallpaper-last.txt'
function Write-Log($m) { $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m"; Write-Output $line; Add-Content -Path $Log -Value $line -ErrorAction SilentlyContinue }

Add-Type -ErrorAction SilentlyContinue -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class HariDisp {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmDeviceName;
    public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public int dmFields;
    public int dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput;
    public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmFormName;
    public short dmLogPixels; public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
    public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
  }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct DISPLAY_DEVICE {
    public int cb; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string DeviceName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string DeviceString; public int StateFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string DeviceID;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string DeviceKey;
  }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool EnumDisplayDevices(string dev, int i, ref DISPLAY_DEVICE dd, int flags);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool EnumDisplaySettings(string dev, int mode, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool SystemParametersInfo(int a, int b, string c, int d);
  public static string PrimaryDevice() {
    for (int i = 0; i < 16; i++) { var d = new DISPLAY_DEVICE(); d.cb = Marshal.SizeOf(d);
      if (!EnumDisplayDevices(null, i, ref d, 0)) break; if ((d.StateFlags & 4) != 0) return d.DeviceName; }
    return null; }
  // native = largest mode the primary display offers; also returns current mode
  public static int[] Modes(string dev) {
    var dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(dm); int bw = 0, bh = 0;
    for (int i = 0; EnumDisplaySettings(dev, i, ref dm); i++) { if ((long)dm.dmPelsWidth * dm.dmPelsHeight > (long)bw * bh) { bw = dm.dmPelsWidth; bh = dm.dmPelsHeight; } }
    var cur = new DEVMODE(); cur.dmSize = (short)Marshal.SizeOf(cur); EnumDisplaySettings(dev, -1, ref cur);
    int cw = cur.dmPelsWidth, ch = cur.dmPelsHeight;
    if (cur.dmDisplayOrientation == 1 || cur.dmDisplayOrientation == 3) { int t = bw; bw = bh; bh = t; }
    return new int[] { bw, bh, cw, ch }; }
}
'@

try {
  if ($Width -le 0 -or $Height -le 0) {
    $dev = [HariDisp]::PrimaryDevice()
    $m = [HariDisp]::Modes($dev)
    $Width, $Height = $m[0], $m[1]
    Write-Log "primary $dev native ${Width}x${Height} (current $($m[2])x$($m[3]))"
  }
  if ($Width -lt 320 -or $Height -lt 240) { throw "could not read screen size" }
  if ($DetectOnly) { exit 0 }

  $target = Join-Path $Dir "Games-Wallpaper-${Width}x${Height}.jpg"
  if (-not (Test-Path $target)) {
    Write-Log "no pre-made file for ${Width}x${Height}; rendering with ComfyUI python"
    if ((Test-Path $Py) -and (Test-Path $Maker)) {
      & $Py -I $Maker --width $Width --height $Height 2>&1 | ForEach-Object { Write-Log "  $_" }
    }
  }
  if (-not (Test-Path $target)) {
    # fallback: closest aspect ratio among the pre-made files (Fill crops the rest)
    $ar = $Width / $Height
    $target = Get-ChildItem $Dir -Filter 'Games-Wallpaper-*x*.jpg' | ForEach-Object {
      if ($_.BaseName -match '(\d+)x(\d+)$') { [pscustomobject]@{ P = $_.FullName; D = [math]::Abs(([int]$matches[1] / [int]$matches[2]) - $ar); A = [int]$matches[1] * [int]$matches[2] } }
    } | Sort-Object D, @{ e = 'A'; Descending = $true } | Select-Object -First 1 -ExpandProperty P
    Write-Log "render unavailable; fallback $target"
  }
  if (-not $target) { throw "no wallpaper file found in $Dir" }

  Set-ItemProperty 'HKCU:\Control Panel\Desktop' -Name WallpaperStyle -Value '10'   # Fill
  Set-ItemProperty 'HKCU:\Control Panel\Desktop' -Name TileWallpaper -Value '0'
  $ok = [HariDisp]::SystemParametersInfo(0x14, 0, $target, 3)
  $now = (Get-ItemProperty 'HKCU:\Control Panel\Desktop').Wallpaper
  Write-Log "applied (SPI $ok): $now  style 10 Fill"
} catch {
  Write-Log "ERROR: $_"
  exit 1
}
