using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using Microsoft.AspNetCore.DataProtection;
using Tatl.Core;

namespace Tatl.Host;

/// <summary>Five wrong keys from one address lock it for 1 minute, then 2, 4 and so on, to 1 hour.</summary>
public sealed class SetupLockout(TimeProvider time)
{
    private const int Tries = 5;
    private static readonly TimeSpan Longest = TimeSpan.FromHours(1);
    private readonly Dictionary<IPAddress, (int Count, DateTimeOffset Until)> addresses = [];

    public TimeSpan Wait(IPAddress address)
    {
        lock (addresses)
        {
            return Left(addresses.GetValueOrDefault(address).Until);
        }
    }

    public bool TryCount(IPAddress address)
    {
        lock (addresses)
        {
            var (count, until) = addresses.GetValueOrDefault(address);
            if (Left(until) > TimeSpan.Zero)
            {
                return false;
            }

            count++;
            if (count % Tries == 0)
            {
                var wait = TimeSpan.FromMinutes(Math.Pow(2, Math.Min((count / Tries) - 1, 10)));
                until = time.GetUtcNow() + (wait < Longest ? wait : Longest);
            }

            addresses[address] = (count, until);
            return true;
        }
    }

    public void Uncount(IPAddress address)
    {
        lock (addresses)
        {
            if (addresses.TryGetValue(address, out var entry))
            {
                addresses[address] = (entry.Count - 1, entry.Count % Tries == 0 ? default : entry.Until);
            }
        }
    }

    public void Right(IPAddress address)
    {
        lock (addresses)
        {
            addresses.Remove(address);
        }
    }

    private TimeSpan Left(DateTimeOffset until) => until - time.GetUtcNow() is var left && left > TimeSpan.Zero ? left : TimeSpan.Zero;
}

public sealed record SetupKeyBody(string? Key);

/// <summary>
/// POST /setup/unlock trades the setup key for a cookie that is bound to the epoch of the key. Endpoints of the setup use
/// RequireSetupCookie. The gate lets only direct visits reach them.
/// </summary>
public static class SetupUnlock
{
    public const string Cookie = "tatl_setup";
    public static readonly TimeSpan Lifetime = TimeSpan.FromHours(1);
    private const string Purpose = "Tatl.Setup.Cookie.v1";

    public static void MapSetupUnlock(this WebApplication app)
    {
        app.MapPost("/setup/unlock", Unlock);
        app.MapGet("/setup/unlock", () => Results.NoContent()).RequireSetupCookie();
    }

    /// <summary>Answers 401 without a valid setup cookie.</summary>
    public static TBuilder RequireSetupCookie<TBuilder>(this TBuilder builder) where TBuilder : IEndpointConventionBuilder =>
        builder.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            bool unlocked;
            try
            {
                unlocked = await HasCookie(http);
            }
            catch (Exception e) when (!http.RequestAborted.IsCancellationRequested)
            {
                return Unavailable(http, e);
            }

            return unlocked ? await next(context) : Problem(StatusCodes.Status401Unauthorized, "The setup is locked. Enter the setup key.");
        });

    private static async Task<IResult> Unlock(SetupKeyBody body, HttpContext http, SetupMode mode, SetupLockout lockout,
        IServiceScopeFactory scopes, IDataProtectionProvider protection, TimeProvider time)
    {
        var peer = http.Connection.RemoteIpAddress ?? IPAddress.None;
        if (lockout.Wait(peer) is var locked && locked > TimeSpan.Zero)
        {
            return Locked(http, locked);
        }

        if (string.IsNullOrWhiteSpace(body.Key))
        {
            return Problem(StatusCodes.Status400BadRequest, "Enter the setup key.");
        }

        if (!lockout.TryCount(peer))
        {
            return Locked(http, lockout.Wait(peer));
        }

        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var settings = scope.ServiceProvider.GetRequiredService<IServerSettings>();
            switch (await settings.CheckKey(body.Key, http.RequestAborted))
            {
                case SetupKeyResult.Ok:
                    break;
                case SetupKeyResult.Wrong:
                    return lockout.Wait(peer) is var wait && wait > TimeSpan.Zero
                        ? Locked(http, wait)
                        : Problem(StatusCodes.Status400BadRequest, "This setup key is wrong. Check it and try again.");
                default:
                    lockout.Uncount(peer);
                    mode.Invalidate();
                    return Problem(StatusCodes.Status410Gone, "This setup key is no longer valid. Run tatl-setup in the container for a new one.");
            }

            var state = await settings.Setup(http.RequestAborted);
            lockout.Right(peer);
            var expires = time.GetUtcNow() + Lifetime;
            var value = protection.CreateProtector(Purpose).Protect($"{state.Epoch}|{expires.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture)}");
            http.Response.Cookies.Append(Cookie, value, new CookieOptions
            {
                HttpOnly = true,
                SameSite = SameSiteMode.Strict,
                Path = SetupGate.Path,
                MaxAge = Lifetime,
                Secure = http.Request.IsHttps,
            });
            return Results.NoContent();
        }
        catch (Exception e) when (!http.RequestAborted.IsCancellationRequested)
        {
            lockout.Uncount(peer);
            return Unavailable(http, e);
        }
    }

    private static async Task<bool> HasCookie(HttpContext http)
    {
        if (!http.Request.Cookies.TryGetValue(Cookie, out var value) || string.IsNullOrEmpty(value))
        {
            return false;
        }

        string[] parts;
        try
        {
            parts = http.RequestServices.GetRequiredService<IDataProtectionProvider>().CreateProtector(Purpose).Unprotect(value).Split('|');
        }
        catch (CryptographicException)
        {
            return false;
        }

        if (parts.Length != 2 || !long.TryParse(parts[1], CultureInfo.InvariantCulture, out var expires)
            || DateTimeOffset.FromUnixTimeSeconds(expires) <= http.RequestServices.GetRequiredService<TimeProvider>().GetUtcNow())
        {
            return false;
        }

        var state = await http.RequestServices.GetRequiredService<IServerSettings>().Setup(http.RequestAborted);
        return !state.Done && state.Epoch == parts[0];
    }

    private static IResult Locked(HttpContext http, TimeSpan wait)
    {
        var seconds = (int)Math.Ceiling(wait.TotalSeconds);
        http.Response.Headers.RetryAfter = seconds.ToString(CultureInfo.InvariantCulture);
        return Problem(StatusCodes.Status429TooManyRequests, $"Too many wrong setup keys. Try again in {seconds} seconds.");
    }

    internal static IResult Unavailable(HttpContext http, Exception e)
    {
        http.RequestServices.GetRequiredService<ILogger<SetupMode>>().LogWarning(e, "The setup cannot reach the database.");
        return Problem(StatusCodes.Status503ServiceUnavailable, "Tatl cannot reach its database. Try again in a moment.");
    }

    private static IResult Problem(int status, string title) => Results.Problem(statusCode: status, title: title);
}
