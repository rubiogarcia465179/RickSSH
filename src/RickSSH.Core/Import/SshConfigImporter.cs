using RickSSH.Core.Profiles;

namespace RickSSH.Core.Import;

/// <summary>
/// Reads ~/.ssh/config (read only) and turns each concrete Host block into a session.
/// Supports HostName, User, Port, IdentityFile, ProxyJump (to another imported host) and
/// LocalForward/RemoteForward/DynamicForward.
/// </summary>
public static class SshConfigImporter
{
    public static List<SessionProfile> Parse(string text, string? homeDir = null)
    {
        homeDir ??= Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var result = new List<SessionProfile>();
        var jumps = new Dictionary<SessionProfile, string>();
        SessionProfile? current = null;

        foreach (var raw in text.Split('\n'))
        {
            var line = raw.Trim();
            if (line.Length == 0 || line.StartsWith('#'))
            {
                continue;
            }

            var (key, value) = SplitKeyValue(line);
            if (key is null)
            {
                continue;
            }

            switch (key)
            {
                case "host":
                    current = null;
                    // Only concrete aliases; patterns like "*" or "10.0.*" are defaults, not hosts.
                    var alias = value.Split(' ', StringSplitOptions.RemoveEmptyEntries)
                        .FirstOrDefault(a => !a.Contains('*') && !a.Contains('?') && !a.StartsWith('!'));
                    if (alias is not null)
                    {
                        current = new SessionProfile { Name = alias, Host = alias };
                        result.Add(current);
                    }

                    break;
                case "match":
                    current = null;
                    break;
                case "hostname" when current is not null:
                    current.Host = value;
                    break;
                case "user" when current is not null:
                    current.Username = value;
                    break;
                case "port" when current is not null && int.TryParse(value, out var port):
                    current.Port = port;
                    break;
                case "identityfile" when current is not null:
                    current.PrivateKeyPath = ExpandHome(value.Trim('"'), homeDir);
                    current.Auth = AuthKind.PrivateKey;
                    break;
                case "proxyjump" when current is not null && value != "none":
                    jumps[current] = value.Split(',')[0].Split('@')[^1].Split(':')[0];
                    break;
                case "forwardx11" when current is not null:
                    current.X11.Enabled = value.Equals("yes", StringComparison.OrdinalIgnoreCase);
                    break;
                case "localforward" or "remoteforward" when current is not null:
                    if (ParseForward(value, key == "localforward" ? TunnelKind.Local : TunnelKind.Remote) is { } t)
                    {
                        current.Tunnels.Add(t);
                    }

                    break;
                case "dynamicforward" when current is not null:
                    var (bh, bp) = SplitHostPort(value, "127.0.0.1");
                    if (bp > 0)
                    {
                        current.Tunnels.Add(new TunnelSpec { Kind = TunnelKind.Dynamic, BindHost = bh, BindPort = bp });
                    }

                    break;
            }
        }

        foreach (var (session, jumpAlias) in jumps)
        {
            session.JumpSessionId = result.FirstOrDefault(r => r.Name == jumpAlias && r != session)?.Id;
        }

        return result;
    }

    private static (string? Key, string Value) SplitKeyValue(string line)
    {
        var i = line.IndexOfAny([' ', '\t', '=']);
        if (i <= 0)
        {
            return (null, "");
        }

        var key = line[..i].ToLowerInvariant();
        var value = line[(i + 1)..].TrimStart(' ', '\t', '=').Trim();
        return (key, value);
    }

    private static TunnelSpec? ParseForward(string value, TunnelKind kind)
    {
        var parts = value.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length != 2)
        {
            return null;
        }

        var (bindHost, bindPort) = SplitHostPort(parts[0], kind == TunnelKind.Local ? "127.0.0.1" : "localhost");
        var (destHost, destPort) = SplitHostPort(parts[1], "localhost");
        return bindPort > 0 && destPort > 0
            ? new TunnelSpec { Kind = kind, BindHost = bindHost, BindPort = bindPort, DestHost = destHost, DestPort = destPort }
            : null;
    }

    private static (string Host, int Port) SplitHostPort(string s, string defaultHost)
    {
        if (s.StartsWith('['))
        {
            var end = s.IndexOf(']');
            var host = s[1..end];
            return (host, int.TryParse(s[(end + 2)..], out var p6) ? p6 : 0);
        }

        var colon = s.LastIndexOf(':');
        if (colon < 0)
        {
            return (defaultHost, int.TryParse(s, out var p) ? p : 0);
        }

        return (s[..colon], int.TryParse(s[(colon + 1)..], out var port) ? port : 0);
    }

    private static string ExpandHome(string path, string home) =>
        path.StartsWith("~/", StringComparison.Ordinal) || path.StartsWith("~\\", StringComparison.Ordinal)
            ? Path.Combine(home, path[2..])
            : path;
}
