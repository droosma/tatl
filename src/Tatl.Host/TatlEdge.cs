using System.Net;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.HttpOverrides;

namespace Tatl.Host;

/// <summary>What sits between the browser and the app: forwarded headers from a tunnel, HSTS, the Origin check and security headers.</summary>
public static class TatlEdge
{
    private const string ProxiesKey = "ForwardedHeaders:KnownProxies";
    private static readonly string[] StateChanging = ["POST", "PUT", "PATCH", "DELETE"];

    /// <summary>The proxies whose X-Forwarded-* headers are trusted. Default: loopback.</summary>
    public static IReadOnlyList<IPAddress> KnownProxies(IConfiguration config) =>
        config.GetSection(ProxiesKey).Get<string[]>() is { Length: > 0 } list
            ? [.. list.Select(IPAddress.Parse)]
            : [IPAddress.Loopback, IPAddress.IPv6Loopback];

    /// <summary>Startup check: with the fake login on, a non-loopback proxy could make a remote caller look local.</summary>
    public static void ThrowIfFakeLoginExposed(IConfiguration config)
    {
        if (KnownProxies(config).Any(p => !IPAddress.IsLoopback(p)))
        {
            throw new InvalidOperationException($"Auth:FakeLogin:Enabled cannot be used when {ProxiesKey} has a non-loopback address.");
        }
    }

    public static void UseTatlEdge(this WebApplication app)
    {
        var options = new ForwardedHeadersOptions { ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto };
        options.KnownIPNetworks.Clear();
        options.KnownProxies.Clear();
        foreach (var proxy in KnownProxies(app.Configuration))
        {
            options.KnownProxies.Add(proxy);
        }

        app.UseForwardedHeaders(options);
        if (!app.Environment.IsDevelopment())
        {
            app.UseHsts();
        }

        var setup = app.Services.GetRequiredService<SetupMode>();
        var own = app.Services.GetRequiredService<IOwnAddresses>();
        app.Use(async (context, next) =>
        {
            var request = context.Request;
            // The sign-in form of an open setup comes from the setup page at the home address, and from nowhere else.
            var fromSetupPage = HttpMethods.IsPost(request.Method)
                && request.Path.Equals(SetupFinish.SignInPath, StringComparison.OrdinalIgnoreCase)
                && await setup.IsOpen(context.RequestAborted);
            if (StateChanging.Contains(request.Method, StringComparer.OrdinalIgnoreCase)
                && !(fromSetupPage ? SetupGate.IsHomeOrigin(request.Headers.Origin.ToString(), own.Get()) : IsSameOrigin(request)))
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }

            context.Response.OnStarting(() =>
            {
                var headers = context.Response.Headers;
                if (!headers.ContainsKey("Content-Security-Policy")) // the HTML download sets its own policy (HtmlOutput.Csp and sandbox)
                    headers.ContentSecurityPolicy = "default-src 'self'; frame-ancestors 'none'";
                headers.XContentTypeOptions = "nosniff";
                if (!headers.ContainsKey("Referrer-Policy")) // the setup page sets its own, see SetupGate
                    headers["Referrer-Policy"] = "same-origin";
                return Task.CompletedTask;
            });
            await next();
        });
    }

    /// <summary>True when Origin is absent or equals {scheme}://{host}. Call it after the forwarded headers are applied.</summary>
    internal static bool IsSameOrigin(HttpRequest request) =>
        !request.Headers.TryGetValue("Origin", out var origin) || origin.Count == 0
        || string.Equals(origin.ToString(), $"{request.Scheme}://{request.Host}", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// True for a direct local call: loopback remote address and no proxy headers. The forwarded-headers middleware
    /// moves X-Forwarded-* to X-Original-*, so both are checked. A null address (Unix socket, in-memory test server)
    /// is local only on the test server: a socket proxy could hide a remote caller.
    /// </summary>
    internal static bool IsDirectLoopback(HttpContext context) =>
        (context.Connection.RemoteIpAddress is null
            ? context.RequestServices.GetService<IServer>()?.GetType().Name == "TestServer"
            : IPAddress.IsLoopback(context.Connection.RemoteIpAddress))
        && !context.Request.Headers.Keys.Any(k => k.StartsWith("X-Forwarded-", StringComparison.OrdinalIgnoreCase)
            || k.StartsWith("X-Original-", StringComparison.OrdinalIgnoreCase));
}
