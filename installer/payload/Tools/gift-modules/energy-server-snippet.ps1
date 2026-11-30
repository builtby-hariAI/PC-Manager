# PC Manager - ENERGY endpoint snippet (read-only, offline, cached 10 min).
# HOW TO PASTE (2 parts):
#   PART 1: append everything between the BEGIN/END markers below to app\server-ext.ps1 (the function library).
#   PART 2: add this one line inside Invoke-HGExtRoute, in the GET switch, next to 'history':
#             'energy'       { & $send (Get-HGEnergy $ctx); return $true }
# GET /api/energy?range=7d|30d|90d[&rest=60]
#   rest = rest-of-system watts estimate (0-400, default 60). The view sends its setting energy.restW.
# Maths: C# (int64 ticks, double watts), InvariantCulture parsing. Each 10 s CSV row counts for
#   min(gap to previous row, 10 s); missing rows (PC off/asleep) count for nothing, so gaps are excluded.
#   A missing cpu_power / gpu_power cell reuses the last value seen within 60 s, else 0 W.
#   gpu_load values outside 0..100 are ignored (seen in the wild: 11166914970.6).

# ======================= BEGIN ENERGY SNIPPET =======================
if (-not ('HGEnergy' -as [type])) {
Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Globalization;
public class HGEnergy {
    public double RestW;
    public long ReadFrom, RangeFrom, To, BucketTicks;
    long[] sS; long[] sE;
    public double[] SessJ; public double[] SessSec;
    // per day: 0 totJ, 1 cpuJ, 2 gpuJ, 3 restJ, 4 sec
    public SortedDictionary<string, double[]> Days = new SortedDictionary<string, double[]>();
    public double[] HeatSum = new double[168]; public long[] HeatN = new long[168];
    public SortedDictionary<long, double[]> Buckets = new SortedDictionary<long, double[]>();
    // split: 0 gamingJ 1 gamingSec 2 activeJ 3 activeSec 4 idleJ 5 idleSec
    public double[] Split = new double[6];
    public long Rows; public double PeakW; public long PeakTicks; public double RangeJ; public double RangeSec;
    static readonly CultureInfo IC = CultureInfo.InvariantCulture;
    public HGEnergy(DateTime readFrom, DateTime rangeFrom, DateTime to, int bucketSec, double restW, long[] ss, long[] se) {
        ReadFrom = readFrom.Ticks; RangeFrom = rangeFrom.Ticks; To = to.Ticks; BucketTicks = (long)bucketSec * TimeSpan.TicksPerSecond;
        RestW = restW; sS = ss; sE = se; SessJ = new double[ss.Length]; SessSec = new double[ss.Length];
    }
    static bool Num(string s, out double v) {
        v = 0; if (string.IsNullOrEmpty(s)) return false;
        if (!double.TryParse(s, NumberStyles.Float, IC, out v)) return false;
        return !double.IsNaN(v) && !double.IsInfinity(v);
    }
    int Sess(long t) {
        int lo = 0, hi = sS.Length - 1;
        while (lo <= hi) { int m = (lo + hi) >> 1; if (sS[m] <= t) lo = m + 1; else hi = m - 1; }
        if (hi >= 0 && t < sE[hi]) return hi;
        return -1;
    }
    public void AddCsv(string text) {
        if (string.IsNullOrEmpty(text)) return;
        string[] lines = text.Split('\n');
        if (lines.Length < 2) return;
        string[] head = lines[0].Trim().TrimStart((char)0xFEFF).Split(',');
        int iCpu = Array.IndexOf(head, "cpu_power"), iGpu = Array.IndexOf(head, "gpu_power");
        int iCl = Array.IndexOf(head, "cpu_load"), iGl = Array.IndexOf(head, "gpu_load");
        if (iCpu < 0 && iGpu < 0) return;
        long prev = 0, lastCpuT = 0, lastGpuT = 0; double lastCpu = 0, lastGpu = 0;
        long ten = 10 * TimeSpan.TicksPerSecond, sixty = 60 * TimeSpan.TicksPerSecond;
        for (int i = 1; i < lines.Length; i++) {
            string ln = lines[i].TrimEnd('\r');
            if (ln.Length < 19) continue;
            string[] c = ln.Split(',');
            DateTime ts;
            if (!DateTime.TryParseExact(c[0], "yyyy-MM-ddTHH:mm:ss", IC, DateTimeStyles.None, out ts)) continue;
            long t = ts.Ticks;
            if (t < ReadFrom || t > To) { prev = t; continue; }
            long dt = ten;
            if (prev > 0 && t > prev && t - prev < ten) dt = t - prev;
            if (prev > 0 && t <= prev) { prev = t; continue; }  // duplicate / out of order row
            prev = t;
            double cpu, gpu, v;
            if (iCpu >= 0 && iCpu < c.Length && Num(c[iCpu], out v) && v >= 0 && v < 1000) { cpu = v; lastCpu = v; lastCpuT = t; }
            else cpu = (lastCpuT > 0 && t - lastCpuT <= sixty) ? lastCpu : 0;
            if (iGpu >= 0 && iGpu < c.Length && Num(c[iGpu], out v) && v >= 0 && v < 2000) { gpu = v; lastGpu = v; lastGpuT = t; }
            else gpu = (lastGpuT > 0 && t - lastGpuT <= sixty) ? lastGpu : 0;
            double sec = (double)dt / TimeSpan.TicksPerSecond;
            double w = cpu + gpu + RestW;
            Rows++;
            string day = c[0].Substring(0, 10);
            double[] d;
            if (!Days.TryGetValue(day, out d)) { d = new double[5]; Days[day] = d; }
            d[0] += w * sec; d[1] += cpu * sec; d[2] += gpu * sec; d[3] += RestW * sec; d[4] += sec;
            if (t < RangeFrom) continue;
            RangeJ += w * sec; RangeSec += sec;
            if (w > PeakW) { PeakW = w; PeakTicks = t; }
            int dow = ((int)ts.DayOfWeek + 6) % 7; // Monday = 0
            int hx = dow * 24 + ts.Hour; HeatSum[hx] += w; HeatN[hx]++;
            long bk = (t - RangeFrom) / BucketTicks;
            double[] b;
            if (!Buckets.TryGetValue(bk, out b)) { b = new double[4]; Buckets[bk] = b; }
            b[0] += w; b[1] += cpu; b[2] += gpu; b[3] += 1;
            int s = Sess(t);
            if (s >= 0) { SessJ[s] += w * sec; SessSec[s] += sec; Split[0] += w * sec; Split[1] += sec; continue; }
            double cl = -1, gl = -1;
            if (iCl >= 0 && iCl < c.Length && Num(c[iCl], out v) && v >= 0 && v <= 100) cl = v;
            if (iGl >= 0 && iGl < c.Length && Num(c[iGl], out v) && v >= 0 && v <= 100) gl = v;
            bool idle = cl >= 0 && cl < 15 && (gl < 0 || gl < 15) && gpu < 60;
            if (idle) { Split[4] += w * sec; Split[5] += sec; } else { Split[2] += w * sec; Split[3] += sec; }
        }
    }
    public long BucketMs(long bk) {
        DateTime local = new DateTime(RangeFrom + bk * BucketTicks + BucketTicks / 2, DateTimeKind.Local);
        return (long)(local.ToUniversalTime() - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
    }
}
'@
}

# GET /api/energy?range=7d|30d|90d[&rest=60]
function Get-HGEnergy($ctx) {
    $range = Get-HGQuery $ctx 'range'; if (-not $range) { $range = '7d' }
    $spans = @{ '7d' = 7; '30d' = 30; '90d' = 90 }
    if (-not $spans.ContainsKey($range)) { return @{ ok = $false; message = 'range must be 7d, 30d or 90d'; code = 400 } }
    $ic = [Globalization.CultureInfo]::InvariantCulture
    $restW = 60.0; $rq = Get-HGQuery $ctx 'rest'
    if ($rq) { $tmp = 0.0; if ([double]::TryParse($rq, [Globalization.NumberStyles]::Float, $ic, [ref]$tmp) -and $tmp -ge 0 -and $tmp -le 400) { $restW = [Math]::Round($tmp, 1) } else { return @{ ok = $false; message = 'rest must be 0-400 W'; code = 400 } } }
    $key = "energy|$range|" + $restW.ToString($ic)
    Get-HGCached $key 600 {
        $days = [int]$spans[$range]
        $now = Get-Date; $today = $now.Date
        $rangeFrom = $today.AddDays(-($days - 1))
        $weekFrom = $today.AddDays(-((([int]$today.DayOfWeek) + 6) % 7))
        $monthFrom = New-Object DateTime($today.Year, $today.Month, 1)
        $readFrom = @($rangeFrom, $weekFrom, $monthFrom | Sort-Object)[0]
        $bucketSec = @{ '7d' = 600; '30d' = 1800; '90d' = 7200 }[$range]

        # sessions (oldest first in the file); keep ones that overlap the read window, sorted by start
        $sess = @()
        $raw = Read-HGJsonFile (Get-HGTelePath 'sessions.json')
        if ($raw) {
            foreach ($s in @($raw)) {
                $st = "$($s.start)$($s.startTime)"; $en = "$($s.end)"
                $a = [DateTimeOffset]::MinValue; $b = [DateTimeOffset]::MinValue
                if (-not [DateTimeOffset]::TryParse($st, $ic, [Globalization.DateTimeStyles]::AssumeLocal, [ref]$a)) { continue }
                if (-not [DateTimeOffset]::TryParse($en, $ic, [Globalization.DateTimeStyles]::AssumeLocal, [ref]$b)) { $b = $a.AddMinutes([double]("0$($s.durationMin)")) }
                $al = $a.LocalDateTime; $bl = $b.LocalDateTime
                if ($bl -lt $readFrom -or $bl -le $al) { continue }
                $title = 'Gaming session'   # never return a game title (hard rule)
                $sess += [pscustomobject]@{ S = $al.Ticks; E = $bl.Ticks; Title = $title; Start = $al.ToString('s', $ic); Dur = [Math]::Round(($bl - $al).TotalMinutes, 1); GpuAvg = $s.gpuPowerAvg }
            }
        }
        $sess = @($sess | Sort-Object S)
        $ss = [long[]]@($sess | ForEach-Object { [long]$_.S }); $se = [long[]]@($sess | ForEach-Object { [long]$_.E })
        if (-not $ss) { $ss = [long[]]@(); $se = [long[]]@() }

        $h = [HGEnergy]::new($readFrom, $rangeFrom, $now, [int]$bucketSec, [double]$restW, $ss, $se)
        $histDir = Get-HGTelePath 'history'
        Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
        for ($d = $readFrom; $d -le $today; $d = $d.AddDays(1)) {
            $name = $d.ToString('yyyy-MM-dd', $ic) + '.csv'; $f = Join-Path $histDir $name
            if (Test-Path -LiteralPath $f) { try { $h.AddCsv([IO.File]::ReadAllText($f)) } catch { Write-HGLog "energy csv $name : $($_.Exception.Message)" }; continue }
            $zip = Join-Path $histDir ('archive\' + $d.ToString('yyyy-MM', $ic) + '.zip')
            if (Test-Path -LiteralPath $zip) {
                $z = $null
                try { $z = [IO.Compression.ZipFile]::OpenRead($zip); $en = $z.Entries | Where-Object { $_.Name -eq $name } | Select-Object -First 1
                    if ($en) { $sr = New-Object IO.StreamReader($en.Open()); $h.AddCsv($sr.ReadToEnd()); $sr.Close() } }
                catch { Write-HGLog "energy zip $zip : $($_.Exception.Message)" } finally { if ($z) { $z.Dispose() } }
            }
        }

        $kwh = { param($j) [Math]::Round([double]$j / 3600000.0, 4) }
        $sumDays = { param($from) $t = 0.0; foreach ($k in $h.Days.Keys) { if ($k -ge $from.ToString('yyyy-MM-dd', $ic)) { $t += $h.Days[$k][0] } }; & $kwh $t }
        $dayList = @()
        for ($d = $rangeFrom; $d -le $today; $d = $d.AddDays(1)) {
            $k = $d.ToString('yyyy-MM-dd', $ic); $v = $null
            if ($h.Days.ContainsKey($k)) { $v = $h.Days[$k] }
            if ($v) { $dayList += [ordered]@{ date = $k; kwh = (& $kwh $v[0]); cpuKwh = (& $kwh $v[1]); gpuKwh = (& $kwh $v[2]); restKwh = (& $kwh $v[3]); hours = [Math]::Round($v[4] / 3600.0, 2) } }
            else { $dayList += [ordered]@{ date = $k; kwh = 0; cpuKwh = 0; gpuKwh = 0; restKwh = 0; hours = 0 } }
        }
        $lt = @(); $ltot = @(); $lcpu = @(); $lgpu = @()
        foreach ($bk in $h.Buckets.Keys) { $b = $h.Buckets[$bk]; $n = $b[3]; $lt += $h.BucketMs($bk); $ltot += [Math]::Round($b[0] / $n, 1); $lcpu += [Math]::Round($b[1] / $n, 1); $lgpu += [Math]::Round($b[2] / $n, 1) }
        $heatW = @(); $heatN = @()
        for ($r = 0; $r -lt 7; $r++) {
            $rw = @(); $rn = @()
            for ($c = 0; $c -lt 24; $c++) { $i = $r * 24 + $c; $n = $h.HeatN[$i]; $rn += [long]$n; if ($n -gt 0) { $rw += [Math]::Round($h.HeatSum[$i] / $n, 1) } else { $rw += $null } }
            $heatW += , @($rw); $heatN += , @($rn)
        }
        $top = @()
        for ($i = 0; $i -lt $sess.Count; $i++) {
            if ($h.SessSec[$i] -lt 60) { continue }
            $top += [ordered]@{ title = $sess[$i].Title; start = $sess[$i].Start; durationMin = $sess[$i].Dur; kwh = (& $kwh $h.SessJ[$i]); avgW = [Math]::Round($h.SessJ[$i] / $h.SessSec[$i], 1); coveredMin = [Math]::Round($h.SessSec[$i] / 60.0, 1) }
        }
        $top = @($top | Sort-Object { $_.kwh } -Descending | Select-Object -First 10)
        $sp = $h.Split
        [ordered]@{
            ok = $true; range = $range; restW = $restW; from = $rangeFrom.ToString('s', $ic); to = $now.ToString('s', $ic)
            bucketSec = $bucketSec; samples = $h.Rows; generatedAt = $now.ToString('s', $ic)
            totals = [ordered]@{
                todayKwh = (& $sumDays $today); weekKwh = (& $sumDays $weekFrom); monthKwh = (& $sumDays $monthFrom)
                rangeKwh = (& $kwh $h.RangeJ); rangeHours = [Math]::Round($h.RangeSec / 3600.0, 2)
                avgW = $(if ($h.RangeSec -gt 0) { [Math]::Round($h.RangeJ / $h.RangeSec, 1) } else { $null })
                peakW = [Math]::Round($h.PeakW, 1); peakAt = $(if ($h.PeakTicks -gt 0) { (New-Object DateTime($h.PeakTicks)).ToString('s', $ic) } else { $null })
                weekFrom = $weekFrom.ToString('yyyy-MM-dd', $ic); monthFrom = $monthFrom.ToString('yyyy-MM-dd', $ic)
            }
            days = @($dayList)
            line = [ordered]@{ t = @($lt); total = @($ltot); cpu = @($lcpu); gpu = @($lgpu) }
            heat = [ordered]@{ rows = @('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'); w = @($heatW); n = @($heatN) }
            split = [ordered]@{
                gaming = [ordered]@{ kwh = (& $kwh $sp[0]); hours = [Math]::Round($sp[1] / 3600.0, 2) }
                active = [ordered]@{ kwh = (& $kwh $sp[2]); hours = [Math]::Round($sp[3] / 3600.0, 2) }
                idle   = [ordered]@{ kwh = (& $kwh $sp[4]); hours = [Math]::Round($sp[5] / 3600.0, 2) }
            }
            topSessions = @($top)
            method = 'Estimate: CPU package power + GPU board power from sensors, plus a fixed rest-of-system figure. Not a wall-meter reading.'
        }
    }
}
# ======================= END ENERGY SNIPPET =======================
