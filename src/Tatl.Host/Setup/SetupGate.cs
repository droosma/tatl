using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using Microsoft.AspNetCore.HostFiltering;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Primitives;
using Tatl.Core;

namespace Tatl.Host;

public interface IOwnAddresses
{
    IReadOnlyCollection<IPAddress> Get();
}

public sealed class OwnAddresses(TimeProvider time) : IOwnAddresses
{
    private readonly object gate = new();
    private (IReadOnlyCollection<IPAddress> List, DateTimeOffset At)? cached;

    public IReadOnlyCollection<IPAddress> Get()
    {
        var now = time.GetUtcNow();
        lock (gate)
        {
            if (cached is { } c && now - c.At < TimeSpan.FromSeconds(30))
            {
                return c.List;
            }

            List<IPAddress> list = [IPAddress.Loopback, IPAddress.IPv6Loopback];
            try
            {
                list.AddRange(NetworkInterface.GetAllNetworkInterfaces()
                    .SelectMany(i => i.GetIPProperties().UnicastAddresses.Select(a => a.Address)));
            }
            catch (NetworkInformationException)
            {
                // Only the loopback addresses count then: a visit on another address is not direct.
            }

            cached = (list, now);
            return list;
        }
    }
}

/// <summary>
/// The gate of an install that is set up in the browser. While the setup is open, only a direct visit reaches it.
/// Afterwards only the saved proxy and loopback reach Tatl. It runs before the forwarded headers, so it sees the real peer.
/// </summary>
public static class SetupGate
{
    public const string Path = "/setup";
    /// <summary>The setup page calls Tatl at its public name, to see if that arrives. The other pages call no other origin.</summary>
    private const string PagePolicy = "default-src 'self'; connect-src 'self' https:; frame-ancestors 'none'";
    private static readonly string[] AssetExtensions = [".css", ".js", ".svg", ".png", ".ico", ".woff2", ".webp"];

    public static void AddSetupGate(this WebApplicationBuilder builder)
    {
        builder.Services.TryAddSingleton(TimeProvider.System);
        builder.Services.TryAddSingleton<IOwnAddresses, OwnAddresses>();
        builder.Services.AddSingleton<SetupMode>();
        builder.Services.AddSingleton<SetupLockout>();
        builder.Services.AddSingleton<SetupProgress>();
        builder.Services.AddSingleton<SetupTickets>();
        if (SetupMode.Applies(builder.Configuration))
        {
            // The request log of the host has the query, and the query of the setup sign-in has the ticket.
            builder.Logging.AddFilter("Microsoft.AspNetCore.Hosting.Diagnostics", LogLevel.Warning);
        }

        builder.Services.AddHttpClient<IGitHubAppCheck, GitHubAppCheck>(http =>
            {
                http.Timeout = GitHubAppCheck.Timeout;
                http.MaxResponseContentBufferSize = 64 * 1024;
                http.DefaultRequestHeaders.UserAgent.ParseAdd("Tatl");
                http.DefaultRequestHeaders.Accept.ParseAdd("application/json");
            })
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false });

        // The gate checks the host itself, because the address of this machine is a valid host only while the setup is open.
        var config = builder.Configuration;
        builder.Services.PostConfigure<HostFilteringOptions>(options =>
        {
            if (SetupMode.Applies(config))
            {
                options.AllowedHosts = ["*"];
            }
        });
    }

    public static void UseSetupGate(this WebApplication app)
    {
        if (!SetupMode.Applies(app.Configuration))
        {
            return;
        }

        var mode = app.Services.GetRequiredService<SetupMode>();
        var own = app.Services.GetRequiredService<IOwnAddresses>();
        var progress = app.Services.GetRequiredService<SetupProgress>();
        var webDir = WebDir(app);
        IFileProvider files = Directory.Exists(webDir) ? new PhysicalFileProvider(webDir) : new NullFileProvider();

        app.Use(async (context, next) =>
        {
            var request = context.Request;
            var ct = context.RequestAborted;
            var (status, storedProxy) = await mode.Read(ct);
            var open = status == SetupStatus.Open;
            var peer = context.Connection.RemoteIpAddress is { } raw ? Plain(raw) : null;
            var explicitProxies = ExplicitProxies(app.Configuration);

            if (!open)
            {
                IReadOnlyCollection<IPAddress> saved = explicitProxies.Count > 0 ? explicitProxies : storedProxy is null ? [] : [storedProxy];
                if (peer is null || (!IPAddress.IsLoopback(peer) && !saved.Contains(peer)))
                {
                    context.Response.StatusCode = StatusCodes.Status403Forbidden;
                    return;
                }
            }

            // The one setup address that may come through the proxy.
            if (open && await progress.TryArrive(context))
            {
                return;
            }

            IReadOnlyList<IPAddress> proxies = storedProxy is null ? explicitProxies : [.. explicitProxies, storedProxy];
            var direct = open && IsDirect(request, peer, own.Get(), proxies);
            if (!IsAllowedHost(request, app.Configuration, open ? own.Get() : null))
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }

            if (request.Path.Equals("/health", StringComparison.OrdinalIgnoreCase))
            {
                await next();
                return;
            }

            var setupPath = request.Path.StartsWithSegments(Path, StringComparison.OrdinalIgnoreCase);
            if (!open)
            {
                if (setupPath || request.Path.Equals("/setup.html", StringComparison.OrdinalIgnoreCase))
                {
                    context.Response.StatusCode = StatusCodes.Status404NotFound;
                    return;
                }

                await next();
                return;
            }

            // The sign-in of the setup runs at the public address, so it comes through the proxy.
            if (!direct && IsSignIn(request, peer, proxies))
            {
                await next();
                return;
            }

            if (direct && (setupPath || IsAsset(request, files)))
            {
                await next();
                return;
            }

            if (direct && IsPage(request))
            {
                context.Response.Redirect(Path);
                return;
            }

            await Results.Problem(statusCode: StatusCodes.Status503ServiceUnavailable, title: "setup not finished").ExecuteAsync(context);
        });

        app.MapGet(Path, (HttpContext http) =>
        {
            if (files.GetFileInfo("setup.html") is not { Exists: true, PhysicalPath: { } page })
            {
                return Results.NotFound();
            }

            http.Response.Headers.ContentSecurityPolicy = PagePolicy;
            return Results.File(page, "text/html; charset=utf-8");
        });
        app.MapSetupUnlock();
        app.MapSetupSteps();
        app.MapSetupFinish();
    }

    private static bool IsSignIn(HttpRequest request, IPAddress? peer, IReadOnlyList<IPAddress> proxies) =>
        HttpMethods.IsGet(request.Method) && peer is not null && (IPAddress.IsLoopback(peer) || proxies.Select(Plain).Contains(peer))
        && (request.Path.Equals(SetupFinish.SignInPath, StringComparison.OrdinalIgnoreCase)
            || request.Path.Equals(SetupFinish.CallbackPath, StringComparison.OrdinalIgnoreCase));

    /// <summary>The folder of the static files: web/, or Web:Dir.</summary>
    internal static string WebDir(WebApplication app) =>
        System.IO.Path.GetFullPath(app.Configuration["Web:Dir"] ?? "web", app.Environment.ContentRootPath);

    /// <summary>
    /// True for a visit that reached this machine without a proxy: a private, link-local or loopback peer that is not a proxy,
    /// no forwarded header, and a Host that is an address of this machine.
    /// </summary>
    internal static bool IsDirect(HttpRequest r, IPAddress? peer, IReadOnlyCollection<IPAddress> own, IReadOnlyCollection<IPAddress> proxies)
    {
        if (peer is null)
        {
            return false;
        }

        peer = Plain(peer);
        if (!(IPAddress.IsLoopback(peer) || IsPrivateOrLinkLocal(peer)) || proxies.Select(Plain).Contains(peer))
        {
            return false;
        }

        return !r.Headers.Keys.Any(IsForwardedHeader) && IsOwnHost(r.Host.Host, own);
    }

    private static bool IsForwardedHeader(string name) =>
        name.Equals("Forwarded", StringComparison.OrdinalIgnoreCase)
        || name.Equals("X-Real-IP", StringComparison.OrdinalIgnoreCase)
        || name.StartsWith("X-Forwarded-", StringComparison.OrdinalIgnoreCase)
        || name.StartsWith("X-Original-", StringComparison.OrdinalIgnoreCase);

    private static bool IsOwnHost(string host, IReadOnlyCollection<IPAddress> own)
    {
        if (host.Equals("localhost", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        if (!IPAddress.TryParse(host.Trim('[', ']'), out var address))
        {
            return false;
        }

        address = Plain(address);
        return IPAddress.IsLoopback(address) || own.Select(Plain).Contains(address);
    }

    /// <summary>The IPv4 form of a mapped address, and an IPv6 address without its zone.</summary>
    internal static IPAddress Plain(IPAddress address) =>
        address.IsIPv4MappedToIPv6 ? address.MapToIPv4()
        : address.AddressFamily == AddressFamily.InterNetworkV6 ? new IPAddress(address.GetAddressBytes())
        : address;

    private static bool IsPrivateOrLinkLocal(IPAddress address)
    {
        var b = address.GetAddressBytes();
        return address.AddressFamily == AddressFamily.InterNetworkV6
            ? address.IsIPv6LinkLocal || (b[0] & 0xFE) == 0xFC
            : b[0] == 10 || (b[0] == 172 && b[1] is >= 16 and <= 31) || (b[0] == 192 && b[1] == 168) || (b[0] == 169 && b[1] == 254);
    }

    /// <summary>The proxies that the environment sets. The stored proxy and the loopback default of TatlEdge are not in it.</summary>
    private static IReadOnlyList<IPAddress> ExplicitProxies(IConfiguration config)
    {
        var providers = ((IConfigurationRoot)config).Providers.Reverse().ToList();
        return [.. config.GetSection("ForwardedHeaders:KnownProxies").GetChildren()
            .Where(c => providers.FirstOrDefault(p => p.TryGet(c.Path, out _)) is not TatlStoredSettings.Provider && !string.IsNullOrEmpty(c.Value))
            .Select(c => Plain(IPAddress.Parse(c.Value!)))];
    }

    private static bool IsAllowedHost(HttpRequest request, IConfiguration config, IReadOnlyCollection<IPAddress>? own)
    {
        var allowed = config["AllowedHosts"]?.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries) ?? [];
        return allowed.Length == 0 || allowed.Contains("*")
            || (own is not null && IsOwnHost(request.Host.Host, own))
            || HostString.MatchesAny(request.Headers.Host.ToString(), [.. allowed.Select(h => new StringSegment(new HostString(h).ToUriComponent()))]);
    }

    private static bool IsRead(HttpRequest request) => HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method);

    private static bool IsPage(HttpRequest request) =>
        IsRead(request) && request.Headers.Accept.ToString().Contains("text/html", StringComparison.OrdinalIgnoreCase);

    /// <summary>A style, script, picture or font of the web folder. The service worker is not one the setup needs.</summary>
    private static bool IsAsset(HttpRequest request, IFileProvider files) =>
        IsRead(request) && request.Path.Value is { } path
        && !path.Equals("/sw.js", StringComparison.OrdinalIgnoreCase)
        && AssetExtensions.Contains(System.IO.Path.GetExtension(path), StringComparer.OrdinalIgnoreCase)
        && files.GetFileInfo(path).Exists;
}
