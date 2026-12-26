namespace Tatl.Core;

/// <summary><see cref="Refused"/>: nothing was written, because the id is taken or the parts or steps of the file repeat.</summary>
public enum ImportOutcome { Added, AlreadyThere, Refused }

/// <summary>The type that Tatl makes itself for a tenant without types.</summary>
public sealed record TypeSeed(string Name, string Instructions, string? StatusLine);

/// <summary>Adds exported data to one tenant. It changes nothing of the person that exists, so an import can run again.</summary>
public interface IImportStore
{
    /// <summary>The id that the recording <paramref name="source"/> of a file gets for this tenant. A result other than <paramref name="source"/> can show that another tenant has or had that id, so the caller must not show the change to the person as a conflict.</summary>
    Task<Guid> TargetId(TenantId tenant, Guid source, CancellationToken ct);

    /// <summary>File type id to tenant type id. A type over the limits of <see cref="OutputTypeValidator"/> is not added and has no entry. A type that still equals <paramref name="seed"/> and that no recording uses takes the text of a file type with the same name, and keeps its id.</summary>
    Task<IReadOnlyDictionary<Guid, Guid>> AddTypes(TenantId tenant, IReadOnlyList<ExportedType> types, TypeSeed seed, CancellationToken ct);

    /// <summary>Writes each valid setting of a step that the tenant never saved. Returns the count.</summary>
    Task<int> AddStepSettings(TenantId tenant, IReadOnlyList<StepSetting> settings, CancellationToken ct);

    /// <summary>Adds the recording, its parts, its step records and its job, all or nothing. Write the files of the recording first, but only after a check that the tenant does not have <paramref name="id"/>, so that the files of an existing recording stay.</summary>
    Task<ImportOutcome> Add(TenantId tenant, Guid id, ExportedRecording recording, IReadOnlyDictionary<Guid, Guid> types, CancellationToken ct);

    /// <summary>Links a joined recording to its parts. It links nothing when a recording is missing or a part is already in a join.</summary>
    Task Join(TenantId tenant, Guid joinedId, IReadOnlyList<Guid> partIds, CancellationToken ct);
}
