using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;
using Npgsql;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Testcontainers.PostgreSql;

namespace Tatl.Host.Tests;

public sealed class SetupPostgres : IAsyncLifetime
{
    private readonly PostgreSqlContainer postgres = new PostgreSqlBuilder("postgres:17-alpine").Build();

    public Task InitializeAsync() => postgres.StartAsync();

    public Task DisposeAsync() => postgres.DisposeAsync().AsTask();

    public async Task<string> NewDatabase()
    {
        var name = "setup_" + Guid.NewGuid().ToString("N");
        await using var connection = new NpgsqlConnection(postgres.GetConnectionString());
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand($"CREATE DATABASE {name}", connection);
        await command.ExecuteNonQueryAsync();
        return new NpgsqlConnectionStringBuilder(postgres.GetConnectionString()) { Database = name }.ConnectionString;
    }
}

/// <summary>A host with a fresh database, the clock, the peer address and the log in the hands of the test.</summary>
public abstract class SetupHostTest(SetupPostgres postgres, Xunit.Abstractions.ITestOutputHelper output) : IAsyncLifetime
{
    protected Xunit.Abstractions.ITestOutputHelper Output => output;

    protected const string Lan = "192.168.1.20", Public = "203.0.113.5", Proxy = "10.0.0.206", Loopback = "127.0.0.1";
    protected const string Machine = "192.168.1.10:8080", Name = "tatl.example.com";

    protected readonly DirectoryInfo web = Directory.CreateTempSubdirectory("tatl-setup-web-");
    protected readonly FakeTimeProvider time = new(DateTimeOffset.UtcNow);
    protected readonly CapturedLog log = new();
    protected readonly Switch database = new();
    protected readonly List<IAsyncDisposable> disposables = [];
    protected string connection = "";

    public async Task InitializeAsync()
    {
        connection = await postgres.NewDatabase();
        Directory.CreateDirectory(Path.Combine(web.FullName, "lib"));
        foreach (var name in new[] { "index.html", "setup.html", "setup.css", "lib/setup-page.js", "sw.js" })
        {
            await File.WriteAllTextAsync(Path.Combine(web.FullName, name), name);
        }

        await Settings(async (settings, db) => await db.Database.MigrateAsync());
    }

    public async Task DisposeAsync()
    {
        foreach (var item in disposables)
        {
            await item.DisposeAsync();
        }

        web.Delete(recursive: true);
    }

    protected async Task<T> Settings<T>(Func<PostgresServerSettings, TatlDbContext, Task<T>> use)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
        builder.Logging.ClearProviders();
        builder.Services.AddDbContext<TatlDbContext>(o => TatlDbContext.Configure(o, connection));
        builder.Services.AddTatlDataProtection(builder.Configuration, builder.Environment);
        await using var app = builder.Build();
        await using var scope = app.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<TatlDbContext>();
        return await use(new PostgresServerSettings(db, app.Services.GetRequiredService<IDataProtectionProvider>(), NullLogger<PostgresServerSettings>.Instance, time), db);
    }

    protected Task Settings(Func<PostgresServerSettings, TatlDbContext, Task> use) =>
        Settings(async (s, db) =>
        {
            await use(s, db);
            return true;
        });

    protected Task<string> NewKey(TimeSpan? lifetime = null) => Settings((s, _) => s.NewKey(lifetime ?? TimeSpan.FromHours(24), default));

    protected Task Save(params (string Name, string Value)[] values) =>
        Settings((s, _) => s.Save(values.ToDictionary(v => v.Name, v => v.Value), default));

    /// <summary>Ends the setup as a sign-in does, and removes the admin again, so that the test starts with no user.</summary>
    protected Task EndSetup() => Settings(async (settings, db) =>
    {
        if ((await settings.Setup(default)).Epoch is null)
        {
            await settings.NewKey(TimeSpan.FromHours(24), default);
        }

        var admin = new AppUser("test", "setup-end", "setup-end", null, UserRole.Admin, UserStatus.Active, time.GetUtcNow());
        Assert.True(await settings.FinishSetup(admin, (await settings.Setup(default)).Epoch!, default));
        await db.Users.Where(u => u.Provider == admin.Provider).ExecuteDeleteAsync();
    });

    /// <summary>Ends the setup and lets the host read the state again.</summary>
    protected async Task Complete(WebApplicationFactory<Program> host)
    {
        await EndSetup();
        host.Services.GetRequiredService<SetupMode>().Invalidate();
    }

    protected WebApplicationFactory<Program> Host(bool enabled = true, string? clientId = null, string? database = null,
        Func<IServiceProvider, IServerSettings>? settings = null, Action<IServiceCollection>? services = null)
    {
        var host = new WebApplicationFactory<Program>().WithWebHostBuilder(b =>
        {
            b.UseEnvironment("Development")
                .UseSetting("ConnectionStrings:Tatl", database ?? connection)
                .UseSetting("Database:MigrateOnStart", "false")
                .UseSetting("Web:Dir", web.FullName)
                .ConfigureLogging(l => l.AddProvider(log).SetMinimumLevel(LogLevel.Trace))
                .ConfigureServices(s =>
                {
                    s.AddSingleton<IStartupFilter, Peer>();
                    s.AddSingleton<TimeProvider>(time);
                    s.AddSingleton<IOwnAddresses, Addresses>();
                    s.AddScoped<IServerSettings>(sp => settings?.Invoke(sp)
                        ?? new Breakable(this.database, ActivatorUtilities.CreateInstance<PostgresServerSettings>(sp)));
                    services?.Invoke(s);
                });
            if (enabled)
            {
                b.UseSetting("Setup:Enabled", "true");
            }

            if (clientId is not null)
            {
                b.UseSetting("Auth:GitHub:ClientId", clientId);
            }
        });
        disposables.Add(host);
        return host;
    }

    protected static async Task<HttpResponseMessage> Send(WebApplicationFactory<Program> host, HttpMethod method, string path,
        string peer = Lan, string hostName = Machine, object? body = null, params (string Name, string Value)[] headers)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false, HandleCookies = false });
        using var request = new HttpRequestMessage(method, $"http://{hostName}{path}");
        request.Headers.Add("X-Test-Remote", peer);
        foreach (var (name, value) in headers)
        {
            request.Headers.Add(name, value);
        }

        if (body is not null)
        {
            request.Content = body as HttpContent ?? JsonContent.Create(body);
        }

        return await client.SendAsync(request);
    }

    protected static Task<HttpResponseMessage> Get(WebApplicationFactory<Program> host, string path, string peer = Lan,
        string hostName = Machine, params (string, string)[] headers) => Send(host, HttpMethod.Get, path, peer, hostName, null, headers);

    protected static Task<HttpResponseMessage> Page(WebApplicationFactory<Program> host, string path, string peer = Lan, string hostName = Machine) =>
        Get(host, path, peer, hostName, ("Accept", "text/html"));

    protected static Task<HttpResponseMessage> Unlock(WebApplicationFactory<Program> host, string? key, string peer = Lan) =>
        Send(host, HttpMethod.Post, "/setup/unlock", peer, body: new { key });

    protected static string Cookie(HttpResponseMessage response) => Assert.Single(response.Headers.GetValues("Set-Cookie")).Split(';')[0];

    protected static Task<HttpResponseMessage> UseCookie(WebApplicationFactory<Program> host, string cookie) =>
        Get(host, "/setup/unlock", headers: ("Cookie", cookie));

    protected async Task<HttpStatusCode> Show(string what, Task<HttpResponseMessage> sent)
    {
        var response = await sent;
        var body = await response.Content.ReadAsStringAsync();
        output.WriteLine($"{what}: {(int)response.StatusCode} {response.Headers.Location} {(body.StartsWith('{') ? body : "")}".TrimEnd());
        return response.StatusCode;
    }

    protected sealed class Scripted : IServerSettings
    {
        public Func<CancellationToken, Task<SetupState>> OnSetup { get; init; } = _ => Task.FromResult(new SetupState(false, "1", null));
        public Func<Task<SetupKeyResult>> OnCheckKey { get; init; } = () => Task.FromResult(SetupKeyResult.Ok);
        public Func<Task<IReadOnlyDictionary<string, string>>> OnLoad { get; init; } =
            () => Task.FromResult<IReadOnlyDictionary<string, string>>(new Dictionary<string, string>());
        public Task<IReadOnlyDictionary<string, string>> Load(CancellationToken ct) => OnLoad();
        public Task Save(IReadOnlyDictionary<string, string> values, CancellationToken ct) => Task.CompletedTask;
        public Task<SetupState> Setup(CancellationToken ct) => OnSetup(ct);
        public Task<string> NewKey(TimeSpan lifetime, CancellationToken ct) => Task.FromResult("");
        public Task<SetupKeyResult> CheckKey(string key, CancellationToken ct) => OnCheckKey();
        public Task<bool> FinishSetup(AppUser admin, string epoch, CancellationToken ct) => Task.FromResult(true);
    }

    protected sealed class Switch
    {
        public bool Down { get; set; }
    }

    protected sealed class Breakable(Switch database, IServerSettings settings) : IServerSettings
    {
        private IServerSettings Real => database.Down ? throw new TimeoutException("The database is down.") : settings;
        public Task<IReadOnlyDictionary<string, string>> Load(CancellationToken ct) => Real.Load(ct);
        public Task Save(IReadOnlyDictionary<string, string> values, CancellationToken ct) => Real.Save(values, ct);
        public Task<SetupState> Setup(CancellationToken ct) => Real.Setup(ct);
        public Task<string> NewKey(TimeSpan lifetime, CancellationToken ct) => Real.NewKey(lifetime, ct);
        public Task<SetupKeyResult> CheckKey(string key, CancellationToken ct) => Real.CheckKey(key, ct);
        public Task<bool> FinishSetup(AppUser admin, string epoch, CancellationToken ct) => Real.FinishSetup(admin, epoch, ct);
    }

    protected sealed class Silent : IServerSettings
    {
        private static Task<T> Never<T>() => new TaskCompletionSource<T>().Task;
        public Task<IReadOnlyDictionary<string, string>> Load(CancellationToken ct) => Never<IReadOnlyDictionary<string, string>>();
        public Task Save(IReadOnlyDictionary<string, string> values, CancellationToken ct) => Never<bool>();
        public Task<SetupState> Setup(CancellationToken ct) => Never<SetupState>();
        public Task<string> NewKey(TimeSpan lifetime, CancellationToken ct) => Never<string>();
        public Task<SetupKeyResult> CheckKey(string key, CancellationToken ct) => Never<SetupKeyResult>();
        public Task<bool> FinishSetup(AppUser admin, string epoch, CancellationToken ct) => Never<bool>();
    }

    protected sealed class Addresses : IOwnAddresses
    {
        public IReadOnlyCollection<IPAddress> Get() => [IPAddress.Parse("192.168.1.10")];
    }

    /// <summary>The in-memory server has no remote address. The X-Test-Remote header sets one.</summary>
    protected sealed class Peer : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use((context, n) =>
            {
                context.Connection.RemoteIpAddress = IPAddress.Parse(context.Request.Headers["X-Test-Remote"].FirstOrDefault() ?? "127.0.0.1");
                context.Request.Headers.Remove("X-Test-Remote");
                return n();
            });
            next(app);
        };
    }

    protected sealed class CapturedLog : ILoggerProvider, ILogger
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
