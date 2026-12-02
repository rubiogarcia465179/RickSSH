using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace RickSSH.Host;

public sealed record LocalAddress(string Adapter, string Kind, string Address, bool IPv6);

/// <summary>This computer's own IP addresses, read from the OS (no network traffic).</summary>
public static class NetworkInfo
{
    private static readonly string[] VpnHints = ["vpn", "wireguard", "openvpn", "tap-", "tun", "tailscale", "zerotier", "anyconnect", "fortinet", "globalprotect", "wintun", "nordlynx", "ipsec", "ppp"];
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(5) };

    public static List<LocalAddress> Addresses()
    {
        var list = new List<LocalAddress>();
        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (nic.OperationalStatus != OperationalStatus.Up || nic.NetworkInterfaceType == NetworkInterfaceType.Loopback)
            {
                continue;
            }

            var kind = Kind(nic);
            foreach (var ua in nic.GetIPProperties().UnicastAddresses)
            {
                var ip = ua.Address;
                if (ip.AddressFamily == AddressFamily.InterNetwork
                    || (ip.AddressFamily == AddressFamily.InterNetworkV6 && !ip.IsIPv6LinkLocal && !ip.IsIPv6SiteLocal && !ip.IsIPv6Teredo))
                {
                    list.Add(new LocalAddress(nic.Name, kind, ip.ToString(), ip.AddressFamily == AddressFamily.InterNetworkV6));
                }
            }
        }

        // IPv4 first, physical adapters before virtual ones.
        return list.OrderBy(a => a.IPv6).ThenBy(a => a.Kind switch { "ethernet" => 0, "wifi" => 1, "vpn" => 2, _ => 3 }).ToList();
    }

    /// <summary>Only on request: asks a public "what is my IP" service, which sees nothing but the request.</summary>
    public static async Task<string> PublicIpAsync() => (await Http.GetStringAsync("https://api.ipify.org")).Trim();

    private static string Kind(NetworkInterface nic)
    {
        var text = (nic.Name + " " + nic.Description).ToLowerInvariant();
        if (nic.NetworkInterfaceType is NetworkInterfaceType.Ppp or NetworkInterfaceType.Tunnel || VpnHints.Any(text.Contains))
        {
            return "vpn";
        }

        if (text.Contains("hyper-v") || text.Contains("wsl") || text.StartsWith("docker") || text.StartsWith("br-") || text.StartsWith("veth") || text.StartsWith("virbr") || text.StartsWith("vmnet") || text.StartsWith("bridge") || text.Contains("virtual") || text.Contains("vmware") || text.Contains("virtualbox"))
        {
            return "virtual";
        }

        return nic.NetworkInterfaceType switch
        {
            NetworkInterfaceType.Wireless80211 => "wifi",
            NetworkInterfaceType.Ethernet or NetworkInterfaceType.GigabitEthernet or NetworkInterfaceType.FastEthernetT => "ethernet",
            _ => "other",
        };
    }
}
