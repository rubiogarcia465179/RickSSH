using System.Text.RegularExpressions;

namespace RickSSH.Core.Profiles;

/// <summary>
/// Quick connect: what you would type after <c>ssh</c>. Accepts <c>host</c>, <c>user@host</c>,
/// <c>user@host:2222</c>, <c>[2001:db8::1]:22</c>, and a pasted <c>ssh -p 2222 user@host</c>.
/// </summary>
public static partial class QuickTarget
{
    public static (string? User, string Host, int Port)? Parse(string? text)
    {
        var parts = (text ?? "").Trim().Split((char[])[' ', '\t'], StringSplitOptions.RemoveEmptyEntries).ToList();
        if (parts.Count > 0 && parts[0] == "ssh")
        {
            parts.RemoveAt(0);
        }

        int? port = null;
        string? user = null;
        string? target = null;
        for (var i = 0; i < parts.Count; i++)
        {
            if (parts[i] == "-p" && i + 1 < parts.Count && int.TryParse(parts[i + 1], out var p))
            {
                port = p;
                i++;
            }
            else if (parts[i] == "-l" && i + 1 < parts.Count)
            {
                user = parts[++i];
            }
            else if (parts[i].StartsWith('-') || target is not null)
            {
                return null; // other ssh options, or a command: not a plain target
            }
            else
            {
                target = parts[i];
            }
        }

        if (target is null)
        {
            return null;
        }

        var m = Target().Match(target);
        if (!m.Success)
        {
            return null;
        }

        if (m.Groups["user"].Success)
        {
            user = m.Groups["user"].Value;
        }

        if (m.Groups["port"].Success)
        {
            port = int.Parse(m.Groups["port"].Value);
        }

        var host = m.Groups["v6"].Success ? m.Groups["v6"].Value : m.Groups["host"].Value;
        port ??= 22;
        return port is < 1 or > 65535 ? null : (user, host, port.Value);
    }

    [GeneratedRegex(@"^(?:(?<user>[^@\s:]+)@)?(?:\[(?<v6>[0-9A-Fa-f:.%\w]+)\]|(?<host>[A-Za-z0-9](?:[A-Za-z0-9.\-]*[A-Za-z0-9])?))(?::(?<port>\d{1,5}))?$")]
    private static partial Regex Target();
}
