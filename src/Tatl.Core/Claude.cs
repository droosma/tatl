using System.Text.RegularExpressions;

namespace Tatl.Core;

public sealed record ClaudeConnection(TenantId Tenant, string TokenLast4, string Model, DateTimeOffset SavedAt)
{
    /// <summary>The token expires about one year after it is saved.</summary>
    public DateTimeOffset ExpiresAbout => SavedAt.AddYears(1);
}

public interface IClaudeConnectionStore
{
    /// <summary>A null token keeps the stored token. Throws when no token is stored and none is given.</summary>
    Task Save(TenantId tenant, string? plainToken, string model, CancellationToken ct);

    Task<ClaudeConnection?> Get(TenantId tenant, CancellationToken ct);

    /// <summary>For the worker only: never send it to a client. Null when not stored or not readable.</summary>
    Task<string?> UnprotectToken(TenantId tenant, CancellationToken ct);

    Task Delete(TenantId tenant, CancellationToken ct);
}

public static partial class ClaudeSettings
{
    public const string DefaultModel = "haiku";

    /// <summary>The token has 20 to 512 printable ASCII characters and no white space.</summary>
    public static bool IsValidToken(string? token) =>
        token is { Length: >= 20 and <= 512 } && token.All(c => c is > ' ' and <= '~');

    /// <summary>The model starts with a letter or digit, so a value can never act as a CLI flag.</summary>
    public static bool IsValidModel(string? model) => model is not null && ModelPattern().IsMatch(model);

    [GeneratedRegex(@"^[a-z0-9][a-z0-9.-]{0,63}\z")]
    private static partial Regex ModelPattern();
}
