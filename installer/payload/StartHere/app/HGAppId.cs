// PC Manager: own taskbar identity for the Edge --app window.
// Used by PCManager-AppId.ps1 (compiled once to HGAppId.dll). Official shell APIs only:
//   * IPropertyStore on the .lnk  -> System.AppUserModel.ID
//   * SHGetPropertyStoreForWindow -> System.AppUserModel.ID + RelaunchCommand/IconResource/DisplayNameResource
//   * WM_SETICON (big + small) from a multi-size .ico
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

public static class HGAppId {
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    public struct PROPERTYKEY { public Guid fmtid; public uint pid; public PROPERTYKEY(Guid g, uint p) { fmtid = g; pid = p; } }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROPVARIANT { public ushort vt; public ushort r1, r2, r3; public IntPtr p; public IntPtr p2; }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPropertyStore {
        [PreserveSig] int GetCount(out uint c);
        [PreserveSig] int GetAt(uint i, out PROPERTYKEY k);
        [PreserveSig] int GetValue(ref PROPERTYKEY k, out PROPVARIANT v);
        [PreserveSig] int SetValue(ref PROPERTYKEY k, ref PROPVARIANT v);
        [PreserveSig] int Commit();
    }

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IShellLinkW {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder f, int cch, IntPtr fd, uint flags);
        void GetIDList(out IntPtr pidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int cch);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string s);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int cch);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string s);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int cch);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string s);
        void GetHotkey(out short k);
        void SetHotkey(short k);
        void GetShowCmd(out int c);
        void SetShowCmd(int c);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int cch, out int i);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string s, int i);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string s, uint r);
        void Resolve(IntPtr hwnd, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string s);
    }

    static readonly Guid FMTID_AUMID = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    static PROPERTYKEY PK(uint pid) { return new PROPERTYKEY(FMTID_AUMID, pid); }
    const uint PID_RelaunchCommand = 2, PID_RelaunchIcon = 3, PID_RelaunchName = 4, PID_ID = 5;
    const ushort VT_EMPTY = 0, VT_LPWSTR = 31;

    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT v);
    [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore ps);
    [DllImport("shell32.dll")] static extern void SHChangeNotify(int ev, uint flags, IntPtr a, IntPtr b);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, IntPtr[] icons, int[] ids, uint n, uint flags);
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadImage(IntPtr hinst, string name, uint type, int cx, int cy, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr res);
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);

    static PROPVARIANT Str(string s) {
        var v = new PROPVARIANT();
        if (s == null) { v.vt = VT_EMPTY; } else { v.vt = VT_LPWSTR; v.p = Marshal.StringToCoTaskMemUni(s); }
        return v;
    }
    static void Set(IPropertyStore ps, uint pid, string s) {
        var k = PK(pid); var v = Str(s);
        try { int hr = ps.SetValue(ref k, ref v); if (hr < 0) Marshal.ThrowExceptionForHR(hr); } finally { PropVariantClear(ref v); }
    }
    static string Get(IPropertyStore ps, uint pid) {
        var k = PK(pid); PROPVARIANT v;
        if (ps.GetValue(ref k, out v) < 0) return null;
        try { return v.vt == VT_LPWSTR && v.p != IntPtr.Zero ? Marshal.PtrToStringUni(v.p) : null; } finally { PropVariantClear(ref v); }
    }

    // ------------------------------------------------------------------ .ico
    public static readonly int[] Sizes = { 16, 24, 32, 48, 64, 256 };
    static byte[] ExtractPng(string file, int index, int size) {
        var h = new IntPtr[1]; var ids = new int[1];
        uint got = PrivateExtractIcons(file, index, size, size, h, ids, 1, 0);
        if (got == 0 || got == 0xFFFFFFFF || h[0] == IntPtr.Zero) return null;
        try {
            using (var ico = Icon.FromHandle(h[0]))
            using (var bmp = ico.ToBitmap())
            using (var fit = Fit(bmp, size)) return ToPng(fit);
        } finally { DestroyIcon(h[0]); }
    }
    static Bitmap Fit(Image src, int size) {
        var b = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(b)) {
            g.Clear(Color.Transparent); g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.SmoothingMode = SmoothingMode.HighQuality; g.PixelOffsetMode = PixelOffsetMode.HighQuality; g.CompositingQuality = CompositingQuality.HighQuality;
            g.DrawImage(src, new Rectangle(0, 0, size, size));
        }
        return b;
    }
    static byte[] ToPng(Bitmap b) { using (var ms = new MemoryStream()) { b.Save(ms, ImageFormat.Png); return ms.ToArray(); } }
    static void WriteIco(List<byte[]> pngs, List<int> sizes, string outPath) {
        using (var ms = new MemoryStream()) using (var w = new BinaryWriter(ms)) {
            w.Write((ushort)0); w.Write((ushort)1); w.Write((ushort)pngs.Count);
            int off = 6 + 16 * pngs.Count;
            for (int i = 0; i < pngs.Count; i++) {
                int s = sizes[i];
                w.Write((byte)(s >= 256 ? 0 : s)); w.Write((byte)(s >= 256 ? 0 : s)); w.Write((byte)0); w.Write((byte)0);
                w.Write((ushort)1); w.Write((ushort)32); w.Write((uint)pngs[i].Length); w.Write((uint)off);
                off += pngs[i].Length;
            }
            foreach (var p in pngs) w.Write(p);
            w.Flush();
            var dir = Path.GetDirectoryName(outPath); if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
            var tmp = outPath + ".tmp"; File.WriteAllBytes(tmp, ms.ToArray());
            if (File.Exists(outPath)) File.Delete(outPath);
            File.Move(tmp, outPath);
        }
    }
    // icon resource in a dll/exe/ico (file,index) -> multi-size .ico (each size extracted natively, PNG-compressed)
    public static string IcoFromResource(string file, int index, string outPath) {
        var pngs = new List<byte[]>(); var sizes = new List<int>();
        foreach (int s in Sizes) { var p = ExtractPng(file, index, s); if (p != null) { pngs.Add(p); sizes.Add(s); } }
        if (pngs.Count == 0) throw new Exception("no icon at " + file + "," + index);
        WriteIco(pngs, sizes, outPath); return outPath;
    }
    // a PNG (any size) -> multi-size .ico
    public static string IcoFromPng(string png, string outPath) {
        var pngs = new List<byte[]>(); var sizes = new List<int>();
        using (var src = Image.FromFile(png)) foreach (int s in Sizes) using (var b = Fit(src, s)) { pngs.Add(ToPng(b)); sizes.Add(s); }
        WriteIco(pngs, sizes, outPath); return outPath;
    }
    // "16,24,32,..." read back from an .ico header
    public static string IcoSizes(string path) {
        var b = File.ReadAllBytes(path); int n = BitConverter.ToUInt16(b, 4); var l = new List<string>();
        for (int i = 0; i < n; i++) { int w = b[6 + 16 * i]; l.Add((w == 0 ? 256 : w).ToString()); }
        return string.Join(",", l.ToArray());
    }

    // ------------------------------------------------------------------ .lnk
    static object OpenLink(string path, bool create) { return OpenLink(path, create, 2); }
    static object OpenLink(string path, bool create, int stgm) {
        var o = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046")));
        if (!create) ((IPersistFile)o).Load(path, stgm); // 2 = STGM_READWRITE, 0 = STGM_READ
        return o;
    }
    // sets System.AppUserModel.ID (and optionally the icon) on an existing shortcut
    public static void SetLinkAppId(string path, string aumid, string iconPath, int iconIndex) {
        var o = OpenLink(path, false);
        try {
            if (!string.IsNullOrEmpty(iconPath)) ((IShellLinkW)o).SetIconLocation(iconPath, iconIndex);
            var ps = (IPropertyStore)o; Set(ps, PID_ID, aumid); int hr = ps.Commit(); if (hr < 0) Marshal.ThrowExceptionForHR(hr);
            ((IPersistFile)o).Save(path, true);
        } finally { Marshal.ReleaseComObject(o); }
    }
    public static void CreateLink(string path, string target, string args, string workDir, string desc, string iconPath, int iconIndex, string aumid) {
        var o = OpenLink(path, true);
        try {
            var l = (IShellLinkW)o; l.SetPath(target); l.SetArguments(args); l.SetWorkingDirectory(workDir); l.SetDescription(desc);
            if (!string.IsNullOrEmpty(iconPath)) l.SetIconLocation(iconPath, iconIndex);
            var ps = (IPropertyStore)o; Set(ps, PID_ID, aumid); ps.Commit();
            ((IPersistFile)o).Save(path, true);
        } finally { Marshal.ReleaseComObject(o); }
    }
    // "aumid|iconPath,index|target args"
    public static string ReadLink(string path) {
        var o = OpenLink(path, false, 0);
        try {
            var l = (IShellLinkW)o; var sb = new StringBuilder(1024); int idx;
            l.GetIconLocation(sb, sb.Capacity, out idx); string icon = sb.ToString() + "," + idx;
            var t = new StringBuilder(1024); l.GetPath(t, t.Capacity, IntPtr.Zero, 0);
            var a = new StringBuilder(2048); l.GetArguments(a, a.Capacity);
            return Get((IPropertyStore)o, PID_ID) + "|" + icon + "|" + t + " " + a;
        } finally { Marshal.ReleaseComObject(o); }
    }

    // ------------------------------------------------------------------ windows
    // visible top-level Chromium windows of msedge.exe whose title is one of `titles` (exact) or whose AUMID is `aumid`
    public static IntPtr[] FindAppWindows(string[] titles, string aumid) {
        var found = new List<IntPtr>();
        var names = new Dictionary<uint, string>();
        EnumWindows(delegate (IntPtr h, IntPtr l) {
            if (!IsWindowVisible(h)) return true;
            var c = new StringBuilder(64); GetClassName(h, c, 64);
            if (c.ToString() != "Chrome_WidgetWin_1") return true;
            uint pid; GetWindowThreadProcessId(h, out pid);
            string pn; if (!names.TryGetValue(pid, out pn)) { try { pn = Process.GetProcessById((int)pid).ProcessName; } catch { pn = ""; } names[pid] = pn; }
            if (!string.Equals(pn, "msedge", StringComparison.OrdinalIgnoreCase)) return true;
            var t = new StringBuilder(512); GetWindowText(h, t, 512); string title = t.ToString();
            bool hit = false;
            foreach (var x in titles) if (!string.IsNullOrEmpty(x) && title == x) hit = true;
            if (!hit && !string.IsNullOrEmpty(aumid)) { try { hit = WindowAppId(h) == aumid; } catch { } }
            if (hit) found.Add(h);
            return true;
        }, IntPtr.Zero);
        return found.ToArray();
    }
    static IPropertyStore WindowStore(IntPtr h) {
        var iid = typeof(IPropertyStore).GUID; IPropertyStore ps;
        int hr = SHGetPropertyStoreForWindow(h, ref iid, out ps); if (hr < 0) Marshal.ThrowExceptionForHR(hr);
        return ps;
    }
    public static string WindowAppId(IntPtr h) { var ps = WindowStore(h); try { return Get(ps, PID_ID); } finally { Marshal.ReleaseComObject(ps); } }
    // "aumid|relaunchIcon|relaunchCommand|relaunchName|bigIcon|smallIcon|title"
    public static string ReadWindow(IntPtr h) {
        var ps = WindowStore(h); string r;
        try { r = Get(ps, PID_ID) + "|" + Get(ps, PID_RelaunchIcon) + "|" + Get(ps, PID_RelaunchCommand) + "|" + Get(ps, PID_RelaunchName); }
        finally { Marshal.ReleaseComObject(ps); }
        IntPtr big, small; SendMessageTimeout(h, 0x7F, (IntPtr)1, IntPtr.Zero, 2, 2000, out big); SendMessageTimeout(h, 0x7F, (IntPtr)0, IntPtr.Zero, 2, 2000, out small);
        var t = new StringBuilder(512); GetWindowText(h, t, 512);
        return r + "|0x" + big.ToString("X") + "|0x" + small.ToString("X") + "|" + t;
    }
    // own taskbar identity: relaunch details first, ID last, one commit
    public static void ApplyWindow(IntPtr h, string aumid, string ico, string relaunchCmd, string displayName) {
        var ps = WindowStore(h);
        try {
            Set(ps, PID_RelaunchCommand, relaunchCmd);
            Set(ps, PID_RelaunchIcon, ico + ",0");
            Set(ps, PID_RelaunchName, displayName);
            Set(ps, PID_ID, aumid);
            int hr = ps.Commit(); if (hr < 0) Marshal.ThrowExceptionForHR(hr);
        } finally { Marshal.ReleaseComObject(ps); }
    }
    // WM_SETICON big + small. An HICON belongs to the process that loaded it and dies with it, so only a process that
    // stays alive while the window is open (the -Mode Window watcher) may call this. Handles are cached per ico+size.
    static readonly Dictionary<string, IntPtr> iconCache = new Dictionary<string, IntPtr>();
    static IntPtr CachedIcon(string ico, int size) {
        string k = ico.ToLowerInvariant() + "|" + size + "|" + File.GetLastWriteTimeUtc(ico).Ticks; IntPtr h;
        if (!iconCache.TryGetValue(k, out h) || h == IntPtr.Zero) { h = LoadImage(IntPtr.Zero, ico, 1, size, size, 0x10); if (h != IntPtr.Zero) iconCache[k] = h; }
        return h;
    }
    // true when it had to (re)send the icons
    public static bool SetWindowIcon(IntPtr h, string ico) {
        uint dpi = 96; try { dpi = GetDpiForWindow(h); if (dpi == 0) dpi = 96; } catch { }
        int big = (int)Math.Round(32 * dpi / 96.0), small = (int)Math.Round(16 * dpi / 96.0);
        IntPtr hb = CachedIcon(ico, big), hs = CachedIcon(ico, small), cb, cs, r;
        SendMessageTimeout(h, 0x7F, (IntPtr)1, IntPtr.Zero, 2, 2000, out cb); SendMessageTimeout(h, 0x7F, (IntPtr)0, IntPtr.Zero, 2, 2000, out cs);
        bool sent = false;
        if (hb != IntPtr.Zero && cb != hb) { SendMessageTimeout(h, 0x80, (IntPtr)1, hb, 2, 2000, out r); sent = true; }
        if (hs != IntPtr.Zero && cs != hs) { SendMessageTimeout(h, 0x80, (IntPtr)0, hs, 2, 2000, out r); sent = true; }
        return sent;
    }
    [StructLayout(LayoutKind.Sequential)] struct ICONINFO { public bool fIcon; public int x, y; public IntPtr mask, color; }
    [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr h, out ICONINFO i);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
    // is this HICON still alive? (readback check for WM_GETICON handles)
    public static bool IconValid(IntPtr h) {
        if (h == IntPtr.Zero) return false; ICONINFO i;
        if (!GetIconInfo(h, out i)) return false;
        if (i.mask != IntPtr.Zero) DeleteObject(i.mask); if (i.color != IntPtr.Zero) DeleteObject(i.color);
        return true;
    }
    public static void RefreshShell() { SHChangeNotify(0x08000000, 0x1000, IntPtr.Zero, IntPtr.Zero); }
}
