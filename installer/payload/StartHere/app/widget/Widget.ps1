<#
  PC Manager - mini widget (Windows PowerShell 5.1, WinForms owner-drawn, run with -STA)
  -------------------------------------------------------------------------------------
  Small always-on-top card: CPU temp + load, GPU temp + load, VRAM, RAM.
  Data: ..\telemetry\live.json every 2 s (used when fresh, < 10 s old). Only when it is missing or
        stale: nvidia-smi for the GPU (every 6 s) + GetSystemTimes / GlobalMemoryStatusEx for CPU load
        and RAM. CPU temperature needs the collector.
  Light by design: no WPF, no CIM, working set trimmed every 30 s (GC + SetProcessWorkingSetSize -1,-1).
  Launch hidden:  wscript.exe "<this folder>\Widget.vbs"      (OFF by default - nothing autostarts it)
  On / off:       widget-on.ps1 / widget-off.ps1 (named event, graceful)
  Single instance: mutex Local\PCManager.Widget      Close signal: event Local\PCManager.Widget.Close
  Position:        widget.json      Errors: widget.log (first error per run, capped 256 KB)
  Pure ASCII file on purpose (PS 5.1 reads BOM-less files as ANSI); the degree sign is [char]0xB0.
#>
param([switch]$Screenshot, [string]$ScreenshotPath, [switch]$NoLive)   # testing only: PNG ~5 s after start; -NoLive forces the fallback path

$ErrorActionPreference = 'Stop'
$Here      = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppDir    = Split-Path -Parent $Here
$LivePath  = Join-Path $AppDir 'telemetry\live.json'
if ($NoLive) { $LivePath = Join-Path $AppDir 'telemetry\__none__.json' }
$CfgPath   = Join-Path $Here 'widget.json'
$LogPath   = Join-Path $Here 'widget.log'
$GiftVbs   = Join-Path $AppDir 'Start-PCManager.vbs'
$Deg       = [string][char]0xB0
function Write-Log([string]$m) { try { if ((Test-Path $LogPath) -and (Get-Item $LogPath).Length -gt 256KB) { Remove-Item $LogPath -Force }; Add-Content -Path $LogPath -Value ((Get-Date -Format 's') + '  ' + $m) } catch { } }

# ---- single instance
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\PCManager.Widget', [ref]$created)
if (-not $created) { $mutex.Dispose(); exit 0 }
$closeEvt = New-Object System.Threading.EventWaitHandle($false, [System.Threading.EventResetMode]::AutoReset, 'Local\PCManager.Widget.Close')

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
if (-not ('HGW.CardForm' -as [type])) {
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
namespace HGW {
public static class N {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
    [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int i, int v);
    [DllImport("user32.dll")] public static extern bool ReleaseCapture();
    [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, IntPtr l);
    [DllImport("gdi32.dll")] public static extern IntPtr CreateRoundRectRgn(int a, int b, int c, int d, int e, int f);
    [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int v, int size);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern int ExtractIconEx(string f, int i, IntPtr[] l, IntPtr[] s, int n);
    [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr h);
    [DllImport("kernel32.dll")] static extern bool SetProcessWorkingSetSize(IntPtr p, IntPtr min, IntPtr max);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
    [StructLayout(LayoutKind.Sequential)] struct MEMSTAT { public uint len, load; public ulong tot, avail, totPf, availPf, totV, availV, ext; }
    [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref MEMSTAT m);

    public static void Trim() {
        GC.Collect(); GC.WaitForPendingFinalizers(); GC.Collect();
        SetProcessWorkingSetSize(GetCurrentProcess(), (IntPtr)(-1), (IntPtr)(-1));
    }
    static long pIdle, pTotal;
    // CPU load % since the previous call (null on the first call)
    public static double? CpuLoad() {
        long i, k, u; if (!GetSystemTimes(out i, out k, out u)) return null;
        long t = k + u; double? r = null;
        if (pTotal > 0 && t > pTotal) r = Math.Max(0, Math.Min(100, 100.0 * (1.0 - (double)(i - pIdle) / (t - pTotal))));
        pIdle = i; pTotal = t; return r;
    }
    // [usedGB, totalGB]
    public static double[] Ram() {
        var m = new MEMSTAT(); m.len = (uint)Marshal.SizeOf(typeof(MEMSTAT));
        if (!GlobalMemoryStatusEx(ref m)) return null;
        return new double[] { (m.tot - m.avail) / 1073741824.0, m.tot / 1073741824.0 };
    }
}
public class CardForm : Form {
    public bool DwmRounded;
    public CardForm() {
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true;
        StartPosition = FormStartPosition.Manual; BackColor = Color.White; Text = "PC Manager widget";
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams { get { var cp = base.CreateParams; cp.ExStyle |= 0x80; return cp; } }   // tool window: not in Alt+Tab
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        try {
            int round = 2;                       // DWMWCP_ROUND (Windows 11)
            int border = 0x00EBE7E5;             // #e5e7eb as COLORREF
            DwmRounded = N.DwmSetWindowAttribute(Handle, 33, ref round, 4) == 0 && N.DwmSetWindowAttribute(Handle, 34, ref border, 4) == 0;
        } catch { DwmRounded = false; }
        if (!DwmRounded) Region = Region.FromHrgn(N.CreateRoundRectRgn(0, 0, Width + 1, Height + 1, 20, 20));
    }
    protected override void OnMouseDown(MouseEventArgs e) {
        base.OnMouseDown(e);
        if (e.Button == MouseButtons.Left) { N.ReleaseCapture(); N.SendMessage(Handle, 0xA1, (IntPtr)2, IntPtr.Zero); }   // drag by HTCAPTION
    }
}
}
'@
}
$script:LoggedKeys = @{}
function Log-Once([string]$k, $err) { if (-not $script:LoggedKeys.ContainsKey($k)) { $script:LoggedKeys[$k] = 1; Write-Log ("${k}: " + $err.Exception.Message + ' @ line ' + $err.InvocationInfo.ScriptLineNumber) } }
[System.Windows.Forms.Application]::SetUnhandledExceptionMode([System.Windows.Forms.UnhandledExceptionMode]::CatchException)
[System.Windows.Forms.Application]::add_ThreadException({ param($snd, $ex) try { Write-Log ('thread exception (kept running): ' + $ex.Exception.Message) } catch { } })
[void][HGW.N]::SetProcessDPIAware()
[System.Windows.Forms.Application]::EnableVisualStyles()

# ---- form + drawing resources
$form = New-Object HGW.CardForm
$g0 = $form.CreateGraphics(); $S = $g0.DpiX / 96.0; $g0.Dispose()
$script:Scale = [double]$S
function Px([double]$v) { [int][math]::Round($v * $script:Scale) }
$form.ClientSize = New-Object System.Drawing.Size((Px 220), (Px 120))
$form.Opacity = 0.92

$fam = 'Segoe UI'
foreach ($f in [System.Drawing.FontFamily]::Families) { if ($f.Name -eq 'Segoe UI Variable Text') { $fam = $f.Name; break } }
$unit = [System.Drawing.GraphicsUnit]::Pixel
$fVal  = New-Object System.Drawing.Font($fam, (12.5 * $S), [System.Drawing.FontStyle]::Regular, $unit)
$fPct  = New-Object System.Drawing.Font($fam, (12.5 * $S), [System.Drawing.FontStyle]::Bold, $unit)
$fLbl  = New-Object System.Drawing.Font($fam, (11 * $S), [System.Drawing.FontStyle]::Bold, $unit)
$fHead = New-Object System.Drawing.Font($fam, (10 * $S), [System.Drawing.FontStyle]::Bold, $unit)
$C = @{
    ink   = [System.Drawing.ColorTranslator]::FromHtml('#0f172a'); muted = [System.Drawing.ColorTranslator]::FromHtml('#64748b')
    faint = [System.Drawing.ColorTranslator]::FromHtml('#94a3b8'); accent = [System.Drawing.ColorTranslator]::FromHtml('#1b7fd1')
    amber = [System.Drawing.ColorTranslator]::FromHtml('#d97706'); red = [System.Drawing.ColorTranslator]::FromHtml('#dc2626')
    green = [System.Drawing.ColorTranslator]::FromHtml('#16a34a'); grey = [System.Drawing.ColorTranslator]::FromHtml('#cbd5e1')
    border = [System.Drawing.ColorTranslator]::FromHtml('#e5e7eb')
}
$TF = [System.Windows.Forms.TextFormatFlags]
$flL = $TF::Left -bor $TF::VerticalCenter -bor $TF::NoPadding -bor $TF::SingleLine
$flR = $TF::Right -bor $TF::VerticalCenter -bor $TF::NoPadding -bor $TF::SingleLine

# view model (strings + colors), filled by Update-Data
$script:V = @{
    cpuT = '--'; cpuTc = $C.ink; cpuL = '--'; gpuT = '--'; gpuTc = $C.ink; gpuL = '--'
    vram = '--'; vramP = '--'; ram = '--'; ramP = '--'; live = $false
}

$form.Add_Paint({
  param($sender, $pe)   # NOT $s: PowerShell names are case-insensitive, $s would shadow the DPI scale $S (op_Multiply crash)
  try {
    $g = $pe.Graphics
    $w = $form.ClientSize.Width; $h = $form.ClientSize.Height
    if (-not $form.DwmRounded) {
        $pen = New-Object System.Drawing.Pen($C.border, [math]::Max(1, [int]$script:Scale))
        $g.SmoothingMode = 'AntiAlias'
        $r = Px 10; $rc = New-Object System.Drawing.Rectangle(0, 0, ($w - 1), ($h - 1))
        $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
        $gp.AddArc($rc.X, $rc.Y, 2*$r, 2*$r, 180, 90); $gp.AddArc($rc.Right - 2*$r, $rc.Y, 2*$r, 2*$r, 270, 90)
        $gp.AddArc($rc.Right - 2*$r, $rc.Bottom - 2*$r, 2*$r, 2*$r, 0, 90); $gp.AddArc($rc.X, $rc.Bottom - 2*$r, 2*$r, 2*$r, 90, 90); $gp.CloseFigure()
        $g.DrawPath($pen, $gp); $gp.Dispose(); $pen.Dispose(); $g.SmoothingMode = 'None'
    }
    $x0 = Px 12; $xV = Px 50; $xR = $w - (Px 12)
    [System.Windows.Forms.TextRenderer]::DrawText($g, "PC Manager", $fHead, (New-Object System.Drawing.Rectangle($x0, (Px 5), (Px 150), (Px 16))), $C.faint, $flL)
    $g.SmoothingMode = 'AntiAlias'
    $dot = New-Object System.Drawing.SolidBrush($(if ($script:V.live) { $C.green } else { $C.grey }))
    $g.FillEllipse($dot, ($xR - (Px 6)), (Px 10), (Px 6), (Px 6)); $dot.Dispose()
    $rows = @(
        @('CPU',  $script:V.cpuT, $script:V.cpuTc, $script:V.cpuL),
        @('GPU',  $script:V.gpuT, $script:V.gpuTc, $script:V.gpuL),
        @('VRAM', $script:V.vram, $C.ink,          $script:V.vramP),
        @('RAM',  $script:V.ram,  $C.ink,          $script:V.ramP)
    )
    $y = Px 24; $rh = Px 22
    foreach ($row in $rows) {
        [System.Windows.Forms.TextRenderer]::DrawText($g, $row[0], $fLbl, (New-Object System.Drawing.Rectangle($x0, $y, (Px 38), $rh)), $C.muted, $flL)
        [System.Windows.Forms.TextRenderer]::DrawText($g, $row[1], $fVal, (New-Object System.Drawing.Rectangle($xV, $y, (Px 120), $rh)), $row[2], $flL)
        [System.Windows.Forms.TextRenderer]::DrawText($g, $row[3], $fPct, (New-Object System.Drawing.Rectangle(($xR - (Px 44)), $y, (Px 44), $rh)), $C.accent, $flR)
        $y += $rh
    }
  } catch { Log-Once 'paint' $_ }
})

# ---- position (remembered, physical pixels)
function Save-Pos {   # atomic: temp file + replace
    try {
        $tmp = $CfgPath + '.tmp'
        [IO.File]::WriteAllText($tmp, ('{"left":' + $form.Left + ',"top":' + $form.Top + '}'))
        if (Test-Path $CfgPath) { [IO.File]::Replace($tmp, $CfgPath, [NullString]::Value) } else { [IO.File]::Move($tmp, $CfgPath) }
    } catch { Log-Once 'save' $_ }
}
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$left = $wa.Right - $form.Width - (Px 16); $top = $wa.Top + (Px 16)
try {
    if (Test-Path $CfgPath) {
        $cfg = Get-Content $CfgPath -Raw | ConvertFrom-Json
        $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
        if ($null -ne $cfg.left -and $null -ne $cfg.top -and $cfg.left -ge ($vs.Left - $form.Width + 60) -and $cfg.left -le ($vs.Right - 60) -and
            $cfg.top -ge $vs.Top -and $cfg.top -le ($vs.Bottom - 40)) { $left = [int]$cfg.left; $top = [int]$cfg.top }
    }
} catch { }
$form.Location = New-Object System.Drawing.Point($left, $top)
$form.Add_ResizeEnd({ try { Save-Pos } catch { } })   # fires when a caption-drag ends

# ---- click-through + tray (tray icon exists only while click-through is on, so it can be turned off again)
$script:Tray = $null
function Open-Gift { try { Start-Process -FilePath 'wscript.exe' -ArgumentList ('"' + $GiftVbs + '"') } catch { } }
function New-Tray {
    $t = New-Object System.Windows.Forms.NotifyIcon
    try {
        $l = New-Object IntPtr[] 1; $sm = New-Object IntPtr[] 1
        if ([HGW.N]::ExtractIconEx("$env:WINDIR\System32\imageres.dll", 204, $l, $sm, 1) -gt 0 -and $sm[0] -ne [IntPtr]::Zero) {
            $t.Icon = [System.Drawing.Icon]::FromHandle($sm[0]).Clone()
            [void][HGW.N]::DestroyIcon($sm[0]); if ($l[0] -ne [IntPtr]::Zero) { [void][HGW.N]::DestroyIcon($l[0]) }
        } else { $t.Icon = [System.Drawing.SystemIcons]::Information }
    } catch { $t.Icon = [System.Drawing.SystemIcons]::Information }
    $t.Text = "PC Manager widget (click-through on)"
    $m = New-Object System.Windows.Forms.ContextMenuStrip
    [void]$m.Items.Add('Turn off click-through', $null, { try { Set-ClickThrough $false } catch { Log-Once 'tray' $_ } })
    [void]$m.Items.Add("Open PC Manager", $null, { try { Open-Gift } catch { } })
    [void]$m.Items.Add('Close widget', $null, { try { $form.Close() } catch { } })
    $t.ContextMenuStrip = $m
    $t.Add_MouseDoubleClick({ try { Set-ClickThrough $false } catch { } })
    $t.Visible = $true
    $t
}
function Set-ClickThrough([bool]$on) {
    $ex = [HGW.N]::GetWindowLong($form.Handle, -20)
    if ($on) { $ex = $ex -bor 0x20 -bor 0x80000 } else { $ex = $ex -band (-bnot 0x20) }
    [void][HGW.N]::SetWindowLong($form.Handle, -20, $ex)
    $miClick.Checked = $on
    if ($on -and -not $script:Tray) {
        $script:Tray = New-Tray
        try { $script:Tray.ShowBalloonTip(4000, "PC Manager widget", 'Click-through is on. Right-click this tray icon to turn it off.', 'Info') } catch { }
    } elseif (-not $on -and $script:Tray) { $script:Tray.Visible = $false; $script:Tray.Dispose(); $script:Tray = $null }
}

$menu = New-Object System.Windows.Forms.ContextMenuStrip
[void]$menu.Items.Add("Open PC Manager", $null, { try { Open-Gift } catch { } })
$miClick = New-Object System.Windows.Forms.ToolStripMenuItem('Click-through')
$miClick.Add_Click({ try { Set-ClickThrough (-not $miClick.Checked) } catch { Log-Once 'clickthrough' $_ } })
[void]$menu.Items.Add($miClick)
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
[void]$menu.Items.Add('Close', $null, { try { $form.Close() } catch { } })
$form.ContextMenuStrip = $menu

# ---- data
$script:Ser = $null
function Get-V($obj, [string[]]$path) {
    $cur = $obj
    foreach ($k in $path) {
        if ($cur -is [System.Collections.Generic.IDictionary[string, object]]) { if ($cur.ContainsKey($k)) { $cur = $cur[$k] } else { return $null } } else { return $null }
    }
    if ($null -eq $cur) { return $null }
    try { $d = [double]$cur; if ([double]::IsNaN($d)) { return $null }; return $d } catch { return $null }
}
function First-V($obj, [object[]]$paths, [switch]$Positive) { foreach ($p in $paths) { $v = Get-V $obj $p; if ($null -ne $v -and (-not $Positive -or $v -gt 0)) { return $v } }; return $null }   # -Positive: sensors report 0 when unreadable

$script:Nv = $null
foreach ($p in @("$env:WINDIR\System32\nvidia-smi.exe", "$env:ProgramFiles\NVIDIA Corporation\NVSMI\nvidia-smi.exe")) { if (Test-Path $p) { $script:Nv = $p; break } }
$script:NvCache = $null; $script:NvAt = [DateTime]::MinValue
function Get-NvSmi {   # fallback only (live.json missing or stale); at most every 6 s
    if (-not $script:Nv) { return $null }
    if (([DateTime]::Now - $script:NvAt).TotalSeconds -lt 10) { return $script:NvCache }   # never more than once per 10 s
    $script:NvAt = [DateTime]::Now
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo($script:Nv, '--query-gpu=temperature.gpu,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits -i 0')
        $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.RedirectStandardOutput = $true
        $pr = [System.Diagnostics.Process]::Start($psi)
        $rt = $pr.StandardOutput.ReadToEndAsync()
        if (-not $pr.WaitForExit(3000)) { try { $pr.Kill() } catch { }; $pr.Dispose(); $script:NvCache = $null; return $null }   # 3 s timeout + kill
        $txt = $rt.Result; $pr.Dispose()
        $f = $txt.Trim().Split(',')
        if ($f.Count -ge 4) {
            $n = foreach ($x in $f) { $d = 0.0; if ([double]::TryParse($x.Trim(), [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d)) { $d } else { $null } }
            $script:NvCache = @{ temp = $n[0]; load = $n[1]; vramUsedMB = $n[2]; vramTotalMB = $n[3] }
        } else { $script:NvCache = $null }
    } catch { $script:NvCache = $null }
    $script:NvCache
}

function Fmt-Temp($tc) { if ($null -eq $tc) { return '--' }; $tc = [double]$tc; if ($tc -le 0 -or $tc -gt 150) { return '--' }; ('{0:0} {1}C / {2:0} {1}F' -f [math]::Round($tc), $Deg, [math]::Round($tc * 9 / 5 + 32)) }
function Fmt-Pct($p) { if ($null -eq $p) { '--' } else { '{0:0}%' -f [math]::Max(0.0, [math]::Min(100.0, [double]$p)) } }
function Temp-Color($tc, $warn, $hot) { if ($null -eq $tc) { $C.ink } elseif ($tc -ge $hot) { $C.red } elseif ($tc -ge $warn) { $C.amber } else { $C.ink } }   # never name a variable $c / $s here: names are case-insensitive ($C colors, $S scale)

function Update-Data {
    $live = $null
    try {
        $fi = New-Object System.IO.FileInfo($LivePath)
        if ($fi.Exists -and ([DateTime]::Now - $fi.LastWriteTime).TotalSeconds -lt 10) {
            if (-not $script:Ser) { Add-Type -AssemblyName System.Web.Extensions; $script:Ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer; $script:Ser.MaxJsonLength = 8MB }
            $fs = New-Object System.IO.FileStream($LivePath, 'Open', 'Read', 'ReadWrite, Delete')
            try { $txt = (New-Object System.IO.StreamReader($fs)).ReadToEnd() } finally { $fs.Dispose() }
            $live = $script:Ser.DeserializeObject($txt)
            if ($live -isnot [System.Collections.Generic.IDictionary[string, object]]) { $live = $null }
        }
    } catch { $live = $null }

    $cpuL0 = [HGW.N]::CpuLoad()   # always sample so the fallback has a baseline (cheap syscall)
    if ($live) {
        $cpuT = First-V $live @(@('cpu','packageTemp'), @('cpu','ccdTemp'), @('cpu','temp')) -Positive
        $cpuL = First-V $live @(,@('cpu','load'))
        $gpuT = First-V $live @(,@('gpu','temp')) -Positive
        $gpuL = First-V $live @(,@('gpu','load'))
        $vU   = First-V $live @(,@('gpu','vramUsedMB'))
        $vT   = First-V $live @(,@('gpu','vramTotalMB'))
        $rU   = First-V $live @(,@('ram','usedGB'))
        $rT   = First-V $live @(,@('ram','totalGB'))
        $rP   = First-V $live @(,@('ram','loadPct'))
    } else {
        $cpuT = $null; $cpuL = $null; $gpuT = $null; $gpuL = $null; $vU = $null; $vT = $null; $rU = $null; $rT = $null; $rP = $null
        $nv = Get-NvSmi
        if ($nv) { $gpuT = $nv.temp; $gpuL = $nv.load; $vU = $nv.vramUsedMB; $vT = $nv.vramTotalMB }
    }
    if ($null -eq $cpuL) { $cpuL = $cpuL0 }
    if ($null -eq $rU -or -not $rT) { $r = [HGW.N]::Ram(); if ($r) { $rU = $r[0]; $rT = $r[1] } }
    if ($null -eq $rP -and $null -ne $rU -and $rT) { $rP = 100 * $rU / $rT }

    $v = $script:V
    $v.cpuT = Fmt-Temp $cpuT; $v.cpuTc = Temp-Color $cpuT 80 86; $v.cpuL = Fmt-Pct $cpuL
    $v.gpuT = Fmt-Temp $gpuT; $v.gpuTc = Temp-Color $gpuT 78 84; $v.gpuL = Fmt-Pct $gpuL
    if ($null -ne $vU -and $vT) { $v.vram = '{0:0.0} / {1:0} GB' -f ($vU / 1024), ($vT / 1024); $v.vramP = Fmt-Pct (100 * $vU / $vT) }
    elseif ($null -ne $vU) { $v.vram = '{0:0.0} GB' -f ($vU / 1024); $v.vramP = '--' } else { $v.vram = '--'; $v.vramP = '--' }
    if ($null -ne $rU -and $rT) { $v.ram = '{0:0.0} / {1:0} GB' -f $rU, $rT } else { $v.ram = '--' }
    $v.ramP = Fmt-Pct $rP
    $v.live = [bool]$live
    $form.Invalidate()
}

# ---- tooltip (basic vs live)
$tip = New-Object System.Windows.Forms.ToolTip
$script:TipLive = $null

# ---- timer: data every 2 s, close-event check, working-set trim every 30 s
$script:Tick = 0
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.Add_Tick({
  try {
    try { if ($closeEvt.WaitOne(0)) { $timer.Stop(); $form.Close(); return } } catch { }
    # hide while a fullscreen D3D game runs (QUNS_RUNNING_D3D_FULL_SCREEN = 3): a topmost layered window can cost FPS / VRR
    $qs = 0; try { [void][HGW.N]::SHQueryUserNotificationState([ref]$qs) } catch { }
    if ($qs -eq 3) { if ($form.Visible) { $form.Hide() }; return } elseif (-not $form.Visible) { $form.Show() }
    try { Update-Data } catch { if (-not $script:Logged) { $script:Logged = $true; Write-Log ("update: $($_.Exception.Message) @ line $($_.InvocationInfo.ScriptLineNumber)") } }
    if ($script:TipLive -ne $script:V.live) {
        $script:TipLive = $script:V.live
        $tip.SetToolTip($form, $(if ($script:V.live) { "Live sensors (PC Manager collector)" } else { 'Basic mode: CPU temperature appears when the sensor service is running' }))
    }
    $script:Tick++
    if ($script:Tick -eq 2 -or ($script:Tick % 15) -eq 0) { try { [HGW.N]::Trim() } catch { } }
  } catch { Log-Once 'tick' $_ }
})

if ($Screenshot) {
    $shot = New-Object System.Windows.Forms.Timer
    $shot.Interval = 5000
    $shot.Add_Tick({
        try { $shot.Stop() } catch { }
        try {
            $m = Px 20
            $bmp = New-Object System.Drawing.Bitmap ($form.Width + 2 * $m), ($form.Height + 2 * $m)
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            $g.CopyFromScreen(($form.Left - $m), ($form.Top - $m), 0, 0, $bmp.Size)
            $bmp.Save($ScreenshotPath, [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()
        } catch { Write-Log "screenshot: $($_.Exception.Message)" }
    })
    $shot.Start()
}

$form.Add_FormClosing({
    try { $timer.Stop() } catch { }; Save-Pos
    try { if ($script:Tray) { $script:Tray.Visible = $false; $script:Tray.Dispose() } } catch { }; $script:Tray = $null
})

try { Update-Data } catch { Write-Log ("first update: $($_.Exception.Message) @ line $($_.InvocationInfo.ScriptLineNumber)") }
$timer.Start()
try {
    [System.Windows.Forms.Application]::Run($form)
} finally {
    try { $mutex.ReleaseMutex() } catch { }
    $mutex.Dispose(); $closeEvt.Dispose()
}
