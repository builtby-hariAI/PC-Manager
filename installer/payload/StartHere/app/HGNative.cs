// Native helpers for PC Manager server (compiled by server.ps1 with Add-Type, offline).
//  * HGDisplay: current mode + best refresh rate of the primary display (EnumDisplaySettings).
//  * HGQr: tiny QR Code encoder (byte mode, ECC level M, versions 1-10), written for this app,
//          following the public ISO/IEC 18004 algorithm. Output: SVG. No network, no external service.
//  * HGFs: fast folder size/count (skips folders it cannot read). Read-only.
//  * HGHist: buckets telemetry CSV rows into <= N points (averages) for /api/history.
//  * HGIcon: icon resource -> PNG bytes; shell refresh after an icon change.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class HGFs {
    // returns { bytes, files }; extensions (lower-case, with dot) optional filter; maxDepth -1 = unlimited
    public static long[] Size(string root, string[] exts, int maxDepth) {
        long bytes = 0, files = 0;
        if (!Directory.Exists(root)) return new long[] { -1, 0 };
        var set = exts == null || exts.Length == 0 ? null : new HashSet<string>(exts, StringComparer.OrdinalIgnoreCase);
        var stack = new Stack<KeyValuePair<string, int>>(); stack.Push(new KeyValuePair<string, int>(root, 0));
        while (stack.Count > 0) {
            var cur = stack.Pop();
            try {
                var di = new DirectoryInfo(cur.Key);
                foreach (var f in di.EnumerateFiles()) {
                    if (set != null && !set.Contains(f.Extension)) continue;
                    try { bytes += f.Length; files++; } catch { }
                }
                if (maxDepth < 0 || cur.Value < maxDepth)
                    foreach (var d in di.EnumerateDirectories())
                        if ((d.Attributes & FileAttributes.ReparsePoint) == 0) stack.Push(new KeyValuePair<string, int>(d.FullName, cur.Value + 1));
            } catch { }
        }
        return new long[] { bytes, files };
    }
}

public class HGHist {
    DateTime from, to; int n; string[] want; double bucketSec;
    double[,] sum; int[,] cnt;
    public HGHist(DateTime from, DateTime to, int buckets, string[] want) {
        this.from = from; this.to = to; this.n = Math.Max(1, buckets); this.want = want;
        bucketSec = Math.Max(1.0, (to - from).TotalSeconds / n);
        sum = new double[n, want.Length]; cnt = new int[n, want.Length];
    }
    public double BucketSec { get { return bucketSec; } }
    // CSV text with a header row; first column = ISO local timestamp (or yyyy-MM-dd for daily summaries)
    public void AddCsv(string text, string suffix) {
        using (var sr = new StringReader(text)) {
            string head = sr.ReadLine(); if (head == null) return;
            var cols = head.Split(',');
            var idx = new int[want.Length];
            for (int w = 0; w < want.Length; w++) { idx[w] = -1; for (int c = 1; c < cols.Length; c++) if (cols[c].Trim() == want[w] + suffix) idx[w] = c; }
            string line;
            while ((line = sr.ReadLine()) != null) {
                var p = line.Split(','); if (p.Length < 2) continue;
                DateTime t; if (!DateTime.TryParse(p[0], CultureInfo.InvariantCulture, DateTimeStyles.AssumeLocal, out t)) continue;
                if (t < from || t > to) continue;
                int b = (int)((t - from).TotalSeconds / bucketSec); if (b >= n) b = n - 1; if (b < 0) continue;
                for (int w = 0; w < want.Length; w++) {
                    int c = idx[w]; if (c < 0 || c >= p.Length) continue;
                    double v; if (double.TryParse(p[c], NumberStyles.Float, CultureInfo.InvariantCulture, out v)) { if ((want[w].EndsWith("_load") || want[w].EndsWith("_pct")) && (v < 0 || v > 100)) continue; sum[b, w] += v; cnt[b, w]++; }
                }
            }
        }
    }
    // returns { times (ISO), series[w][] (double or NaN) } for non-empty buckets only
    public object[] Result() {
        var times = new List<string>(); var ser = new List<double?>[want.Length];
        for (int w = 0; w < want.Length; w++) ser[w] = new List<double?>();
        for (int b = 0; b < n; b++) {
            bool any = false; for (int w = 0; w < want.Length; w++) if (cnt[b, w] > 0) any = true;
            if (!any) continue;
            times.Add(from.AddSeconds((b + 0.5) * bucketSec).ToString("yyyy-MM-ddTHH:mm:ss"));
            for (int w = 0; w < want.Length; w++) ser[w].Add(cnt[b, w] > 0 ? (double?)Math.Round(sum[b, w] / cnt[b, w], 2) : null);
        }
        var arr = new object[want.Length]; for (int w = 0; w < want.Length; w++) arr[w] = ser[w].ToArray();
        return new object[] { times.ToArray(), arr };
    }
}

public static class HGIcon {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, IntPtr[] icons, int[] ids, uint n, uint flags);
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);
    [DllImport("shell32.dll")] static extern void SHChangeNotify(int ev, uint flags, IntPtr a, IntPtr b);
    public static byte[] Png(string file, int index, int size) {
        var h = new IntPtr[1]; var ids = new int[1];
        uint got = PrivateExtractIcons(file, index, size, size, h, ids, 1, 0);
        if (got == 0 || got == 0xFFFFFFFF || h[0] == IntPtr.Zero) return null;
        try {
            using (var ico = System.Drawing.Icon.FromHandle(h[0]))
            using (var bmp = ico.ToBitmap())
            using (var ms = new MemoryStream()) { bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png); return ms.ToArray(); }
        } finally { DestroyIcon(h[0]); }
    }
    public static void RefreshShell() { SHChangeNotify(0x08000000, 0x1000, IntPtr.Zero, IntPtr.Zero); }  // SHCNE_ASSOCCHANGED, SHCNF_FLUSH
}

public static class HGDisplay {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DEVMODE {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
        public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra;
        public int dmFields, dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput;
        public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
        public short dmLogPixels;
        public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
        public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
    }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool EnumDisplaySettings(string dev, int mode, ref DEVMODE dm);

    // returns { width, height, hz, maxHzAtCurrent, nativeWidth, nativeHeight, maxHzAtNative }
    public static int[] Get() {
        DEVMODE cur = new DEVMODE(); cur.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
        if (!EnumDisplaySettings(null, -1, ref cur)) return null;
        int maxCur = 0, nw = 0, nh = 0, maxNative = 0;
        DEVMODE m = new DEVMODE(); m.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
        var modes = new List<int[]>();
        for (int i = 0; EnumDisplaySettings(null, i, ref m); i++) {
            modes.Add(new int[] { m.dmPelsWidth, m.dmPelsHeight, m.dmDisplayFrequency });
            if ((long)m.dmPelsWidth * m.dmPelsHeight > (long)nw * nh) { nw = m.dmPelsWidth; nh = m.dmPelsHeight; }
        }
        foreach (var x in modes) {
            if (x[0] == cur.dmPelsWidth && x[1] == cur.dmPelsHeight && x[2] > maxCur) maxCur = x[2];
            if (x[0] == nw && x[1] == nh && x[2] > maxNative) maxNative = x[2];
        }
        return new int[] { cur.dmPelsWidth, cur.dmPelsHeight, cur.dmDisplayFrequency, maxCur, nw, nh, maxNative };
    }
}

public static class HGQr {
    // ECC level M: total codewords, ecc per block, blocks in group 1, data cw per g1 block, blocks g2, data cw per g2 block
    static readonly int[,] T = {
        {0,0,0,0,0,0},
        {26,10,1,16,0,0},{44,16,1,28,0,0},{70,26,1,44,0,0},{100,18,2,32,0,0},{134,24,2,43,0,0},
        {172,16,4,27,0,0},{196,18,4,31,0,0},{242,22,2,38,2,39},{292,22,3,36,2,37},{346,26,4,43,1,44}
    };
    static readonly int[][] Align = {
        new int[0], new int[0], new[]{6,18}, new[]{6,22}, new[]{6,26}, new[]{6,30}, new[]{6,34},
        new[]{6,22,38}, new[]{6,24,42}, new[]{6,26,46}, new[]{6,28,50}
    };

    static int Mul(int x, int y) { int z = 0; for (int i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >> 7) * 0x11D); z ^= ((y >> i) & 1) * x; } return z & 0xFF; }
    static int[] Divisor(int deg) {
        int[] r = new int[deg]; r[deg - 1] = 1; int root = 1;
        for (int i = 0; i < deg; i++) { for (int j = 0; j < deg; j++) { r[j] = Mul(r[j], root); if (j + 1 < deg) r[j] ^= r[j + 1]; } root = Mul(root, 2); }
        return r;
    }
    static int[] Remainder(int[] data, int[] div) {
        int[] r = new int[div.Length];
        foreach (int b in data) { int f = b ^ r[0]; Array.Copy(r, 1, r, 0, r.Length - 1); r[r.Length - 1] = 0; for (int i = 0; i < r.Length; i++) r[i] ^= Mul(div[i], f); }
        return r;
    }

    // symbol state; arrays are indexed [y,x]
    class Q { public int size; public bool[,] mod, fn; }

    static void Set(Q q, int x, int y, bool dark) { q.mod[y, x] = dark; q.fn[y, x] = true; }

    static void DrawFunction(Q q, int ver) {
        int s = q.size;
        for (int i = 0; i < s; i++) { Set(q, 6, i, i % 2 == 0); Set(q, i, 6, i % 2 == 0); }
        int[][] fp = { new[]{3,3}, new[]{s-4,3}, new[]{3,s-4} };
        foreach (var p in fp)
            for (int dy = -4; dy <= 4; dy++) for (int dx = -4; dx <= 4; dx++) {
                int d = Math.Max(Math.Abs(dx), Math.Abs(dy)); int xx = p[0] + dx, yy = p[1] + dy;
                if (xx >= 0 && xx < s && yy >= 0 && yy < s) Set(q, xx, yy, d != 2 && d != 4);
            }
        int[] a = Align[ver]; int n = a.Length;
        for (int i = 0; i < n; i++) for (int j = 0; j < n; j++) {
            if ((i == 0 && j == 0) || (i == 0 && j == n - 1) || (i == n - 1 && j == 0)) continue;
            for (int dy = -2; dy <= 2; dy++) for (int dx = -2; dx <= 2; dx++) Set(q, a[i] + dx, a[j] + dy, Math.Max(Math.Abs(dx), Math.Abs(dy)) != 1);
        }
        DrawFormat(q, 0);
        if (ver >= 7) {
            int rem = ver; for (int i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1F25);
            int bits = (ver << 12) | (rem & 0xFFF);
            for (int i = 0; i < 18; i++) { bool b = ((bits >> i) & 1) != 0; int x = s - 11 + i % 3, y = i / 3; Set(q, x, y, b); Set(q, y, x, b); }
        }
    }
    static int FormatBits(int mask) {
        int data = (0 << 3) | mask;   // ECC M = 00
        int rem = data; for (int i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
        return ((data << 10) | rem) ^ 0x5412;
    }
    static void DrawFormat(Q q, int mask) {
        int bits = FormatBits(mask), s = q.size;
        for (int i = 0; i <= 5; i++) Set(q, 8, i, ((bits >> i) & 1) != 0);
        Set(q, 8, 7, ((bits >> 6) & 1) != 0); Set(q, 8, 8, ((bits >> 7) & 1) != 0); Set(q, 7, 8, ((bits >> 8) & 1) != 0);
        for (int i = 9; i < 15; i++) Set(q, 14 - i, 8, ((bits >> i) & 1) != 0);
        for (int i = 0; i < 8; i++) Set(q, s - 1 - i, 8, ((bits >> i) & 1) != 0);
        for (int i = 8; i < 15; i++) Set(q, 8, s - 15 + i, ((bits >> i) & 1) != 0);
        Set(q, 8, s - 8, true);
    }
    static bool MaskBit(int m, int x, int y) {
        switch (m) {
            case 0: return (x + y) % 2 == 0; case 1: return y % 2 == 0; case 2: return x % 3 == 0; case 3: return (x + y) % 3 == 0;
            case 4: return (x / 3 + y / 2) % 2 == 0; case 5: return x * y % 2 + x * y % 3 == 0;
            case 6: return (x * y % 2 + x * y % 3) % 2 == 0; default: return ((x + y) % 2 + x * y % 3) % 2 == 0;
        }
    }
    static void ApplyMask(Q q, int m) { for (int y = 0; y < q.size; y++) for (int x = 0; x < q.size; x++) if (!q.fn[y, x] && MaskBit(m, x, y)) q.mod[y, x] = !q.mod[y, x]; }
    static int Penalty(Q q) {
        int s = q.size, p = 0, dark = 0;
        for (int y = 0; y < s; y++) { int run = 1; for (int x = 1; x < s; x++) { if (q.mod[y, x] == q.mod[y, x - 1]) { run++; if (run == 5) p += 3; else if (run > 5) p++; } else run = 1; } }
        for (int x = 0; x < s; x++) { int run = 1; for (int y = 1; y < s; y++) { if (q.mod[y, x] == q.mod[y - 1, x]) { run++; if (run == 5) p += 3; else if (run > 5) p++; } else run = 1; } }
        for (int y = 0; y < s - 1; y++) for (int x = 0; x < s - 1; x++) { bool c = q.mod[y, x]; if (c == q.mod[y, x + 1] && c == q.mod[y + 1, x] && c == q.mod[y + 1, x + 1]) p += 3; }
        for (int y = 0; y < s; y++) for (int x = 0; x < s; x++) if (q.mod[y, x]) dark++;
        int total = s * s; int k = (Math.Abs(dark * 20 - total * 10) + total - 1) / total - 1; p += Math.Max(0, k) * 10;
        return p;
    }

    public static bool[,] Encode(string text) { return Encode(text, -1); }
    public static bool[,] Encode(string text, int forcedMask) {
        byte[] data = Encoding.UTF8.GetBytes(text);
        int ver = 0;
        for (int v = 1; v <= 10; v++) {
            int dataCw = T[v, 2] * T[v, 3] + T[v, 4] * T[v, 5];
            int bitsNeeded = 4 + (v < 10 ? 8 : 16) + data.Length * 8;
            if (bitsNeeded <= dataCw * 8) { ver = v; break; }
        }
        if (ver == 0) throw new ArgumentException("text too long for QR v10-M");
        int cap = T[ver, 2] * T[ver, 3] + T[ver, 4] * T[ver, 5];
        var bb = new List<bool>();
        Action<int, int> app = (val, len) => { for (int i = len - 1; i >= 0; i--) bb.Add(((val >> i) & 1) != 0); };
        app(4, 4); app(data.Length, ver < 10 ? 8 : 16); foreach (byte b in data) app(b, 8);
        app(0, Math.Min(4, cap * 8 - bb.Count));
        app(0, (8 - bb.Count % 8) % 8);
        for (int pad = 0xEC; bb.Count < cap * 8; pad ^= 0xEC ^ 0x11) app(pad, 8);
        int[] dcw = new int[cap];
        for (int i = 0; i < bb.Count; i++) if (bb[i]) dcw[i >> 3] |= 1 << (7 - (i & 7));

        // split into blocks, compute ECC, interleave
        int ecLen = T[ver, 1]; int[] div = Divisor(ecLen);
        var blocks = new List<int[]>(); var eccs = new List<int[]>(); int k = 0;
        for (int g = 0; g < 2; g++) {
            int nb = T[ver, 2 + g * 2], len = T[ver, 3 + g * 2];
            for (int b = 0; b < nb; b++) { int[] blk = new int[len]; Array.Copy(dcw, k, blk, 0, len); k += len; blocks.Add(blk); eccs.Add(Remainder(blk, div)); }
        }
        var outCw = new List<int>(); int maxLen = 0; foreach (var b in blocks) maxLen = Math.Max(maxLen, b.Length);
        for (int i = 0; i < maxLen; i++) foreach (var b in blocks) if (i < b.Length) outCw.Add(b[i]);
        for (int i = 0; i < ecLen; i++) foreach (var e in eccs) outCw.Add(e[i]);
        if (outCw.Count != T[ver, 0]) throw new Exception("codeword count mismatch");

        Q q = new Q(); q.size = ver * 4 + 17; q.mod = new bool[q.size, q.size]; q.fn = new bool[q.size, q.size];
        DrawFunction(q, ver);
        int bit = 0, total = outCw.Count * 8, s = q.size;
        for (int right = s - 1; right >= 1; right -= 2) {
            if (right == 6) right = 5;
            for (int vert = 0; vert < s; vert++) for (int j = 0; j < 2; j++) {
                int x = right - j; bool up = ((right + 1) & 2) == 0; int y = up ? s - 1 - vert : vert;
                if (!q.fn[y, x] && bit < total) { q.mod[y, x] = ((outCw[bit >> 3] >> (7 - (bit & 7))) & 1) != 0; bit++; }
            }
        }
        int best = forcedMask, bestP = int.MaxValue;
        for (int m = 0; m < 8 && forcedMask < 0; m++) { ApplyMask(q, m); DrawFormat(q, m); int p = Penalty(q); if (p < bestP) { bestP = p; best = m; } ApplyMask(q, m); }
        ApplyMask(q, best); DrawFormat(q, best);
        return q.mod;
    }

    public static string Svg(string text, int px) {
        bool[,] m = Encode(text); int s = m.GetLength(0), qz = 4, dim = s + qz * 2;
        var sb = new StringBuilder();
        sb.AppendFormat("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {0} {0}\" width=\"{1}\" height=\"{1}\" shape-rendering=\"crispEdges\"><rect width=\"100%\" height=\"100%\" fill=\"#fff\"/><path fill=\"#000\" d=\"", dim, px);
        for (int y = 0; y < s; y++) for (int x = 0; x < s; x++) if (m[y, x]) sb.AppendFormat("M{0} {1}h1v1h-1z", x + qz, y + qz);
        sb.Append("\"/></svg>");
        return sb.ToString();
    }

    // Self-check: read the symbol back (format info, unmask, de-interleave, RS syndromes, byte-mode payload).
    public static string Decode(bool[,] mod) {
        int s = mod.GetLength(0), ver = (s - 17) / 4;
        int fmt = 0; for (int i = 0; i <= 5; i++) if (mod[i, 8]) fmt |= 1 << i;
        if (mod[7, 8]) fmt |= 1 << 6; if (mod[8, 8]) fmt |= 1 << 7; if (mod[8, 7]) fmt |= 1 << 8;
        for (int i = 9; i < 15; i++) if (mod[8, 14 - i]) fmt |= 1 << i;
        int mask = -1; for (int m = 0; m < 8; m++) if (FormatBits(m) == fmt) mask = m;
        if (mask < 0) throw new Exception("format info not recognised (ECC M expected)");
        int fmt2 = 0; for (int i = 0; i < 8; i++) if (mod[8, s - 1 - i]) fmt2 |= 1 << i; for (int i = 8; i < 15; i++) if (mod[s - 15 + i, 8]) fmt2 |= 1 << i;
        if (fmt2 != fmt) throw new Exception("format copies differ");
        Q q = new Q(); q.size = s; q.mod = new bool[s, s]; q.fn = new bool[s, s]; DrawFunction(q, ver);
        var bits = new List<bool>();
        for (int right = s - 1; right >= 1; right -= 2) {
            if (right == 6) right = 5;
            for (int vert = 0; vert < s; vert++) for (int j = 0; j < 2; j++) {
                int x = right - j; bool up = ((right + 1) & 2) == 0; int y = up ? s - 1 - vert : vert;
                if (!q.fn[y, x]) bits.Add(mod[y, x] ^ MaskBit(mask, x, y));
            }
        }
        int totalCw = T[ver, 0]; int[] cw = new int[totalCw];
        for (int i = 0; i < totalCw * 8; i++) if (bits[i]) cw[i >> 3] |= 1 << (7 - (i & 7));
        int ecLen = T[ver, 1]; var lens = new List<int>();
        for (int g = 0; g < 2; g++) for (int b = 0; b < T[ver, 2 + g * 2]; b++) lens.Add(T[ver, 3 + g * 2]);
        int nb = lens.Count; var blocks = new List<int>[nb]; for (int b = 0; b < nb; b++) blocks[b] = new List<int>();
        int k = 0, maxLen = 0; foreach (int l in lens) maxLen = Math.Max(maxLen, l);
        for (int i = 0; i < maxLen; i++) for (int b = 0; b < nb; b++) if (i < lens[b]) blocks[b].Add(cw[k++]);
        for (int i = 0; i < ecLen; i++) for (int b = 0; b < nb; b++) blocks[b].Add(cw[k++]);
        var data = new List<int>();
        for (int b = 0; b < nb; b++) {
            // syndromes S_i = r(alpha^i), i = 0..ecLen-1 must all be zero
            int[] r = blocks[b].ToArray(); int a = 1;
            for (int i = 0; i < ecLen; i++) { int v = 0; foreach (int c in r) v = Mul(v, a) ^ c; if (v != 0) throw new Exception("RS syndrome non-zero in block " + b); a = Mul(a, 2); }
            for (int i = 0; i < lens[b]; i++) data.Add(r[i]);
        }
        var db = new List<bool>(); foreach (int c in data) for (int i = 7; i >= 0; i--) db.Add(((c >> i) & 1) != 0);
        Func<int, int, int> rd = (pos, len) => { int v = 0; for (int i = 0; i < len; i++) v = (v << 1) | (db[pos + i] ? 1 : 0); return v; };
        if (rd(0, 4) != 4) throw new Exception("not byte mode");
        int cl = ver < 10 ? 8 : 16; int n = rd(4, cl); var outb = new byte[n];
        for (int i = 0; i < n; i++) outb[i] = (byte)rd(4 + cl + i * 8, 8);
        return Encoding.UTF8.GetString(outb);
    }
}

public static class HGMem {
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool SetProcessWorkingSetSize(IntPtr p, IntPtr min, IntPtr max);
    public static void Trim() { SetProcessWorkingSetSize(GetCurrentProcess(), (IntPtr)(-1), (IntPtr)(-1)); }
}