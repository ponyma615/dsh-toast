using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

namespace DshWinToast;

internal static class Program
{
    private static readonly object OutputLock = new();
    private static readonly JavaScriptSerializer Serializer = new();

    internal static void Send(object message)
    {
        var json = Serializer.Serialize(message);
        lock (OutputLock)
        {
            Console.Out.WriteLine(json);
            Console.Out.Flush();
        }
    }

    private static int Main(string[] args)
    {
        // Launched from the Start Menu shortcut (or an orphaned toast) rather than by the Host:
        // there is no redirected stdin and the helper has nothing to do. Exit without a window.
        if (!Console.IsInputRedirected) return 0;
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true });
        Console.SetError(new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true });
        // Do not use Console.In: its default encoding follows the console code page, while the
        // Host always writes UTF-8 JSON. Decode stdin explicitly as UTF-8.
        var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false), false, 4096);

        var aumid = AppRegistration.DefaultAumid;
        for (var i = 0; i + 1 < args.Length; i++)
        {
            if (args[i] == "--aumid") aumid = args[i + 1];
        }

        try
        {
            AppRegistration.EnsureRegistered(aumid, ProcessPath());
            var host = new ToastHost(aumid);
            Send(new { v = 1, type = "ready", pid = System.Diagnostics.Process.GetCurrentProcess().Id, aumid, setting = host.Setting });
            string? line;
            while ((line = input.ReadLine()) is not null)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                try
                {
                    Handle(host, line);
                }
                catch (Exception error)
                {
                    Console.Error.WriteLine($"dsh-win-toast helper: {error}");
                    Send(new { v = 1, type = "error", code = "bad-message", message = error.Message });
                }
            }
            host.ClearAll();
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine($"dsh-win-toast helper fatal: {error}");
            Send(new { v = 1, type = "error", code = "fatal", message = error.Message });
            return 1;
        }
    }

    private static void Handle(ToastHost host, string line)
    {
        var root = Serializer.Deserialize<Dictionary<string, object>>(line);
        if (root is null) return;
        var type = Str(root, "type");
        switch (type)
        {
            case "show":
            {
                var id = Str(root, "id");
                if (string.IsNullOrWhiteSpace(id)) throw new ArgumentException("show requires a non-empty id");
                if (!root.TryGetValue("toast", out var toastValue) || !(toastValue is Dictionary<string, object> toast))
                    throw new ArgumentException("show requires toast");
                var request = ReadShow(toast);
                host.Show(request, id);
                break;
            }
            case "remove":
            {
                var id = Str(root, "id");
                if (!string.IsNullOrWhiteSpace(id)) host.Remove(id);
                break;
            }
            case "clear":
                host.ClearAll();
                break;
            default:
                Console.Error.WriteLine($"dsh-win-toast helper: unknown message type {type}");
                break;
        }
    }

    private static ShowRequest ReadShow(Dictionary<string, object> toast)
    {
        var request = new ShowRequest
        {
            Kind = Str(toast, "kind") ?? "notice",
            Tag = Str(toast, "tag") ?? "",
            Group = Str(toast, "group") ?? "dshwt",
            Title = Str(toast, "title") ?? "",
            Body = Str(toast, "body") ?? "",
        };
        if (toast.TryGetValue("input", out var inputValue) && inputValue is Dictionary<string, object> input)
        {
            request.Input = new InputSpec
            {
                Id = Str(input, "id") ?? "reply",
                Placeholder = Str(input, "placeholder") ?? "",
            };
        }
        if (toast.TryGetValue("buttons", out var buttonsValue) && buttonsValue is IEnumerable buttons and not string)
        {
            request.Buttons = new List<ButtonSpec>();
            foreach (var item in buttons)
            {
                if (item is Dictionary<string, object> button)
                {
                    request.Buttons.Add(new ButtonSpec
                    {
                        Id = Str(button, "id") ?? "",
                        Label = Str(button, "label") ?? "",
                        InputId = Str(button, "inputId"),
                    });
                }
            }
        }
        if (toast.TryGetValue("expiresAt", out var expiresValue) && expiresValue is not null)
        {
            try { request.ExpiresAt = Convert.ToInt64(expiresValue); } catch { }
        }
        if (toast.TryGetValue("suppressWhenForeground", out var suppressValue) && suppressValue is bool suppress)
        {
            request.SuppressWhenForeground = suppress;
        }
        return request;
    }

    private static string? Str(Dictionary<string, object> map, string key)
        => map.TryGetValue(key, out var value) ? value as string : null;

    private static string ProcessPath()
    {
        var path = System.Reflection.Assembly.GetExecutingAssembly().Location;
        if (!string.IsNullOrEmpty(path)) return path;
        return System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName;
    }
}

internal sealed class ShowRequest
{
    public string Kind { get; set; } = "notice";
    public string Tag { get; set; } = "";
    public string Group { get; set; } = "dshwt";
    public string Title { get; set; } = "";
    public string Body { get; set; } = "";
    public InputSpec? Input { get; set; }
    public List<ButtonSpec>? Buttons { get; set; }
    public long? ExpiresAt { get; set; }
    public bool SuppressWhenForeground { get; set; }
}

internal sealed class InputSpec
{
    public string Id { get; set; } = "reply";
    public string Placeholder { get; set; } = "";
}

internal sealed class ButtonSpec
{
    public string Id { get; set; } = "";
    public string Label { get; set; } = "";
    public string? InputId { get; set; }
}
