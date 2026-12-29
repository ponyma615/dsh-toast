using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace DshWinToast;

/// <summary>
/// Brings the running DeepSeek Harness main window to the foreground when the user clicks
/// a toast body (the toast AUMID belongs to this helper, not to the DSH executable).
/// </summary>
internal static class DshWindow
{
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern bool ShowWindowAsync(IntPtr hWnd, int command);
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    public static bool Activate()
    {
        HashSet<uint> pids = new HashSet<uint>();
        try
        {
            foreach (var process in Process.GetProcesses())
            {
                try
                {
                    var name = process.ProcessName;
                    if (name.IndexOf("DeepSeek", StringComparison.OrdinalIgnoreCase) >= 0
                        || name.Equals("dsh", StringComparison.OrdinalIgnoreCase))
                    {
                        pids.Add((uint)process.Id);
                    }
                }
                catch { }
            }
        }
        catch { }
        if (pids.Count == 0) return false;

        List<IntPtr> candidates = new List<IntPtr>();
        EnumWindows((handle, _) =>
        {
            uint pid;
            GetWindowThreadProcessId(handle, out pid);
            if (!pids.Contains(pid)) return true;
            if (GetWindowTextLength(handle) <= 0) return true;
            candidates.Add(handle);
            return true;
        }, IntPtr.Zero);
        if (candidates.Count == 0) return false;

        IntPtr best = IntPtr.Zero;
        long bestScore = long.MinValue;
        foreach (var handle in candidates)
        {
            RECT rect;
            GetWindowRect(handle, out rect);
            var area = (long)Math.Max(0, rect.Right - rect.Left) * Math.Max(0, rect.Bottom - rect.Top);
            var score = (IsWindowVisible(handle) ? 1_000_000_000L : 0L) + area;
            if (score > bestScore) { bestScore = score; best = handle; }
        }
        if (best == IntPtr.Zero) return false;

        // SW_RESTORE for a minimized window, SW_SHOW for a window hidden to the tray.
        ShowWindowAsync(best, IsIconic(best) ? 9 : 5);
        var foreground = GetForegroundWindow();
        uint foregroundPid;
        var foregroundThread = GetWindowThreadProcessId(foreground, out foregroundPid);
        var currentThread = GetCurrentThreadId();
        var attached = foregroundThread != 0 && foregroundThread != currentThread
            && AttachThreadInput(currentThread, foregroundThread, true);
        try
        {
            BringWindowToTop(best);
            SetForegroundWindow(best);
        }
        finally
        {
            if (attached) AttachThreadInput(currentThread, foregroundThread, false);
        }
        return true;
    }

    /// <summary>
    /// Whether the current foreground window belongs to DeepSeek Harness (the Desktop app
    /// process family, or any window titled "DeepSeek Harness" such as the web UI in a browser).
    /// </summary>
    public static bool IsForeground()
    {
        try
        {
            var foreground = GetForegroundWindow();
            if (foreground == IntPtr.Zero) return false;

            uint pid;
            GetWindowThreadProcessId(foreground, out pid);
            if (pid != 0)
            {
                try
                {
                    using (var process = Process.GetProcessById((int)pid))
                    {
                        var name = process.ProcessName;
                        if (name.IndexOf("DeepSeek", StringComparison.OrdinalIgnoreCase) >= 0
                            || name.Equals("dsh", StringComparison.OrdinalIgnoreCase))
                        {
                            return true;
                        }
                    }
                }
                catch { }
            }

            var length = GetWindowTextLength(foreground);
            if (length > 0)
            {
                var title = new StringBuilder(length + 1);
                GetWindowText(foreground, title, title.Capacity);
                if (title.ToString().IndexOf("DeepSeek Harness", StringComparison.OrdinalIgnoreCase) >= 0) return true;
            }
        }
        catch { }
        return false;
    }
}
