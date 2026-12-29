using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using Windows.ApplicationModel.Activation;
using Windows.Data.Xml.Dom;
using Windows.UI.Notifications;

namespace DshWinToast;

internal sealed class ActiveToast
{
    public string Tag { get; set; } = "";
    public string Group { get; set; } = "dshwt";
}

internal sealed class ToastHost
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string appID);

    private readonly string aumid;
    private readonly ToastNotifier notifier;
    private readonly object gate = new();
    private readonly Dictionary<string, ActiveToast> active = new();

    public ToastHost(string aumid)
    {
        this.aumid = aumid;
        // Desktop (non-packaged) processes must opt into the shortcut AUMID before
        // WinRT will hand out a toast notifier for it.
        var hr = SetCurrentProcessExplicitAppUserModelID(aumid);
        if (hr != 0) throw new COMException($"SetCurrentProcessExplicitAppUserModelID failed (0x{hr:X8})", hr);
        notifier = ToastNotificationManager.CreateToastNotifier(aumid);
    }

    public string Setting
    {
        get
        {
            try { return notifier.Setting.ToString(); }
            catch (Exception error) { return "unknown (" + error.Message + ")"; }
        }
    }

    public void Show(ShowRequest request, string id)
    {
        if (request.SuppressWhenForeground && DshWindow.IsForeground())
        {
            Program.Send(new { v = 1, type = "suppressed", id });
            return;
        }
        var document = new XmlDocument();
        document.LoadXml(ToastXml.Build(request));
        var notification = new ToastNotification(document)
        {
            Tag = Truncate(request.Tag, 16),
            Group = Truncate(string.IsNullOrEmpty(request.Group) ? "dshwt" : request.Group, 16),
        };
        if (request.ExpiresAt is long expiresAt)
        {
            notification.ExpirationTime = DateTimeOffset.FromUnixTimeMilliseconds(expiresAt);
        }
        lock (gate)
        {
            active[id] = new ActiveToast { Tag = notification.Tag, Group = notification.Group };
        }
        // .NET Framework's WinRT projection does not expose these as C# events (CS1545),
        // and reflection's EventInfo.AddEventHandler rejects WinRT events. Go through the
        // projection's own add/remove accessors with WindowsRuntimeMarshal instead.
        var activatedHandler = new Windows.Foundation.TypedEventHandler<ToastNotification, object>(
            (_, args) => OnActivated(id, args));
        var dismissedHandler = new Windows.Foundation.TypedEventHandler<ToastNotification, ToastDismissedEventArgs>(
            (_, args) => OnDismissed(id, args));
        AddWinRtEvent(notification, "add_Activated", "remove_Activated", activatedHandler);
        AddWinRtEvent(notification, "add_Dismissed", "remove_Dismissed", dismissedHandler);
        try
        {
            notifier.Show(notification);
        }
        catch (Exception error)
        {
            ActiveToast? failed;
            lock (gate) { active.TryGetValue(id, out failed); active.Remove(id); }
            if (failed is not null) RemoveHistory(failed);
            Program.Send(new { v = 1, type = "error", id, code = "show-failed", message = error.Message });
            return;
        }
        Program.Send(new { v = 1, type = "shown", id });
    }

    private static void AddWinRtEvent<T>(ToastNotification notification, string addName, string removeName, T handler)
        where T : class
    {
        var add = typeof(ToastNotification).GetMethod(addName) ?? throw new MissingMethodException("ToastNotification", addName);
        var remove = typeof(ToastNotification).GetMethod(removeName) ?? throw new MissingMethodException("ToastNotification", removeName);
        WindowsRuntimeMarshal.AddEventHandler(
            h => (EventRegistrationToken)add.Invoke(notification, new object[] { h }),
            token => remove.Invoke(notification, new object[] { token }),
            handler);
    }

    private void OnActivated(string id, object args)
    {
        ActiveToast? entry;
        lock (gate)
        {
            if (!active.TryGetValue(id, out entry)) return;
            active.Remove(id);
        }
        RemoveHistory(entry);
        var action = "default";
        string? input = null;
        if (args is ToastActivatedEventArgs toastArgs)
        {
            action = ToastXml.ParseAction(toastArgs.Arguments);
            if (action == "reply" && toastArgs.UserInput is not null)
            {
                try
                {
                    if (toastArgs.UserInput is not null && toastArgs.UserInput.ContainsKey("reply"))
                    {
                        input = toastArgs.UserInput["reply"] as string;
                    }
                }
                catch (Exception error)
                {
                    Console.Error.WriteLine($"dsh-win-toast helper: could not read input: {error}");
                }
            }
        }
        if (input is not null)
        {
            Program.Send(new { v = 1, type = "activated", id, action, input });
        }
        else
        {
            Program.Send(new { v = 1, type = "activated", id, action });
        }
        if (action == "default")
        {
            try
            {
                if (!DshWindow.Activate())
                {
                    Console.Error.WriteLine("dsh-win-toast helper: no DeepSeek Harness window found to activate");
                }
            }
            catch (Exception error)
            {
                Console.Error.WriteLine($"dsh-win-toast helper: could not activate DeepSeek Harness: {error.Message}");
            }
        }
    }

    private void OnDismissed(string id, object args)
    {
        ActiveToast? entry;
        lock (gate)
        {
            if (!active.TryGetValue(id, out entry)) return;
            active.Remove(id);
        }
        RemoveHistory(entry);
        var reason = "userCanceled";
        if (args is ToastDismissedEventArgs dismissed)
        {
            reason = dismissed.Reason switch
            {
                ToastDismissalReason.TimedOut => "timedOut",
                ToastDismissalReason.ApplicationHidden => "appHidden",
                ToastDismissalReason.UserCanceled => "userCanceled",
                _ => dismissed.Reason.ToString(),
            };
        }
        Program.Send(new { v = 1, type = "dismissed", id, reason });
    }

    public void Remove(string id)
    {
        ActiveToast? entry;
        lock (gate)
        {
            if (!active.TryGetValue(id, out entry)) return;
            active.Remove(id);
        }
        RemoveHistory(entry);
    }

    public void ClearAll()
    {
        List<ActiveToast> entries;
        lock (gate)
        {
            entries = active.Values.ToList();
            active.Clear();
        }
        foreach (var entry in entries) RemoveHistory(entry);
    }

    private static void RemoveHistory(ActiveToast entry)
    {
        try
        {
            if (!string.IsNullOrEmpty(entry.Tag))
            {
                ToastNotificationManager.History.Remove(entry.Tag, entry.Group);
            }
        }
        catch (Exception error)
        {
            // 0x80070490 (element not found) is expected after the user activated the toast.
            if (error.HResult != unchecked((int)0x80070490))
            {
                Console.Error.WriteLine($"dsh-win-toast helper: could not remove toast: {error.Message}");
            }
        }
    }

    private static string Truncate(string value, int length)
    {
        if (string.IsNullOrEmpty(value)) return "";
        return value.Length <= length ? value : value.Substring(0, length);
    }
}
