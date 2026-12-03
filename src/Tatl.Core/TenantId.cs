namespace Tatl.Core;

/// <summary>The owner of data: one per user.</summary>
public sealed record TenantId(string Provider, string UserId)
{
    /// <summary>Reads the owner-file format <c>provider:userId</c>.</summary>
    public static TenantId Parse(string value) =>
        value.IndexOf(':') is > 0 and var i && i < value.Length - 1
            ? new TenantId(value[..i], value[(i + 1)..])
            : throw new FormatException($"'{value}' is not provider:userId.");

    public static TenantId Of(CallerIdentity caller) => new(caller.Provider, caller.UserId);

    public override string ToString() => $"{Provider}:{UserId}";
}
