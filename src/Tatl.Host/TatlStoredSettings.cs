using System.Collections.Concurrent;
using System.Net;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Configuration.Json;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;

namespace Tatl.Host;

/// <summary>
/// Puts the server settings of the database into the configuration, above appsettings*.json and below
/// every other source, so a value of the environment wins. A database that cannot be read changes nothing.
/// </summary>
public static class TatlStoredSettings
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(10);

    public static async Task AddTatlStoredSettings(this WebApplicationBuilder builder)
    {
        if (builder.Configuration.GetConnectionString("Tatl") is not { Length: > 0 } connectionString)
        {
            return;
        }

        var log = new StartLog();
        builder.Services.AddSingleton<IHostedService>(services => new StartLogWriter(log, services.GetRequiredService<ILoggerFactory>()));
        var values = new Dictionary<string, string?>();
        try
        {
            var services = new ServiceCollection().AddLogging();
            services.AddDbContext<TatlDbContext>(options => TatlDbContext.Configure(options, connectionString));
            services.AddTatlDataProtection(builder.Configuration, builder.Environment);
            await using var provider = services.BuildServiceProvider();
            await using var scope = provider.CreateAsyncScope();
            var settings = new PostgresServerSettings(scope.ServiceProvider.GetRequiredService<TatlDbContext>(),
                provider.GetRequiredService<IDataProtectionProvider>(), log);
            using var limit = new CancellationTokenSource(Limit);
            foreach (var (name, value) in await settings.Load(limit.Token).WaitAsync(Limit))
            {
                if (name == ServerSettingNames.KnownProxy && !IPAddress.TryParse(value, out _))
                {
                    log.LogWarning("The stored setting {Setting} is not an IP address. It is not used.", name);
                    continue;
                }

                values[name] = name == ServerSettingNames.PublicHost ? Hosts(value) : value;
            }
        }
        catch (Exception e)
        {
            log.LogWarning(e, "The stored server settings cannot be read. Only the values of the environment are used.");
            return;
        }

        if (values.Count == 0)
        {
            return;
        }

        var sources = ((IConfigurationBuilder)builder.Configuration).Sources;
        var appsettings = sources.Select((source, index) => (source, index))
            .Where(s => s.source is JsonConfigurationSource { Path: { } path } && path.StartsWith("appsettings", StringComparison.Ordinal))
            .Select(s => s.index + 1)
            .DefaultIfEmpty(0)
            .Max();
        sources.Insert(appsettings, new Source(values));
    }

    /// <summary>The allowed hosts of a stored public host.</summary>
    internal static string Hosts(string publicHost) => $"{publicHost};localhost;127.0.0.1";

    /// <summary>The values of the database. The type tells them apart from the values of the environment.</summary>
    internal sealed class Provider : ConfigurationProvider
    {
        public Provider(IDictionary<string, string?> values) => Data = new Dictionary<string, string?>(values, StringComparer.OrdinalIgnoreCase);
    }

    private sealed class Source(IDictionary<string, string?> values) : IConfigurationSource
    {
        public IConfigurationProvider Build(IConfigurationBuilder builder) => new Provider(values);
    }

    /// <summary>Keeps the messages of the load until the logging of the host exists.</summary>
    private sealed class StartLog : ILogger<PostgresServerSettings>
    {
        public ConcurrentQueue<(LogLevel Level, string Message, Exception? Exception)> Entries { get; } = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Entries.Enqueue((logLevel, formatter(state, exception), exception));
    }

    private sealed class StartLogWriter(StartLog log, ILoggerFactory loggers) : IHostedService
    {
        public Task StartAsync(CancellationToken cancellationToken)
        {
            var logger = loggers.CreateLogger(typeof(TatlStoredSettings));
            foreach (var (level, message, exception) in log.Entries)
            {
                logger.Log(level, exception, "{Message}", message);
            }

            return Task.CompletedTask;
        }

        public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
    }
}
