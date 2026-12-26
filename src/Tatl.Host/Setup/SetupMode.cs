using Tatl.Core;

namespace Tatl.Host;

public enum SetupStatus { Off, Open, Done, Unknown }

/// <summary>
/// Where the browser setup stands. It exists only with Setup:Enabled=true and no GitHub client id from the environment.
/// A state that cannot be read is Unknown, which keeps the setup closed and direct visits refused.
/// </summary>
public sealed class SetupMode(IServiceScopeFactory scopes, IConfiguration config, TimeProvider time, ILogger<SetupMode> logger)
{
    internal static readonly TimeSpan CacheFor = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(5);
    private readonly object gate = new();
    private (SetupStatus Status, DateTimeOffset At)? cached;

    /// <summary>True when this install is set up in the browser. An install with an env file is not.</summary>
    public static bool Applies(IConfiguration config) =>
        config.GetValue<bool>("Setup:Enabled")
        && !((IConfigurationRoot)config).Providers.Any(p => p is not TatlStoredSettings.Provider
            && p.TryGet(ServerSettingNames.GitHubClientId, out var id) && !string.IsNullOrEmpty(id));

    public async Task<bool> IsOpen(CancellationToken ct) => await Status(ct) == SetupStatus.Open;

    public void Invalidate()
    {
        lock (gate)
        {
            cached = null;
        }
    }

    internal async Task<SetupStatus> Status(CancellationToken ct)
    {
        if (!Applies(config))
        {
            return SetupStatus.Off;
        }

        var now = time.GetUtcNow();
        lock (gate)
        {
            if (cached is { } c && now - c.At < CacheFor)
            {
                return c.Status;
            }
        }

        var status = SetupStatus.Unknown;
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var settings = scope.ServiceProvider.GetRequiredService<IServerSettings>();
            status = (await settings.Setup(ct).WaitAsync(Limit, ct)).Done ? SetupStatus.Done : SetupStatus.Open;
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning(e, "The setup state cannot be read. The setup stays closed.");
        }

        lock (gate)
        {
            cached = (status, now);
        }

        return status;
    }
}
