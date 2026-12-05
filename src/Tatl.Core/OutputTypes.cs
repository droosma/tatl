namespace Tatl.Core;

/// <summary>A named set of summary instructions that belongs to one tenant.</summary>
public sealed record OutputType(Guid Id, TenantId Tenant, string Name, string Instructions, DateTimeOffset UpdatedAt, string? StatusLine = null);

public enum DeleteOutcome { Deleted, NotFound, InUse }

/// <summary><see cref="Recordings"/> is the count of recordings that block the delete. It is 0 unless the outcome is InUse.</summary>
public sealed record DeleteResult(DeleteOutcome Outcome, int Recordings = 0);

/// <summary>The tenant already has a type with this name (compared case-insensitive).</summary>
public sealed class DuplicateNameException(string name) : Exception($"A type named '{name}' exists.");

/// <summary>Every method takes the tenant. A type of another tenant is never returned or changed.</summary>
public interface IOutputTypeRepository : IOutputTypeReader
{
    Task<IReadOnlyList<OutputType>> List(TenantId tenant, CancellationToken ct);
    /// <summary>Adds the type unless the tenant has a type with this name. Safe under concurrent calls. Returns the stored type.</summary>
    Task<OutputType> EnsureSeeded(TenantId tenant, string name, string instructions, CancellationToken ct, string? statusLine = null);

    /// <exception cref="DuplicateNameException">The tenant has a type with this name.</exception>
    Task<OutputType> Add(TenantId tenant, string name, string instructions, CancellationToken ct, string? statusLine = null);

    /// <exception cref="DuplicateNameException">Another type of the tenant has this name.</exception>
    Task<OutputType?> Update(TenantId tenant, Guid id, string name, string instructions, CancellationToken ct, string? statusLine = null);

    Task<DeleteResult> Delete(TenantId tenant, Guid id, CancellationToken ct);
}

public static class OutputTypeValidator
{
    public const int MaxName = 60;
    public const int MaxInstructions = 20_000;
    public const int MaxStatusLine = 80;

    /// <summary>Each error reads "field: message". The name is checked after trimming. Uniqueness is the repository's job.</summary>
    public static IReadOnlyList<string> Validate(string? name, string? instructions, string? statusLine = null)
    {
        var errors = new List<string>();
        if (name?.Trim().Length is not (> 0 and <= MaxName)) errors.Add($"name: must be 1 to {MaxName} characters.");
        if (instructions?.Length is not (> 0 and <= MaxInstructions)) errors.Add($"instructions: must be 1 to {MaxInstructions} characters.");
        if (statusLine?.Length > MaxStatusLine) errors.Add($"statusLine: at most {MaxStatusLine} characters.");
        return errors;
    }
}
