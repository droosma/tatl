using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Testcontainers.PostgreSql;

namespace Tatl.Host.Tests;

/// <summary>These tests set real environment variables of the process, so no other test runs beside them.</summary>
[CollectionDefinition(nameof(ProcessEnvironment), DisableParallelization = true)]
public sealed class ProcessEnvironment;

[Trait("Backend", "Postgres")]
[Collection(nameof(ProcessEnvironment))]
public sealed class StoredSettingsTests : IAsyncLifetime
{
    private static readonly Dictionary<string, string> Stored = new()
    {
        [ServerSettingNames.PublicHost] = "tatl.example.com",
        [ServerSettingNames.KnownProxy] = "10.0.0.206",
        [ServerSettingNames.GitHubClientId] = "stored-id",
        [ServerSettingNames.GitHubClientSecret] = "stored-secret",
    };

    private readonly PostgreSqlContainer postgres = new PostgreSqlBuilder("postgres:17-alpine").Build();
    private readonly DirectoryInfo root = Directory.CreateTempSubdirectory("tatl-stored-");
    private readonly List<string> variables = [];

    public async Task InitializeAsync()
    {
        await postgres.StartAsync();
        await File.WriteAllTextAsync(Path.Combine(root.FullName, "appsettings.json"), """{ "AllowedHosts": "*" }""");
    }

    public async Task DisposeAsync()
    {
        foreach (var name in variables)
        {
            Environment.SetEnvironmentVariable(name, null);
        }

        root.Delete(recursive: true);
        await postgres.DisposeAsync();
    }

    private void Env(string name, string value)
    {
        variables.Add(name);
        Environment.SetEnvironmentVariable(name, value);
    }

    private string Certificate(string name)
    {
        using var rsa = RSA.Create(2048);
        var request = new CertificateRequest($"CN={name}", rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        using var certificate = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddDays(1));
        var path = Path.Combine(root.FullName, name + ".pfx");
        File.WriteAllBytes(path, certificate.Export(X509ContentType.Pfx, "pfx-password"));
        return path;
    }

    private WebApplicationBuilder Builder() =>
        WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = root.FullName, EnvironmentName = "Production" });

    /// <summary>Migrates the database and stores the values with the key ring of the certificate.</summary>
    private async Task Store(string certificate, IReadOnlyDictionary<string, string> values)
    {
        var builder = Builder();
        builder.Configuration["DataProtection:CertificatePath"] = certificate;
        builder.Configuration["DataProtection:CertificatePassword"] = "pfx-password";
        builder.Services.AddDbContext<TatlDbContext>(o => TatlDbContext.Configure(o, postgres.GetConnectionString()));
        builder.Services.AddTatlDataProtection(builder.Configuration, builder.Environment);
        await using var app = builder.Build();
        await using var scope = app.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<TatlDbContext>();
        await db.Database.MigrateAsync();
        await new PostgresServerSettings(db, app.Services.GetRequiredService<IDataProtectionProvider>(), NullLogger<PostgresServerSettings>.Instance)
            .Save(values, default);
    }

    private void EnvFile(string certificate, string? connectionString = null)
    {
        Env("ConnectionStrings__Tatl", connectionString ?? postgres.GetConnectionString());
        Env("DataProtection__CertificatePath", certificate);
        Env("DataProtection__CertificatePassword", "pfx-password");
    }

    private static Dictionary<string, string?> All(WebApplicationBuilder builder) =>
        builder.Configuration.AsEnumerable().ToDictionary(p => p.Key, p => p.Value);

    [Fact]
    public async Task An_install_with_an_env_file_has_the_same_configuration_as_before()
    {
        var certificate = Certificate("a");
        await Store(certificate, Stored);
        EnvFile(certificate);
        Env("Auth__GitHub__ClientId", "env-id");
        Env("Auth__GitHub__ClientSecret", "env-secret");
        Env("ForwardedHeaders__KnownProxies__0", "10.0.0.9");
        Env("AllowedHosts", "env.example.com;localhost;127.0.0.1");
        var builder = Builder();
        var before = All(builder);

        await builder.AddTatlStoredSettings();

        Assert.Equal(before, All(builder));
    }

    [Fact]
    public async Task An_empty_table_changes_no_key()
    {
        var certificate = Certificate("a");
        await Store(certificate, new Dictionary<string, string>());
        EnvFile(certificate);
        var builder = Builder();
        var before = All(builder);

        await builder.AddTatlStoredSettings();

        Assert.Equal(before, All(builder));
    }

    [Fact]
    public async Task Stored_values_are_used_where_the_environment_has_none()
    {
        var certificate = Certificate("a");
        await Store(certificate, Stored);
        EnvFile(certificate);
        Env("Auth__GitHub__ClientId", "env-id");
        var builder = Builder();

        await builder.AddTatlStoredSettings();

        Assert.Equal("env-id", builder.Configuration["Auth:GitHub:ClientId"]);
        Assert.Equal("stored-secret", builder.Configuration["Auth:GitHub:ClientSecret"]);
        Assert.Equal("10.0.0.206", builder.Configuration["ForwardedHeaders:KnownProxies:0"]);
        Assert.Equal("tatl.example.com;localhost;127.0.0.1", builder.Configuration["AllowedHosts"]);
    }

    [Fact]
    public async Task The_host_signs_in_with_the_stored_values_and_allows_the_stored_host()
    {
        var certificate = Certificate("a");
        await Store(certificate, Stored);

        using var host = Host(certificate, postgres.GetConnectionString(), new CapturedLog());
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });
        var login = await client.GetAsync("http://tatl.example.com/.auth/login/github");
        var foreign = await client.GetAsync("http://evil.example.com/health");

        Assert.Contains("client_id=stored-id", login.Headers.Location!.ToString());
        Assert.Equal(HttpStatusCode.BadRequest, foreign.StatusCode);
    }

    [Fact]
    public async Task A_key_ring_that_cannot_read_the_secret_does_not_stop_the_start()
    {
        await Store(Certificate("a"), Stored);
        var log = new CapturedLog();

        using var host = Host(Certificate("b"), postgres.GetConnectionString(), log);
        host.CreateClient();

        var configuration = host.Services.GetRequiredService<IConfiguration>();
        Assert.Equal("stored-id", configuration["Auth:GitHub:ClientId"]);
        Assert.Null(configuration["Auth:GitHub:ClientSecret"]);
        var message = Assert.Single(log.Lines, l => l.Contains("does not decrypt"));
        Assert.Contains(ServerSettingNames.GitHubClientSecret, message);
        Assert.DoesNotContain(log.Lines, l => l.Contains("stored-secret"));
    }

    [Fact]
    public async Task A_stored_proxy_that_is_not_an_address_is_not_used()
    {
        var certificate = Certificate("a");
        await Store(certificate, new Dictionary<string, string> { [ServerSettingNames.KnownProxy] = "nginx.lan" });
        var log = new CapturedLog();

        using var host = Host(certificate, postgres.GetConnectionString(), log);
        host.CreateClient();

        Assert.Null(host.Services.GetRequiredService<IConfiguration>()["ForwardedHeaders:KnownProxies:0"]);
        Assert.Contains(log.Lines, l => l.Contains("is not an IP address"));
    }

    [Fact]
    public void A_database_without_the_tables_does_not_stop_the_start()
    {
        var log = new CapturedLog();

        using var host = Host(Certificate("a"), postgres.GetConnectionString(), log);
        host.CreateClient();

        Assert.Equal("*", host.Services.GetRequiredService<IConfiguration>()["AllowedHosts"]);
        Assert.Contains(log.Lines, l => l.Contains("The stored server settings cannot be read"));
    }

    [Fact]
    public async Task A_database_that_refuses_the_connection_leaves_the_configuration_of_the_environment()
    {
        EnvFile(Certificate("a"), "Host=127.0.0.1;Port=1;Database=tatl;Username=u;Password=p");
        var builder = Builder();
        var before = All(builder);

        await builder.AddTatlStoredSettings();

        Assert.Equal(before, All(builder));
    }

    [Fact]
    public async Task A_database_that_never_answers_is_given_up_after_the_limit()
    {
        using var silent = new TcpListener(IPAddress.Loopback, 0);
        silent.Start(); // accepts the connection in the backlog and never answers
        EnvFile(Certificate("a"), $"Host=127.0.0.1;Port={((IPEndPoint)silent.LocalEndpoint).Port};Database=tatl;Username=u;Password=p;Timeout=60;SSL Mode=Disable");
        var builder = Builder();
        var before = All(builder);
        var watch = Stopwatch.StartNew();

        await builder.AddTatlStoredSettings();

        Assert.InRange(watch.Elapsed, TimeSpan.Zero, TimeSpan.FromSeconds(30));
        Assert.Equal(before, All(builder));
    }

    private static WebApplicationFactory<Program> Host(string certificate, string connectionString, CapturedLog log) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(b => b
            .UseEnvironment("Development")
            .UseSetting("ConnectionStrings:Tatl", connectionString)
            .UseSetting("DataProtection:CertificatePath", certificate)
            .UseSetting("DataProtection:CertificatePassword", "pfx-password")
            .UseSetting("Database:MigrateOnStart", "false")
            .ConfigureLogging(logging => logging.AddProvider(log)));

    private sealed class CapturedLog : ILoggerProvider, ILogger
    {
        private readonly ConcurrentQueue<string> lines = new();
        public IEnumerable<string> Lines => lines;
        public ILogger CreateLogger(string categoryName) => this;
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            lines.Enqueue(formatter(state, exception) + exception);
        public void Dispose() { }
    }
}
