// Built by Hari - MIT License
// Event-driven foreground watcher for Game Mode detection. Compiled ONCE (see ../fgwatch.js), then it just sits in a message loop:
// no polling, no timer. A line of JSON is printed only when the answer changes:
//   {"name":"game.exe","fullscreen":true,"quns":3}
// Hooks: EVENT_SYSTEM_FOREGROUND (the front window changed), EVENT_SYSTEM_MINIMIZESTART/END and EVENT_OBJECT_LOCATIONCHANGE for the foreground
// window only (a borderless game going fullscreen). "fullscreen" = the window covers its whole monitor, or SHQueryUserNotificationState says
// QUNS_BUSY (2) / QUNS_RUNNING_D3D_FULL_SCREEN (3). Reads window geometry and process names only; changes nothing.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

static class FgWatch
{
    delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct MI { public int cb; public RECT m; public RECT w; public int f; }
    [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr h; public uint m; public IntPtr w; public IntPtr l; public uint t; public int x, y; }

    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc cb, uint pid, uint tid, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, int flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MI i);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr h, uint min, uint max);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG m);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG m);
    [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);

    static string last = "";
    static WinEventProc keep;   // the delegate must stay referenced

    static void Report()
    {
        IntPtr h = GetForegroundWindow();
        string name = ""; bool cover = false;
        if (h != IntPtr.Zero)
        {
            int pid; GetWindowThreadProcessId(h, out pid);
            try { name = Process.GetProcessById(pid).ProcessName + ".exe"; } catch { }
            RECT r; IntPtr mon = MonitorFromWindow(h, 2);
            MI mi = new MI(); mi.cb = Marshal.SizeOf(typeof(MI));
            if (GetWindowRect(h, out r) && GetMonitorInfo(mon, ref mi))
                cover = r.L <= mi.m.L && r.T <= mi.m.T && r.R >= mi.m.R && r.B >= mi.m.B;
        }
        int q = 0; try { SHQueryUserNotificationState(out q); } catch { }
        bool full = cover || q == 2 || q == 3;
        string line = "{\"name\":\"" + name.Replace("\\", "\\\\").Replace("\"", "") + "\",\"fullscreen\":" + (full ? "true" : "false") + ",\"quns\":" + q + "}";
        if (line != last) { last = line; Console.Out.WriteLine(line); Console.Out.Flush(); }
    }

    static void OnEvent(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time)
    {
        if (ev == 0x800B && (idObject != 0 || hwnd != GetForegroundWindow())) return;   // location change: only the foreground window itself
        Report();
    }

    static void Main()
    {
        keep = OnEvent;
        // 0x0003 FOREGROUND, 0x0016/0x0017 MINIMIZESTART/END, 0x800B LOCATIONCHANGE; WINEVENT_OUTOFCONTEXT = 0
        SetWinEventHook(0x0003, 0x0003, IntPtr.Zero, keep, 0, 0, 0);
        SetWinEventHook(0x0016, 0x0017, IntPtr.Zero, keep, 0, 0, 0);
        SetWinEventHook(0x800B, 0x800B, IntPtr.Zero, keep, 0, 0, 0);
        Report();   // the answer right now
        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { TranslateMessage(ref msg); DispatchMessage(ref msg); }
    }
}
