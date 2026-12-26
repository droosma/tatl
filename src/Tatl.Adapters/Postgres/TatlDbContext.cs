using Microsoft.AspNetCore.DataProtection.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Tatl.Adapters.Postgres;

/// <summary>The Postgres schema (EF Core migrations). Tables: data_protection_keys (cookie keys), speech_connections, claude_connections, onedrive_connections, inbox_notes, output_types, step_settings, recordings, pipeline_jobs, side_requests, connection_tests, step_records, recording_parts, recording_joins, users, server_settings, setup_state.</summary>
public sealed class TatlDbContext(DbContextOptions<TatlDbContext> options) : DbContext(options), IDataProtectionKeyContext
{
    public DbSet<DataProtectionKey> DataProtectionKeys => Set<DataProtectionKey>();
    public DbSet<RecordingRow> Recordings => Set<RecordingRow>();

    public DbSet<PipelineJobRow> PipelineJobs => Set<PipelineJobRow>();
    public DbSet<SideRequestRow> SideRequests => Set<SideRequestRow>();
    public DbSet<StepRecordRow> StepRecords => Set<StepRecordRow>();
    public DbSet<RecordingPartRow> RecordingParts => Set<RecordingPartRow>();

    public DbSet<RecordingJoinRow> RecordingJoins => Set<RecordingJoinRow>();

    public DbSet<SpeechConnectionRow> SpeechConnections => Set<SpeechConnectionRow>();

    public DbSet<ClaudeConnectionRow> ClaudeConnections => Set<ClaudeConnectionRow>();

    public DbSet<OneDriveConnectionRow> OneDriveConnections => Set<OneDriveConnectionRow>();

    public DbSet<InboxNoteRow> InboxNotes => Set<InboxNoteRow>();

    public DbSet<ConnectionTestRow> ConnectionTests => Set<ConnectionTestRow>();

    public DbSet<OutputTypeRow> OutputTypes => Set<OutputTypeRow>();

    public DbSet<StepSettingRow> StepSettings => Set<StepSettingRow>();

    public DbSet<WorkerHeartbeatRow> WorkerHeartbeats => Set<WorkerHeartbeatRow>();

    public DbSet<UserRow> Users => Set<UserRow>();

    public DbSet<ServerSettingRow> ServerSettings => Set<ServerSettingRow>();

    public DbSet<SetupStateRow> SetupStates => Set<SetupStateRow>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<SpeechConnectionRow>().ToTable("speech_connections").HasKey(r => new { r.Provider, r.UserId });
        modelBuilder.Entity<ClaudeConnectionRow>().ToTable("claude_connections").HasKey(r => new { r.Provider, r.UserId });
        modelBuilder.Entity<OneDriveConnectionRow>().ToTable("onedrive_connections").HasKey(r => new { r.Provider, r.UserId });
        modelBuilder.Entity<InboxNoteRow>(e =>
        {
            e.ToTable("inbox_notes");
            e.HasKey(r => new { r.Provider, r.UserId, r.RecordingId });
            e.HasIndex(r => r.RecordingId).IsUnique();
            e.HasOne<RecordingRow>().WithMany().HasForeignKey(r => r.RecordingId).OnDelete(DeleteBehavior.Cascade);
        });
        modelBuilder.Entity<ConnectionTestRow>().ToTable("connection_tests").HasKey(r => new { r.Provider, r.UserId, r.Service });
        modelBuilder.Entity<StepSettingRow>().ToTable("step_settings").HasKey(r => new { r.Provider, r.UserId, r.Step });
        modelBuilder.Entity<WorkerHeartbeatRow>().ToTable("worker_heartbeats").HasKey(r => r.Worker);
        modelBuilder.Entity<ServerSettingRow>().ToTable("server_settings").HasKey(r => r.Name);
        modelBuilder.Entity<SetupStateRow>(e =>
        {
            e.ToTable("setup_state");
            e.HasKey(r => r.Id);
            e.Property(r => r.Id).ValueGeneratedNever();
        });
        modelBuilder.Entity<OutputTypeRow>().ToTable("output_types").HasKey(r => new { r.Provider, r.UserId, r.Id });
        modelBuilder.Entity<UserRow>(e =>
        {
            e.ToTable("users");
            e.HasKey(r => new { r.Provider, r.UserId });
            e.Property(r => r.Role).HasConversion<string>();
            e.Property(r => r.Status).HasConversion<string>();
        });
        modelBuilder.Entity<PipelineJobRow>(e =>
        {
            e.ToTable("pipeline_jobs");
            e.HasKey(r => r.Id);
            e.HasIndex(r => new { r.Status, r.EnqueuedAt });
            e.HasIndex(r => r.RecordingId).IsUnique().HasFilter("status IN ('Pending', 'Leased')");
        });
        modelBuilder.Entity<SideRequestRow>(e =>
        {
            e.ToTable("side_requests");
            e.HasKey(r => r.Id);
            e.HasIndex(r => new { r.Status, r.EnqueuedAt });
            e.HasIndex(r => new { r.RecordingId, r.Kind, r.Key }).IsUnique().HasFilter("status IN ('Pending', 'Leased')");
        });
        modelBuilder.Entity<RecordingPartRow>().ToTable("recording_parts").HasKey(r => new { r.Provider, r.UserId, r.RecordingId, r.Number });
        modelBuilder.Entity<RecordingJoinRow>(e =>
        {
            e.ToTable("recording_joins");
            e.HasKey(r => new { r.JoinedId, r.PartId });
            e.HasIndex(r => r.PartId).IsUnique(); // a part belongs to at most one joined recording
            e.HasOne<RecordingRow>().WithMany().HasForeignKey(r => r.JoinedId).OnDelete(DeleteBehavior.Cascade);
            e.HasOne<RecordingRow>().WithMany().HasForeignKey(r => r.PartId).OnDelete(DeleteBehavior.Cascade);
        });
        modelBuilder.Entity<StepRecordRow>().ToTable("step_records").HasKey(r => new { r.Provider, r.UserId, r.RecordingId, r.Step });
        modelBuilder.Entity<RecordingRow>(e =>
        {
            e.ToTable("recordings");
            e.HasKey(r => r.Id);
            e.HasIndex(r => new { r.Provider, r.UserId });
        });
    }

    /// <summary>Npgsql with snake_case names. The host and the design-time factory both use this.</summary>
    public static void Configure(DbContextOptionsBuilder builder, string connectionString) =>
        builder.UseNpgsql(connectionString).UseSnakeCaseNamingConvention();
}

public sealed class TatlDbContextFactory : IDesignTimeDbContextFactory<TatlDbContext>
{
    public TatlDbContext CreateDbContext(string[] args)
    {
        var builder = new DbContextOptionsBuilder<TatlDbContext>();
        TatlDbContext.Configure(builder, Environment.GetEnvironmentVariable("ConnectionStrings__Tatl") ?? "Host=localhost;Database=tatl");
        return new TatlDbContext(builder.Options);
    }
}
