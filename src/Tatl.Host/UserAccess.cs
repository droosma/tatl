using Tatl.Core;

namespace Tatl.Host;

/// <summary>
/// Who may enter. The active users of the store are kept in memory; <see cref="UserAccessLoader"/> reads them again every few seconds,
/// so a change or a failing database takes effect by itself. Call <see cref="Reload"/> to apply a change at once.
/// Until a read succeeds, and after a read that fails, nobody may enter.
/// The first read fills an empty store from the setting Auth:AllowedUsers; after that the setting has no effect.
/// </summary>
public sealed class UserAccess(IServiceScopeFactory scopes, AllowList setting, TimeProvider time, IHostApplicationLifetime lifetime, ILogger<UserAccess> log)
{
    private readonly SemaphoreSlim gate = new(1, 1);
    private volatile IReadOnlyDictionary<(string Provider, string UserId), UserRole>? active;
    private bool filled; // guarded by gate

    /// <summary>False until a read succeeds, and again after a read that fails.</summary>
    public bool IsLoaded => active is not null;

    public Access Check(CallerIdentity? caller) =>
        caller is null ? Access.Unauthenticated
        : active?.ContainsKey((caller.Provider, caller.UserId)) == true ? Access.Allowed
        : Access.Forbidden;

    public bool IsAdmin(CallerIdentity? caller) =>
        caller is not null && active is { } users && users.TryGetValue((caller.Provider, caller.UserId), out var role) && role == UserRole.Admin;

    /// <summary>
    /// Reads the users again. When the read fails it throws, and nobody may enter until a later read succeeds.
    /// <paramref name="ct"/> only ends the wait for another read: an aborted caller must not look like a failing store.
    /// </summary>
    public async Task Reload(CancellationToken ct)
    {
        await gate.WaitAsync(ct);
        try
        {
            using var scope = scopes.CreateScope();
            // No store: Development without a database (Program.cs requires one everywhere else). The setting is the list.
            var users = scope.ServiceProvider.GetService<IUserStore>() is { } store ? await Read(store, lifetime.ApplicationStopping) : FromSetting();
            active = users.Where(u => u.Status == UserStatus.Active).ToDictionary(u => (u.Provider, u.UserId), u => u.Role);
        }
        catch
        {
            active = null; // the list in memory can be older than the last change
            throw;
        }
        finally
        {
            gate.Release();
        }
    }

    private async Task<IReadOnlyList<AppUser>> Read(IUserStore store, CancellationToken ct)
    {
        if (!filled)
        {
            var seed = FromSetting();
            var stored = await store.Seed(seed, ct);
            filled = true;
            if (stored > 0)
            {
                log.LogInformation("Stored {Count} users from Auth:AllowedUsers, the first one as admin. From now on the setting has no effect.", stored);
            }
            else if (seed.Count > 0)
            {
                log.LogInformation("Auth:AllowedUsers has no effect: Tatl keeps the list of users itself.");
            }
        }

        return await store.List(ct);
    }

    private IReadOnlyList<AppUser> FromSetting() =>
        [.. setting.Entries.Select((e, i) => new AppUser(e.Provider, e.UserId, null, null,
            i == 0 ? UserRole.Admin : UserRole.User, UserStatus.Active, time.GetUtcNow()))];
}

/// <summary>Loads the users before the host serves requests, and then reads them again every <see cref="ReadEvery"/>.</summary>
public sealed class UserAccessLoader(UserAccess users, TimeProvider time, ILogger<UserAccessLoader> log) : BackgroundService
{
    public static readonly TimeSpan ReadEvery = TimeSpan.FromSeconds(5);

    public override async Task StartAsync(CancellationToken cancellationToken)
    {
        await TryLoad(cancellationToken);
        await base.StartAsync(cancellationToken);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            await Task.Delay(ReadEvery, time, stoppingToken);
            await TryLoad(stoppingToken);
        }
    }

    private async Task TryLoad(CancellationToken ct)
    {
        try
        {
            await users.Reload(ct);
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            log.LogError(e, "Cannot read the users. Nobody may enter until a read succeeds.");
        }
    }
}
