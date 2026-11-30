using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class DesktopIcons
{
    [ComImport, Guid("85CB6900-4D95-11CF-960C-0080C7F4EE85"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    interface IShellWindows {
        int Count { get; }
        [return: MarshalAs(UnmanagedType.IDispatch)] object Item(object index);
        [return: MarshalAs(UnmanagedType.IUnknown)] object _NewEnum();
        void Register([MarshalAs(UnmanagedType.IDispatch)] object pid, int hwnd, int swClass, out int cookie);
        void RegisterPending(int threadId, ref object loc, ref object root, int swClass, out int cookie);
        void Revoke(int cookie);
        void OnNavigate(int cookie, ref object loc);
        void OnActivated(int cookie, bool active);
        [return: MarshalAs(UnmanagedType.IDispatch)] object FindWindowSW(ref object loc, ref object root, int swClass, out int hwnd, int swfwOptions);
        void OnCreated(int cookie, [MarshalAs(UnmanagedType.IUnknown)] object punk);
        bool ProcessAttachDetach(bool attach);
    }

    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IServiceProvider { [PreserveSig] int QueryService(ref Guid sid, ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object o); }

    [ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellBrowser {
        void GetWindow(out IntPtr h); void ContextSensitiveHelp(bool f);
        void InsertMenusSB(IntPtr a, IntPtr b); void SetMenuSB(IntPtr a, IntPtr b, IntPtr c); void RemoveMenusSB(IntPtr a);
        void SetStatusTextSB(IntPtr a); void EnableModelessSB(bool a); void TranslateAcceleratorSB(IntPtr a, short b);
        void BrowseObject(IntPtr a, uint b); void GetViewStateStream(uint a, out IntPtr b); void GetControlWindow(uint a, out IntPtr b);
        void SendControlMsg(uint a, uint b, IntPtr c, IntPtr d, out IntPtr e);
        void QueryActiveShellView([MarshalAs(UnmanagedType.IUnknown)] out object v);
    }

    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }

    [ComImport, Guid("cde725b0-ccc9-4519-917e-325d72fab4ce"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFolderView {
        void GetCurrentViewMode(out uint m); void SetCurrentViewMode(uint m);
        void GetFolder(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        void Item(int i, out IntPtr pidl); void ItemCount(uint flags, out int c);
        void Items(uint flags, ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        void GetSelectionMarkedItem(out int i); void GetFocusedItem(out int i);
        void GetItemPosition(IntPtr pidl, out POINT pt); void GetSpacing(out POINT pt); void GetDefaultSpacing(out POINT pt);
        [PreserveSig] int GetAutoArrange(); void SelectItem(int i, uint f);
        void SelectAndPositionItems(uint cidl, [MarshalAs(UnmanagedType.LPArray)] IntPtr[] apidl, [MarshalAs(UnmanagedType.LPArray)] POINT[] apt, uint flags);
    }

    [ComImport, Guid("000214E6-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellFolder {
        void ParseDisplayName(IntPtr h, IntPtr b, [MarshalAs(UnmanagedType.LPWStr)] string n, out uint e, out IntPtr p, ref uint a);
        void EnumObjects(IntPtr h, uint f, out IntPtr e); void BindToObject(IntPtr p, IntPtr b, ref Guid r, out IntPtr o);
        void BindToStorage(IntPtr p, IntPtr b, ref Guid r, out IntPtr o); [PreserveSig] int CompareIDs(IntPtr l, IntPtr a, IntPtr b);
        void CreateViewObject(IntPtr h, ref Guid r, out IntPtr o); void GetAttributesOf(uint c, IntPtr a, ref uint f);
        void GetUIObjectOf(IntPtr h, uint c, IntPtr a, ref Guid r, IntPtr x, out IntPtr o);
        void GetDisplayNameOf(IntPtr pidl, uint flags, IntPtr strret);
    }

    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] static extern int StrRetToBuf(IntPtr pstr, IntPtr pidl, System.Text.StringBuilder buf, int cch);

    static IFolderView GetView()
    {
        var t = Type.GetTypeFromCLSID(new Guid("9BA05972-F6A8-11CF-A442-00A0C90A8F39"));
        var sw = (IShellWindows)Activator.CreateInstance(t);
        object loc = new VariantWrapper(null), root = new VariantWrapper(null); int hwnd;
        loc = null; root = null;
        object disp = sw.FindWindowSW(ref loc, ref root, 8 /*SWC_DESKTOP*/, out hwnd, 1 /*SWFO_NEEDDISPATCH*/);
        var sp = (IServiceProvider)disp;
        Guid sid = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837"); // SID_STopLevelBrowser
        Guid iid = typeof(IShellBrowser).GUID; object o;
        sp.QueryService(ref sid, ref iid, out o);
        object view; ((IShellBrowser)o).QueryActiveShellView(out view);
        return (IFolderView)view;
    }
    static System.Reflection.ParameterModifier MakeMod() { var m = new System.Reflection.ParameterModifier(5); m[3] = true; return m; }

    static string Name(IShellFolder f, IntPtr pidl)
    {
        IntPtr s = Marshal.AllocCoTaskMem(1024);
        try { f.GetDisplayNameOf(pidl, 0 /*SHGDN_NORMAL*/, s); var b = new System.Text.StringBuilder(512); StrRetToBuf(s, pidl, b, 512); return b.ToString(); }
        finally { Marshal.FreeCoTaskMem(s); }
    }

    public static string List()
    {
        var fv = GetView(); Guid sfid = typeof(IShellFolder).GUID; object fo; fv.GetFolder(ref sfid, out fo); var f = (IShellFolder)fo;
        int n; fv.ItemCount(2 /*SVGIO_ALLVIEW*/, out n); POINT sp; fv.GetSpacing(out sp);
        var sb = new System.Text.StringBuilder();
        sb.AppendLine("spacing " + sp.X + "x" + sp.Y + " autoArrange=" + (fv.GetAutoArrange() == 0));
        for (int i = 0; i < n; i++) { IntPtr p; fv.Item(i, out p); POINT pt; fv.GetItemPosition(p, out pt); sb.AppendLine(pt.X + "\t" + pt.Y + "\t" + Name(f, p)); }
        return sb.ToString();
    }

    // names: item display names in order; xs/ys: target positions
    public static string Place(string[] names, int[] xs, int[] ys)
    {
        var fv = GetView(); Guid sfid = typeof(IShellFolder).GUID; object fo; fv.GetFolder(ref sfid, out fo); var f = (IShellFolder)fo;
        int n; fv.ItemCount(2, out n);
        var map = new Dictionary<string, IntPtr>(StringComparer.OrdinalIgnoreCase);
        for (int i = 0; i < n; i++) { IntPtr p; fv.Item(i, out p); map[Name(f, p)] = p; }
        var pidls = new List<IntPtr>(); var pts = new List<POINT>(); var missing = new List<string>();
        for (int i = 0; i < names.Length; i++) {
            IntPtr p; if (!map.TryGetValue(names[i], out p)) { missing.Add(names[i]); continue; }
            pidls.Add(p); pts.Add(new POINT { X = xs[i], Y = ys[i] });
        }
        fv.SelectAndPositionItems((uint)pidls.Count, pidls.ToArray(), pts.ToArray(), 0x80 /*SVSI_POSITIONITEM*/);
        return "placed " + pidls.Count + (missing.Count > 0 ? "; missing: " + string.Join(", ", missing) : "");
    }
}
