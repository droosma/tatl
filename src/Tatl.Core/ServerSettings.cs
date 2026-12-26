namespace Tatl.Core;

public static class ServerSettingNames
{
    public const string PublicHost = "AllowedHosts";
    public const string KnownProxy = "ForwardedHeaders:KnownProxies:0";
    public const string GitHubClientId = "Auth:GitHub:ClientId";
    public const string GitHubClientSecret = "Auth:GitHub:ClientSecret";


    /// <summary>How far the browser setup is. "true", or empty when the step is open again.</summary>
    public const string SetupGitHubSaved = "Setup:GitHubSaved";
    public const string SetupProbeArrived = "Setup:ProbeArrived";

    public static readonly IReadOnlyList<string> All =
        [PublicHost, KnownProxy, GitHubClientId, GitHubClientSecret, SetupGitHubSaved, SetupProbeArrived];

    public static bool IsSecret(string name) => name == GitHubClientSecret;
}

public sealed record SetupState(bool Done, string? Epoch, DateTimeOffset? KeyExpiresAt);

public enum SetupKeyResult { Ok, Wrong, Expired, Closed }

public interface IServerSettings
{
    /// <summary>The stored settings by name. A secret that does not decrypt is left out.</summary>
    Task<IReadOnlyDictionary<string, string>> Load(CancellationToken ct);

    /// <summary>Stores the given names. The other names keep their value.</summary>
    Task Save(IReadOnlyDictionary<string, string> values, CancellationToken ct);

    Task<SetupState> Setup(CancellationToken ct);

    /// <summary>Makes a new key, which opens the setup again. The old key stops working. Only the hash is stored.</summary>
    Task<string> NewKey(TimeSpan lifetime, CancellationToken ct);

    Task<SetupKeyResult> CheckKey(string key, CancellationToken ct);

    Task CompleteSetup(CancellationToken ct);

    /// <summary>
    /// Ends the setup of this epoch and stores <paramref name="admin"/> as an active admin, in one transaction.
    /// False, with nothing stored, when the setup is done or has another epoch.
    /// </summary>
    Task<bool> FinishSetup(AppUser admin, string epoch, CancellationToken ct);
}
