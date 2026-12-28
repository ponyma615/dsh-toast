using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace DshWinToast;

/// <summary>
/// Registers a per-user AppUserModelID for this helper: a Start Menu shortcut carrying
/// System.AppUserModel.ID plus the AppUserModelId registry values that make WinRT toast
/// notifications available to an unpackaged desktop process.
/// </summary>
internal static class AppRegistration
{
    public const string DefaultAumid = "Local.DshWinToast";
    public const string DisplayName = "DeepSeek Harness";

    public static void EnsureRegistered(string aumid, string exePath)
    {
        var exeDir = Path.GetDirectoryName(exePath) ?? "";
        var runtimeDir = Path.GetDirectoryName(exeDir) ?? exeDir;
        var iconPath = Path.Combine(runtimeDir, "icon.png");
        if (!File.Exists(iconPath))
        {
            iconPath = Path.Combine(Path.GetDirectoryName(runtimeDir) ?? runtimeDir, "icon.png");
        }
        var startMenu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Microsoft\Windows\Start Menu\Programs");
        var shortcutPath = Path.Combine(startMenu, "DeepSeek Harness Toast.lnk");
        try
        {
            Directory.CreateDirectory(startMenu);
            CreateOrUpdateShortcut(shortcutPath, exePath, exeDir, iconPath, aumid);
        }
        catch (Exception error)
        {
            Console.Error.WriteLine($"dsh-win-toast helper: shortcut registration failed: {error.Message}");
        }
        try
        {
            using (var key = Registry.CurrentUser.CreateSubKey(@"Software\Classes\AppUserModelId\" + aumid))
            {
                key.SetValue("DisplayName", DisplayName, RegistryValueKind.String);
                if (File.Exists(iconPath)) key.SetValue("IconUri", iconPath, RegistryValueKind.String);
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine($"dsh-win-toast helper: AUMID registration failed: {error.Message}");
        }
        try { SHChangeNotify(0x08000000, 0x1000, IntPtr.Zero, IntPtr.Zero); } catch { }
    }

    private static void CreateOrUpdateShortcut(string shortcutPath, string exePath, string workingDirectory, string iconPath, string aumid)
    {
        var link = (IShellLinkW)new ShellLink();
        try
        {
            link.SetPath(exePath);
            link.SetWorkingDirectory(workingDirectory);
            link.SetDescription("DeepSeek Harness native toast notifications");
            link.SetArguments("");
            if (File.Exists(iconPath)) link.SetIconLocation(iconPath, 0);

            var store = (IPropertyStore)link;
            var key = new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
            var value = new PropVariant { vt = 31, pointer = Marshal.StringToCoTaskMemUni(aumid) };
            try
            {
                store.SetValue(ref key, ref value);
                store.Commit();
                ((IPersistFile)link).Save(shortcutPath, true);
            }
            finally
            {
                Marshal.FreeCoTaskMem(value.pointer);
            }
        }
        finally
        {
            Marshal.ReleaseComObject(link);
        }
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern void SHChangeNotify(uint wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

    [ComImport]
    [Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink { }

    [ComImport]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    [Guid("000214F9-0000-0000-C000-000000000046")]
    private interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszFile, int cchMaxPath, IntPtr pfd, int fFlags);
        void GetIDList(out IntPtr ppidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszName, int cchMaxName);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszDir, int cchMaxPath);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszArgs, int cchMaxPath);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
        void GetHotkey(out short pwHotkey);
        void SetHotkey(short wHotkey);
        void GetShowCmd(out int piShowCmd);
        void SetShowCmd(int iShowCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszIconPath, int cchIconPath, out int piIcon);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, int dwReserved);
        void Resolve(IntPtr hwnd, int fFlags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
    }

    [ComImport]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    [Guid("0000010b-0000-0000-C000-000000000046")]
    private interface IPersistFile
    {
        void GetClassID(out Guid pClassID);
        [PreserveSig] int IsDirty();
        void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
        void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, [MarshalAs(UnmanagedType.Bool)] bool fRemember);
        void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
        void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropertyKey
    {
        public Guid fmtid;
        public uint pid;
    }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct PropVariant
    {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pointer;
    }

    [ComImport]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    [Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    private interface IPropertyStore
    {
        void GetCount(out uint cProps);
        void GetAt(uint iProp, out PropertyKey pkey);
        void GetValue(ref PropertyKey key, out PropVariant pv);
        void SetValue(ref PropertyKey key, ref PropVariant pv);
        void Commit();
    }
}
