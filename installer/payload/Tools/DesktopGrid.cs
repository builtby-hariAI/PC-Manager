using System;
using System.Runtime.InteropServices;

// Reads / changes the desktop's live folder flags (Align icons to grid = FWF_SNAPTOGRID 0x4,
// Auto arrange = FWF_AUTOARRANGE 0x1) without restarting Explorer. Also refreshes the desktop view.
public static class DesktopGrid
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
    [ComImport, Guid("1af3a467-214f-4298-908e-06b03e0b39f9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFolderView2 {
        // IFolderView
        void GetCurrentViewMode(out uint m); void SetCurrentViewMode(uint m);
        void GetFolder(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        void Item(int i, out IntPtr pidl); void ItemCount(uint flags, out int c);
        void Items(uint flags, ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        void GetSelectionMarkedItem(out int i); void GetFocusedItem(out int i);
        void GetItemPosition(IntPtr pidl, out POINT pt); void GetSpacing(out POINT pt); void GetDefaultSpacing(out POINT pt);
        [PreserveSig] int GetAutoArrange(); void SelectItem(int i, uint f);
        void SelectAndPositionItems(uint cidl, IntPtr apidl, IntPtr apt, uint flags);
        // IFolderView2
        void SetGroupBy(IntPtr key, bool asc); void GetGroupBy(IntPtr key, out bool asc);
        void SetViewProperty(IntPtr pidl, IntPtr key, IntPtr pv); void GetViewProperty(IntPtr pidl, IntPtr key, IntPtr pv);
        void SetTileViewProperties(IntPtr pidl, [MarshalAs(UnmanagedType.LPWStr)] string s);
        void SetExtendedTileViewProperties(IntPtr pidl, [MarshalAs(UnmanagedType.LPWStr)] string s);
        void SetText(int t, [MarshalAs(UnmanagedType.LPWStr)] string s);
        void SetCurrentFolderFlags(uint mask, uint flags); void GetCurrentFolderFlags(out uint flags);
    }

    static IFolderView2 GetView()
    {
        var t = Type.GetTypeFromCLSID(new Guid("9BA05972-F6A8-11CF-A442-00A0C90A8F39"));
        var sw = (IShellWindows)Activator.CreateInstance(t);
        object loc = null, root = null; int hwnd;
        object disp = sw.FindWindowSW(ref loc, ref root, 8 /*SWC_DESKTOP*/, out hwnd, 1 /*SWFO_NEEDDISPATCH*/);
        var sp = (IServiceProvider)disp;
        Guid sid = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837");
        Guid iid = typeof(IShellBrowser).GUID; object o;
        sp.QueryService(ref sid, ref iid, out o);
        object view; ((IShellBrowser)o).QueryActiveShellView(out view);
        return (IFolderView2)view;
    }

    public static uint GetFlags() { uint f; GetView().GetCurrentFolderFlags(out f); return f; }
    public static uint SetSnapToGrid(bool on) { var v = GetView(); v.SetCurrentFolderFlags(0x4, on ? 0x4u : 0u); uint f; v.GetCurrentFolderFlags(out f); return f; }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern void SHChangeNotify(int e, uint f, string a, IntPtr b);
    // SHCNE_UPDATEDIR on the desktop folder: drops stale items (e.g. after a rename), keeps positions
    public static void Refresh(string desktopPath) { SHChangeNotify(0x00001000, 0x0005 /*SHCNF_PATHW*/, desktopPath, IntPtr.Zero); }
}
