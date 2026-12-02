using System.Net;
using Renci.SshNet;
using RickSSH.Core.Profiles;

namespace RickSSH.Core.Forwarding;

public sealed record TunnelStatus(TunnelSpec Spec, bool Running, string? Error, int BoundPort);

/// <summary>
/// Local (-L), remote (-R) and dynamic SOCKS (-D) forwarding, all implemented by SSH.NET's
/// ForwardedPort classes. Listeners bind to loopback by default.
/// </summary>
public sealed class TunnelManager
{
    private readonly SshClient _client;
    private readonly object _gate = new();
    private readonly Dictionary<string, (TunnelSpec Spec, ForwardedPort Port, string? Error)> _active = new();

    public TunnelManager(SshClient client) => _client = client;

    public TunnelStatus Start(TunnelSpec spec)
    {
        lock (_gate)
        {
            if (_active.ContainsKey(spec.Id))
            {
                Stop(spec.Id);
            }

            ForwardedPort port = spec.Kind switch
            {
                TunnelKind.Local => new ForwardedPortLocal(spec.BindHost, (uint)spec.BindPort, Require(spec.DestHost), (uint)spec.DestPort),
                TunnelKind.Remote => new ForwardedPortRemote(spec.BindHost, (uint)spec.BindPort, Require(spec.DestHost), (uint)spec.DestPort),
                TunnelKind.Dynamic => new ForwardedPortDynamic(spec.BindHost, (uint)spec.BindPort),
                _ => throw new ArgumentOutOfRangeException(nameof(spec)),
            };

            string? error = null;
            port.Exception += (_, e) =>
            {
                lock (_gate)
                {
                    if (_active.TryGetValue(spec.Id, out var a))
                    {
                        _active[spec.Id] = (a.Spec, a.Port, e.Exception.Message);
                    }
                }
            };

            _client.AddForwardedPort(port);
            try
            {
                port.Start();
            }
            catch (Exception ex)
            {
                error = ex.Message;
                _client.RemoveForwardedPort(port);
                port.Dispose();
                return new TunnelStatus(spec, false, error, 0);
            }

            _active[spec.Id] = (spec, port, null);
            return Describe(spec, port, null);
        }
    }

    /// <summary>
    /// X11 without SSH.NET X11 support: a remote forward from the server's loopback display port
    /// (6000+N) to the local X server, plus DISPLAY=localhost:N exported into the shell.
    /// </summary>
    public TunnelStatus StartX11(X11Settings x11) => Start(new TunnelSpec
    {
        Id = "x11",
        Kind = TunnelKind.Remote,
        BindHost = IPAddress.Loopback.ToString(),
        BindPort = 6000 + x11.RemoteDisplay,
        DestHost = "127.0.0.1",
        DestPort = 6000 + x11.LocalDisplay,
        Description = "X11 display",
    });

    public bool Stop(string id)
    {
        lock (_gate)
        {
            if (!_active.Remove(id, out var a))
            {
                return false;
            }

            try
            {
                a.Port.Stop();
            }
            catch
            {
                // Connection may already be gone.
            }

            try
            {
                _client.RemoveForwardedPort(a.Port);
            }
            catch
            {
            }

            a.Port.Dispose();
            return true;
        }
    }

    public IReadOnlyList<TunnelStatus> List()
    {
        lock (_gate)
        {
            return _active.Values.Select(a => Describe(a.Spec, a.Port, a.Error)).ToList();
        }
    }

    public void StopAll()
    {
        lock (_gate)
        {
            foreach (var id in _active.Keys.ToList())
            {
                Stop(id);
            }
        }
    }

    private static TunnelStatus Describe(TunnelSpec spec, ForwardedPort port, string? error) =>
        new(spec, port.IsStarted, error, port is ForwardedPortLocal l ? (int)l.BoundPort : spec.BindPort);

    private static string Require(string? host) =>
        string.IsNullOrWhiteSpace(host) ? throw new ArgumentException("Destination host is required.") : host;
}
