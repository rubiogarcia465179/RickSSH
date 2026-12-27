using System.Text.Json.Serialization;
using RickSSH.Core.Import;
using RickSSH.Core.Profiles;
using RickSSH.Core.Security;
using RickSSH.Core.Sync;

namespace RickSSH.Core;

/// <summary>Source-generated JSON (no reflection at startup) shared by storage and the UI bridge.</summary>
[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    WriteIndented = true,
    UseStringEnumConverter = true,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(ProfileDocument))]
[JsonSerializable(typeof(SessionProfile))]
[JsonSerializable(typeof(SessionFolder))]
[JsonSerializable(typeof(SessionSpace))]
[JsonSerializable(typeof(TunnelSpec))]
[JsonSerializable(typeof(Dictionary<string, string>))]
[JsonSerializable(typeof(Dictionary<string, List<KnownHostEntry>>))]
[JsonSerializable(typeof(ExportBundle))]
[JsonSerializable(typeof(ExportPayload))]
[JsonSerializable(typeof(SyncConfig))]
[JsonSerializable(typeof(SyncFile))]
[JsonSerializable(typeof(Dictionary<string, SyncMark>))]
public sealed partial class CoreJson : JsonSerializerContext
{
}
