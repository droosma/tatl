using System.Net;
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
    private static readonly TimeSpan Backstop = Limit + TimeSpan.FromSeconds(1);
    private readonly object gate = new();
    private (SetupStatus Status, IPAddress? Proxy, DateTimeOffset At)? cached;
    private int version;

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
            version++;
        }
    }

    internal async Task<SetupStatus> Status(CancellationToken ct) => (await Read(ct)).Status;

    internal async Task<(SetupStatus Status, IPAddress? Proxy)> Read(CancellationToken ct)
    {
        if (!Applies(config))
        {
            return (SetupStatus.Off, null);
        }

        int started;
        lock (gate)
        {
            if (cached is { } c && time.GetUtcNow() - c.At < CacheFor)
            {
                return (c.Status, c.Proxy);
            }

            started = version;
        }

        var status = SetupStatus.Unknown;
        var proxy = Address(config[ServerSettingNames.KnownProxy]);
        try
        {
            using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
            limit.CancelAfter(Limit);
            await using var scope = scopes.CreateAsyncScope();
            var settings = scope.ServiceProvider.GetRequiredService<IServerSettings>();
            var setup = await settings.Setup(limit.Token).WaitAsync(Backstop, ct);
            var values = await settings.Load(limit.Token).WaitAsync(Backstop, ct);
            status = setup.Done ? SetupStatus.Done : SetupStatus.Open;
            proxy = Address(values.GetValueOrDefault(ServerSettingNames.KnownProxy));
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning(e, "The setup state cannot be read. The setup stays closed.");
        }

        lock (gate)
        {
            if (version == started)
            {
                cached = (status, proxy, time.GetUtcNow());
            }
        }

        return (status, proxy);
    }

    private static IPAddress? Address(string? value) => IPAddress.TryParse(value, out var address) ? SetupGate.Plain(address) : null;
}
