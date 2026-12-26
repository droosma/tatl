using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Tatl.Adapters.Postgres;

namespace Tatl.Host;

/// <summary>
/// <c>dotnet Tatl.Host.dll setup-key [--reopen]</c>, which tatl-setup runs in the container. The new key is the only text on
/// standard output, so it is never in an argument or in a log. A setup that is done stays done without --reopen.
/// </summary>
public static class SetupKeyCommand
{
    public const string Name = "setup-key";
    public const int Made = 0, Failed = 1, IsDone = 2;
    public static readonly TimeSpan KeyLifetime = TimeSpan.FromHours(24);
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);

    public static async Task<int> Run(string[] args, IConfiguration config, TextWriter output, TextWriter errors, TimeSpan? limit = null)
    {
        if (args is not ([Name] or [Name, "--reopen"]))
        {
            await errors.WriteLineAsync("usage: setup-key [--reopen]");
            return Failed;
        }

        if (!SetupMode.Applies(config))
        {
            await errors.WriteLineAsync("This Tatl has its settings in the environment, so there is no setup in the browser.");
            return Failed;
        }

        if (config.GetConnectionString("Tatl") is not { Length: > 0 } connectionString)
        {
            await errors.WriteLineAsync("ConnectionStrings:Tatl is not set.");
            return Failed;
        }

        var wait = limit ?? Limit;
        try
        {
            var options = new DbContextOptionsBuilder<TatlDbContext>();
            TatlDbContext.Configure(options, connectionString);
            await using var db = new TatlDbContext(options.Options);
            // A new key and the state need no protected value.
            var settings = new PostgresServerSettings(db, new EphemeralDataProtectionProvider(), NullLogger<PostgresServerSettings>.Instance);
            using var stop = new CancellationTokenSource(wait);
            if (args.Length == 1 && (await settings.Setup(stop.Token).WaitAsync(wait)).Done)
            {
                return IsDone;
            }

            await output.WriteLineAsync(await settings.NewKey(KeyLifetime, stop.Token).WaitAsync(wait));
            return Made;
        }
        catch (Exception e)
        {
            await errors.WriteLineAsync($"Tatl cannot reach its database: {e.Message}");
            return Failed;
        }
    }
}
