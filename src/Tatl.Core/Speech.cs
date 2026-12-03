namespace Tatl.Core;

/// <summary>The owner of data: one per user. The value is <c>provider:userId</c>.</summary>
public readonly record struct TenantId(string Value)
{
    public TenantId(string provider, string userId) : this($"{provider}:{userId}") { }

    public string Provider => Value[..Value.IndexOf(':')];

    public string UserId => Value[(Value.IndexOf(':') + 1)..];

    public static TenantId Of(CallerIdentity caller) => new($"{caller.Provider}:{caller.UserId}");

    public override string ToString() => Value;
}

public sealed record SpeechConnection(TenantId Tenant, Uri Endpoint, string KeyLast4, DateTimeOffset UpdatedAt);

/// <summary>Encrypts the Speech key at rest.</summary>
public interface ISpeechKeyProtector
{
    string Protect(string plainKey);

    string Unprotect(string protectedKey);
}

public interface ISpeechConnectionStore
{
    /// <summary>Protects the key before it is stored.</summary>
    Task Save(TenantId tenant, Uri endpoint, string plainKey, CancellationToken ct);

    Task<SpeechConnection?> Get(TenantId tenant, CancellationToken ct);

    /// <summary>The plain key. For the worker only: never send it to a client.</summary>
    Task<string?> UnprotectKey(TenantId tenant, CancellationToken ct);

    Task Delete(TenantId tenant, CancellationToken ct);
}

public static class SpeechSettings
{
    private static readonly string[] HostSuffixes = [".cognitiveservices.azure.com", ".api.cognitive.microsoft.com"];

    /// <summary>The endpoint must be an absolute https URL on an Azure Speech host, with no path, query, fragment, user info or port. Output is <c>https://host/</c>.</summary>
    public static bool TryParseEndpoint(string? value, out Uri endpoint)
    {
        endpoint = null!;
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps
            || !HostSuffixes.Any(s => uri.Host.EndsWith(s, StringComparison.OrdinalIgnoreCase)))
        {
            return false;
        }

        // Scheme and host only: a path, query, fragment, user info or port is refused.
        if (uri.AbsolutePath != "/" || uri.Query.Length > 0 || uri.Fragment.Length > 0 || uri.UserInfo.Length > 0 || !uri.IsDefaultPort)
        {
            return false;
        }

        endpoint = new Uri($"https://{uri.Host}/");
        return true;
    }

    /// <summary>The key has 16 to 128 characters and no white space.</summary>
    public static bool IsValidKey(string? key) =>
        key is { Length: >= 16 and <= 128 } && !key.Any(char.IsWhiteSpace);
}
