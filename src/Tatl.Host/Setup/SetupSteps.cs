using System.Data.Common;
using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Tatl.Core;

namespace Tatl.Host;

public sealed record SetupAddressBody(string? PublicAddress, string? ProxyAddress);
public sealed record SetupGitHubBody(string? ClientId, string? ClientSecret);
public sealed record SetupProbeView(string Result, string? From = null, string? Name = null, string? Reason = null);
public sealed record SetupStateView(string Next, string? PublicAddress, string? ProxyAddress, string? HomeAddress, string? CallbackAddress,
    string? ClientId, string? ClientSecret, SetupProbeView? Probe, string? Warning = null, bool Active = false, string? SignIn = null);

/// <summary>
/// The steps of the browser setup: the address, GitHub and "does it arrive". The values and how far the setup is live in the
/// database. They are compared there, because the running host takes them into its configuration only after a restart.
/// </summary>
public static class SetupSteps
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(10);

    public static void MapSetupSteps(this WebApplication app)
    {
        app.MapGet("/setup/state", (HttpContext http, SetupProgress progress) =>
            Guard(http, async (settings, ct) => Results.Ok(await progress.Read(settings, ct)))).RequireSetupCookie();
        app.MapPut("/setup/address", SaveAddress).RequireSetupCookie();
        app.MapPut("/setup/github", SaveGitHub).RequireSetupCookie();
        app.MapPost("/setup/probe", StartProbe).RequireSetupCookie();
    }

    private static Task<IResult> SaveAddress(SetupAddressBody body, HttpContext http, SetupProgress progress, SetupMode mode)
    {
        if (!SetupAddress.TryHost(body.PublicAddress, out var host, out var reason)
            || !SetupAddress.TryProxy(body.ProxyAddress, http.Connection.RemoteIpAddress, out var proxy, out reason))
        {
            return Task.FromResult(Refuse(StatusCodes.Status400BadRequest, reason));
        }

        return Guard(http, async (settings, ct) =>
        {
            using (await progress.Enter(ct))
            {
                var values = await settings.Load(ct);
                if (values.GetValueOrDefault(ServerSettingNames.PublicHost) != host || values.GetValueOrDefault(ServerSettingNames.KnownProxy) != proxy)
                {
                    await settings.Save(new Dictionary<string, string>
                    {
                        [ServerSettingNames.PublicHost] = host,
                        [ServerSettingNames.KnownProxy] = proxy,
                        [ServerSettingNames.SetupGitHubSaved] = "",
                        [ServerSettingNames.SetupProbeArrived] = "",
                    }, ct);
                    progress.ForgetProbe();
                    mode.Invalidate();
                }
            }

            return Results.Ok(await progress.Read(settings, ct));
        });
    }

    private static Task<IResult> SaveGitHub(SetupGitHubBody body, HttpContext http, SetupProgress progress, IGitHubAppCheck check)
    {
        var id = body.ClientId?.Trim() ?? "";
        var secret = body.ClientSecret?.Trim() ?? "";
        if (!IsValue(id) || !IsValue(secret))
        {
            return Task.FromResult(Refuse(StatusCodes.Status400BadRequest,
                "Enter the client id and the client secret. Copy each one whole, without spaces, from the page of your app at GitHub."));
        }

        return Guard(http, async (settings, ct) =>
        {
            var before = await settings.Load(ct);
            if (!SetupProgress.HasAddress(before))
            {
                return Refuse(StatusCodes.Status409Conflict, "Save your address first. GitHub needs it for the callback address.");
            }

            var result = await check.Check(id, secret, http.RequestAborted);
            if (result == AppCheck.Wrong)
            {
                await Reopen(settings, progress, id, secret);
                return Refuse(StatusCodes.Status400BadRequest,
                    "GitHub does not accept this client id and secret. Copy both again, or make a new client secret on the page of your app.");
            }

            using var later = new CancellationTokenSource(Limit);
            using (await progress.Enter(later.Token))
            {
                var values = await settings.Load(later.Token);
                if (values.GetValueOrDefault(ServerSettingNames.PublicHost) != before[ServerSettingNames.PublicHost])
                {
                    return Refuse(StatusCodes.Status409Conflict, "Your address changed in the meantime. Check the callback address and save again.");
                }

                var changed = values.GetValueOrDefault(ServerSettingNames.GitHubClientId) != id
                    || values.GetValueOrDefault(ServerSettingNames.GitHubClientSecret) != secret;
                var save = new Dictionary<string, string>
                {
                    [ServerSettingNames.GitHubClientId] = id,
                    [ServerSettingNames.GitHubClientSecret] = secret,
                    [ServerSettingNames.SetupGitHubSaved] = "true",
                };
                if (changed)
                {
                    save[ServerSettingNames.SetupProbeArrived] = "";
                }

                await settings.Save(save, later.Token);
                if (changed)
                {
                    progress.ForgetProbe();
                }
            }

            var state = await progress.Read(settings, later.Token);
            return Results.Ok(result == AppCheck.Right ? state : state with
            {
                Warning = "Saved, but GitHub did not answer, so the client id and secret are not checked. Save again to check them.",
            });
        });
    }

    private static async Task Reopen(IServerSettings settings, SetupProgress progress, string id, string secret)
    {
        using var later = new CancellationTokenSource(Limit);
        using var entered = await progress.Enter(later.Token);
        var values = await settings.Load(later.Token);
        if (values.GetValueOrDefault(ServerSettingNames.GitHubClientId) != id
            || values.GetValueOrDefault(ServerSettingNames.GitHubClientSecret) != secret)
        {
            return;
        }

        await settings.Save(new Dictionary<string, string>
        {
            [ServerSettingNames.SetupGitHubSaved] = "",
            [ServerSettingNames.SetupProbeArrived] = "",
        }, later.Token);
        progress.ForgetProbe();
    }

    private static Task<IResult> StartProbe(HttpContext http, SetupProgress progress) =>
        Guard(http, async (settings, ct) =>
        {
            using (await progress.Enter(ct))
            {
                var values = await settings.Load(ct);
                if (!SetupProgress.HasGitHub(values))
                {
                    return Refuse(StatusCodes.Status409Conflict, "Finish the steps before this one first: your address, then GitHub.");
                }

                await settings.Save(new Dictionary<string, string> { [ServerSettingNames.SetupProbeArrived] = "" }, ct);
                var code = progress.NewProbe();
                return Results.Ok(new { code, address = $"https://{values[ServerSettingNames.PublicHost]}{SetupProgress.ProbePath}/{code}" });
            }
        });

    private static bool IsValue(string value) => value.Length is > 0 and <= 200 && !value.Any(c => char.IsWhiteSpace(c) || char.IsControl(c));

    private static IResult Refuse(int status, string reason) => Results.Problem(statusCode: status, title: reason);

    internal static async Task<IResult> Guard(HttpContext http, Func<IServerSettings, CancellationToken, Task<IResult>> run)
    {
        try
        {
            using var limit = CancellationTokenSource.CreateLinkedTokenSource(http.RequestAborted);
            limit.CancelAfter(Limit + GitHubAppCheck.Timeout);
            var settings = new BoundedSettings(http.RequestServices.GetRequiredService<IServerSettings>(), Limit);
            return await run(settings, limit.Token);
        }
        catch (Exception e) when (!http.RequestAborted.IsCancellationRequested && IsDatabaseFailure(e))
        {
            return SetupUnlock.Unavailable(http, e);
        }
    }

    private static bool IsDatabaseFailure(Exception e) =>
        e is DbException or TimeoutException or OperationCanceledException
        || (e.InnerException is { } inner && IsDatabaseFailure(inner));

    /// <summary>A database that never answers ends in a time-out, not in a page that waits for ever.</summary>
    internal sealed class BoundedSettings(IServerSettings settings, TimeSpan limit) : IServerSettings
    {
        public Task<IReadOnlyDictionary<string, string>> Load(CancellationToken ct) => settings.Load(ct).WaitAsync(limit, ct);
        public Task Save(IReadOnlyDictionary<string, string> values, CancellationToken ct) => settings.Save(values, ct).WaitAsync(limit, ct);
        public Task<SetupState> Setup(CancellationToken ct) => settings.Setup(ct).WaitAsync(limit, ct);
        public Task<string> NewKey(TimeSpan lifetime, CancellationToken ct) => settings.NewKey(lifetime, ct).WaitAsync(limit, ct);
        public Task<SetupKeyResult> CheckKey(string key, CancellationToken ct) => settings.CheckKey(key, ct).WaitAsync(limit, ct);
        public Task CompleteSetup(CancellationToken ct) => settings.CompleteSetup(ct).WaitAsync(limit, ct);
        public Task<bool> FinishSetup(AppUser admin, string epoch, CancellationToken ct) => settings.FinishSetup(admin, epoch, ct).WaitAsync(limit, ct);
    }
}

/// <summary>
/// The writes of the setup, one at a time, and the probe: a one-time code that the browser asks for at the public address.
/// The code and a failed result are kept in memory only.
/// </summary>
public sealed class SetupProgress(TimeProvider time, IServiceScopeFactory scopes, IConfiguration config, ILogger<SetupProgress> logger)
{
    public const string ProbePath = SetupGate.Path + "/probe";
    public static readonly TimeSpan ProbeLifetime = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(10);
    private readonly SemaphoreSlim gate = new(1, 1);
    private volatile Waiting? waiting;
    private SetupProbeView? failed;
    private volatile string? signIn;

    private sealed record Waiting(string Code, DateTimeOffset Until);

    internal async Task<IDisposable> Enter(CancellationToken ct)
    {
        await gate.WaitAsync(ct);
        return new Release(gate);
    }

    /// <summary>Why the last sign-in of the setup did not work, or null. The page reads it with the state.</summary>
    internal void SignInFailed(string? reason) => signIn = reason;

    /// <summary>Call it inside Enter.</summary>
    internal string NewProbe()
    {
        var code = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
        waiting = new Waiting(code, time.GetUtcNow() + ProbeLifetime);
        failed = null;
        return code;
    }

    /// <summary>Call it inside Enter.</summary>
    internal void ForgetProbe()
    {
        waiting = null;
        failed = null;
    }

    internal static bool HasAddress(IReadOnlyDictionary<string, string> values) =>
        !string.IsNullOrEmpty(values.GetValueOrDefault(ServerSettingNames.PublicHost))
        && !string.IsNullOrEmpty(values.GetValueOrDefault(ServerSettingNames.KnownProxy));

    internal static bool HasGitHub(IReadOnlyDictionary<string, string> values) =>
        HasAddress(values) && values.GetValueOrDefault(ServerSettingNames.SetupGitHubSaved) == "true"
        && !string.IsNullOrEmpty(values.GetValueOrDefault(ServerSettingNames.GitHubClientId))
        && !string.IsNullOrEmpty(values.GetValueOrDefault(ServerSettingNames.GitHubClientSecret));

    internal async Task<SetupStateView> Read(IServerSettings settings, CancellationToken ct)
    {
        using var entered = await Enter(ct);
        var values = await settings.Load(ct);
        var host = values.GetValueOrDefault(ServerSettingNames.PublicHost) is { Length: > 0 } h ? h : null;
        var arrived = HasGitHub(values) && values.GetValueOrDefault(ServerSettingNames.SetupProbeArrived) == "true";
        var probe = waiting is { } w && w.Until > time.GetUtcNow() ? new SetupProbeView("waiting")
            : arrived ? new SetupProbeView("arrived")
            : waiting is not null ? new SetupProbeView("no-answer", Reason:
                "Nothing arrived. Check that the name points to your proxy, that the proxy sends it to this Tatl, and that the certificate is valid. Then try again.")
            : failed;
        var next = !HasAddress(values) ? "address" : !HasGitHub(values) ? "github" : !arrived ? "probe" : "signin";
        return new SetupStateView(next,
            host is null ? null : $"https://{host}",
            values.GetValueOrDefault(ServerSettingNames.KnownProxy) is { Length: > 0 } proxy ? proxy : null,
            host is null ? null : $"https://{host}/",
            host is null ? null : $"https://{host}/signin-github",
            values.GetValueOrDefault(ServerSettingNames.GitHubClientId),
            string.IsNullOrEmpty(values.GetValueOrDefault(ServerSettingNames.GitHubClientSecret)) ? null : "set",
            probe, Active: HasGitHub(values) && IsActive(values), SignIn: signIn);
    }

    /// <summary>True when this process started with the stored values. Until then a sign-in would use old ones.</summary>
    internal bool IsActive(IReadOnlyDictionary<string, string> values) =>
        ((IConfigurationRoot)config).Providers.OfType<TatlStoredSettings.Provider>().FirstOrDefault() is { } started
        && new[] { ServerSettingNames.PublicHost, ServerSettingNames.KnownProxy, ServerSettingNames.GitHubClientId, ServerSettingNames.GitHubClientSecret }
            .All(name => started.TryGet(name, out var used)
                && used == (name == ServerSettingNames.PublicHost ? TatlStoredSettings.Hosts(values[name]) : values[name]));

    /// <summary>
    /// Answers GET /setup/probe/{code} for the code that is waiting, and only for it. The gate calls it before the forwarded
    /// headers and before the check of the host, so that it sees the real peer and a wrong name.
    /// </summary>
    internal async Task<bool> TryArrive(HttpContext context)
    {
        if (!HttpMethods.IsGet(context.Request.Method)
            || !context.Request.Path.StartsWithSegments(ProbePath, StringComparison.OrdinalIgnoreCase, out var rest)
            || !IsWaiting(rest))
        {
            return false;
        }

        try
        {
            using var limit = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted);
            limit.CancelAfter(Limit);
            using var entered = await Enter(limit.Token);
            if (!IsWaiting(rest))
            {
                return false;
            }

            await using var scope = scopes.CreateAsyncScope();
            var settings = new SetupSteps.BoundedSettings(scope.ServiceProvider.GetRequiredService<IServerSettings>(), Limit);
            var result = Look(context, await settings.Load(limit.Token));
            await settings.Save(new Dictionary<string, string>
            {
                [ServerSettingNames.SetupProbeArrived] = result.Result == "arrived" ? "true" : "",
            }, limit.Token);
            waiting = null;
            failed = result.Result == "arrived" ? null : result;
            context.Response.StatusCode = StatusCodes.Status204NoContent;
        }
        catch (Exception e) when (!context.RequestAborted.IsCancellationRequested)
        {
            logger.LogWarning(e, "The arrival of the setup probe cannot be stored.");
            context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
        }

        return true;
    }

    private bool IsWaiting(PathString rest) =>
        waiting is { } w && w.Until > time.GetUtcNow() && rest.Value == "/" + w.Code;

    private static SetupProbeView Look(HttpContext context, IReadOnlyDictionary<string, string> values)
    {
        var peer = context.Connection.RemoteIpAddress is { } raw ? SetupGate.Plain(raw) : null;
        if (peer is null || !IPAddress.TryParse(values.GetValueOrDefault(ServerSettingNames.KnownProxy), out var proxy)
            || !peer.Equals(SetupGate.Plain(proxy)))
        {
            return new SetupProbeView("other-address", From: peer?.ToString(), Reason:
                $"The request came from {peer?.ToString() ?? "an unknown address"}, not from the proxy address that you saved. If that is your proxy, save it as the proxy address.");
        }

        // The last value is the one that the nearest proxy set, as for the forwarded headers.
        var forwarded = context.Request.Headers["X-Forwarded-Proto"].ToString();
        var scheme = forwarded.Length > 0 ? forwarded.Split(',')[^1].Trim() : context.Request.Scheme;
        if (!scheme.Equals("https", StringComparison.OrdinalIgnoreCase))
        {
            return new SetupProbeView("no-https", Reason:
                "The proxy did not say that the visit used https. Let it serve https and send the header X-Forwarded-Proto.");
        }

        var name = context.Request.Host.Host;
        return SetupAddress.Ascii(name) == values.GetValueOrDefault(ServerSettingNames.PublicHost)
            ? new SetupProbeView("arrived")
            : new SetupProbeView("other-name", Name: name, Reason:
                $"The proxy passed on the host name '{name}', not the name of your address. Let it send the header Host with the public name.");
    }

    private sealed class Release(SemaphoreSlim gate) : IDisposable
    {
        public void Dispose() => gate.Release();
    }
}

/// <summary>What the person types at the address step. Nothing is guessed: a value is right as typed, or refused with a reason.</summary>
internal static partial class SetupAddress
{
    private const string Example = "Enter it like https://tatl.example.com.";

    [GeneratedRegex(@"^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")]
    private static partial Regex Name();

    internal static string? Ascii(string name)
    {
        try
        {
            return new IdnMapping().GetAscii(name.TrimEnd('.')).ToLowerInvariant();
        }
        catch (ArgumentException)
        {
            return null;
        }
    }

    public static bool TryHost(string? value, out string host, out string reason)
    {
        host = "";
        var typed = value?.Trim() ?? "";
        const string scheme = "https://";
        if (!typed.StartsWith(scheme, StringComparison.OrdinalIgnoreCase))
        {
            reason = $"The public address must start with https://. {Example}";
            return false;
        }

        var rest = typed[scheme.Length..];
        if (rest.EndsWith('/'))
        {
            rest = rest[..^1];
        }

        if (rest.Any(char.IsWhiteSpace))
        {
            reason = $"Remove the spaces from the public address. {Example}";
            return false;
        }

        if (rest.IndexOfAny(['/', '\\', '?', '#', '@']) >= 0)
        {
            reason = $"Leave out everything after the name: no path, no query and no user. {Example}";
            return false;
        }

        if (rest.EndsWith(":443", StringComparison.Ordinal))
        {
            rest = rest[..^4];
        }

        const string useName = "Use a host name, not an IP address. Point a name at your proxy first. ";
        if (rest.StartsWith('[') || IPAddress.TryParse(rest, out _))
        {
            reason = useName + Example;
            return false;
        }

        if (rest.Contains(':'))
        {
            reason = $"Leave out the port. Tatl needs the normal https port. {Example}";
            return false;
        }

        if (Ascii(rest) is not { Length: <= 253 } name || !Name().IsMatch(name))
        {
            reason = $"This is not a full host name. {Example}";
            return false;
        }

        if (name[(name.LastIndexOf('.') + 1)..].All(char.IsAsciiDigit))
        {
            reason = useName + Example;
            return false;
        }

        host = name;
        reason = "";
        return true;
    }

    public static bool TryProxy(string? value, IPAddress? visitor, out string proxy, out string reason)
    {
        proxy = "";
        var typed = value?.Trim() ?? "";
        // TryParse also takes "10", "10.1" and an address with a port, so the form is checked too.
        if (!IPAddress.TryParse(typed, out var address) || typed.StartsWith('[')
            || (address.AddressFamily == AddressFamily.InterNetwork && address.ToString() != typed))
        {
            reason = "Enter the IPv4 address of the proxy, for example 192.168.1.5, without a port or a name.";
            return false;
        }

        address = SetupGate.Plain(address);
        if (address.Equals(IPAddress.Any) || address.Equals(IPAddress.IPv6Any) || address.Equals(IPAddress.Broadcast)
            || address.IsIPv6Multicast || (address.AddressFamily == AddressFamily.InterNetwork && address.GetAddressBytes()[0] is >= 224 and <= 239))
        {
            reason = "This address cannot be a proxy. Enter the address of the machine that runs your proxy.";
            return false;
        }

        if (visitor is not null && address.Equals(SetupGate.Plain(visitor)))
        {
            reason = "This is the address of the computer that you use now. Tatl would lock you out. Enter the address of the machine that runs your proxy.";
            return false;
        }

        if (address.AddressFamily != AddressFamily.InterNetwork)
        {
            reason = "Tatl takes visits over IPv4 only. Enter the IPv4 address of the proxy, for example 192.168.1.5.";
            return false;
        }

        if (!FirewallLetsIn(address))
        {
            reason = "The firewall of Tatl lets only home network addresses in. Enter the IPv4 address of the proxy that starts with 10., 192.168. or 172.16. to 172.31.";
            return false;
        }

        proxy = address.ToString();
        reason = "";
        return true;
    }

    private static bool FirewallLetsIn(IPAddress address)
    {
        var b = address.GetAddressBytes();
        return IPAddress.IsLoopback(address) || b[0] == 10 || (b[0] == 172 && b[1] is >= 16 and <= 31) || (b[0] == 192 && b[1] == 168);
    }
}
