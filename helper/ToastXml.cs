using System;
using System.Security;
using System.Text;

namespace DshWinToast;

internal static class ToastXml
{
    public static string Build(ShowRequest request)
    {
        var xml = new StringBuilder();
        xml.Append("<toast launch=\"action=default\" activationType=\"foreground\">");
        xml.Append("<visual><binding template=\"ToastGeneric\">");
        xml.Append("<text>").Append(Text(request.Title)).Append("</text>");
        xml.Append("<text>").Append(Text(request.Body)).Append("</text>");
        xml.Append("</binding></visual>");

        var hasButtons = request.Buttons is { Count: > 0 };
        if (request.Input is not null || hasButtons)
        {
            xml.Append("<actions>");
            if (request.Input is not null)
            {
                xml.Append("<input type=\"text\" id=\"").Append(Attr(request.Input.Id))
                    .Append("\" placeHolderContent=\"").Append(Attr(request.Input.Placeholder))
                    .Append("\" />");
            }
            if (hasButtons)
            {
                foreach (var button in request.Buttons!)
                {
                    xml.Append("<action content=\"").Append(Attr(button.Label))
                        .Append("\" arguments=\"action=").Append(Attr(button.Id))
                        .Append("\" activationType=\"foreground\"");
                    if (!string.IsNullOrEmpty(button.InputId))
                    {
                        xml.Append(" hint-inputId=\"").Append(Attr(button.InputId)).Append("\"");
                    }
                    xml.Append(" />");
                }
            }
            xml.Append("</actions>");
        }

        xml.Append("<audio silent=\"true\" />");
        xml.Append("</toast>");
        return xml.ToString();
    }

    public static string ParseAction(string? arguments)
    {
        if (string.IsNullOrEmpty(arguments)) return "default";
        foreach (var part in arguments.Split(new[] { '&' }, StringSplitOptions.RemoveEmptyEntries))
        {
            var pair = part.Split(new[] { '=' }, 2);
            if (pair.Length == 2 && pair[0] == "action")
            {
                return Uri.UnescapeDataString(pair[1]);
            }
        }
        return "default";
    }

    private static string Text(string? value)
    {
        if (string.IsNullOrEmpty(value)) return "";
        var builder = new StringBuilder(value.Length);
        for (var i = 0; i < value.Length; i++)
        {
            var ch = value[i];
            if (char.IsHighSurrogate(ch))
            {
                // Keep a valid surrogate pair; drop a lone high surrogate so the XML stays well-formed.
                if (i + 1 < value.Length && char.IsLowSurrogate(value[i + 1]))
                {
                    builder.Append(ch).Append(value[i + 1]);
                    i++;
                }
                continue;
            }
            if (char.IsLowSurrogate(ch)) continue;
            // XML 1.0 forbids most C0 controls. Keep tab and line feed.
            if (ch < 0x20 && ch != '\t' && ch != '\n') continue;
            builder.Append(ch);
        }
        return SecurityElement.Escape(builder.ToString()) ?? "";
    }

    private static string Attr(string? value) => Text(value).Replace("\"", "&quot;");
}
