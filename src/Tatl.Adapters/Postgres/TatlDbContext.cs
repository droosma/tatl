using Microsoft.AspNetCore.DataProtection.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Tatl.Adapters.Postgres;

/// <summary>The Postgres schema (EF Core migrations). Tables: data_protection_keys (cookie keys), speech_connections, recordings.</summary>
public sealed class TatlDbContext(DbContextOptions<TatlDbContext> options) : DbContext(options), IDataProtectionKeyContext
{
    public DbSet<DataProtectionKey> DataProtectionKeys => Set<DataProtectionKey>();
    public DbSet<RecordingRow> Recordings => Set<RecordingRow>();

    public DbSet<SpeechConnectionRow> SpeechConnections => Set<SpeechConnectionRow>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<SpeechConnectionRow>().ToTable("speech_connections").HasKey(r => r.Tenant);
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
