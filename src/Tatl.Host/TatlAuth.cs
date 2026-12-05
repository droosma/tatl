using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authentication.OAuth;
using Microsoft.AspNetCore.Authorization;
using Tatl.Core;

namespace Tatl.Host;

/// <summary>
/// Login: the app does GitHub OAuth itself and keeps a cookie session.
/// Routes: /.auth/login/github, /.auth/logout, /.auth/me. The user id is the immutable numeric GitHub id.
/// </summary>
public static class TatlAuth
{
    public const string GitHubProvider = "github";
    public const string AllowedPolicy = "Allowed";
    public static readonly TimeSpan CookieLifetime = TimeSpan.FromDays(90);

    private const string ProviderClaim = "tatl/provider";
    private const string UserIdClaim = "tatl/uid";
    private const string NameClaim = "tatl/name";

    public static void AddTatlAuth(this WebApplicationBuilder builder)
    {
        var config = builder.Configuration;
        if (FakeLoginEnabled(config) && !FakeLoginBuilt)
        {
            throw new InvalidOperationException("Auth:FakeLogin:Enabled needs a Debug build. A Release build has no fake login.");
        }

        if (FakeLoginEnabled(config) && !builder.Environment.IsDevelopment())
        {
            throw new InvalidOperationException("Auth:FakeLogin:Enabled is allowed only in the Development environment.");
        }

        if (FakeLoginEnabled(config))
        {
            TatlEdge.ThrowIfFakeLoginExposed(config);
        }

        var auth = builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
            .AddCookie(options =>
            {
                // __Host- makes the browser require Secure, Path=/ and no Domain. Sessions under the old name sign in again once.
                options.Cookie.Name = "__Host-tatl.auth";
                options.Cookie.Path = "/";
                options.Cookie.HttpOnly = true;
                options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
                options.Cookie.SameSite = SameSiteMode.Lax;
                options.ExpireTimeSpan = CookieLifetime;
                options.SlidingExpiration = true;

                // No login page: a challenge is 401 and a forbid is 403 on every path, never a redirect.
                options.Events.OnRedirectToLogin = context => SetStatus(context.Response, StatusCodes.Status401Unauthorized);
                options.Events.OnRedirectToAccessDenied = context => SetStatus(context.Response, StatusCodes.Status403Forbidden);
            });

        // GitHub is enabled only when its client id and secret are set.
        if (config["Auth:GitHub:ClientId"] is { Length: > 0 } id && config["Auth:GitHub:ClientSecret"] is { Length: > 0 } secret)
        {
            auth.AddGitHub(GitHubProvider, options =>
            {
                options.ClientId = id;
                options.ClientSecret = secret;
                options.Events.OnTicketReceived = SignInAsGitHub;
                options.Events.OnRemoteFailure = LoginFailed;
            });
        }

        builder.Services.AddSingleton(AllowList.Parse(config["Auth:AllowedUsers"]));
        builder.Services.AddAuthorizationBuilder().AddPolicy(AllowedPolicy, policy =>
            policy.AddAuthenticationSchemes(CookieAuthenticationDefaults.AuthenticationScheme)
                .AddRequirements(new AllowedRequirement()));
        builder.Services.AddSingleton<IAuthorizationHandler, AllowedHandler>();
    }

    public static void MapTatlAuth(this WebApplication app)
    {
        var fakeLogin = FakeLoginEnabled(app.Configuration);

        app.MapGet("/.auth/login/{provider}", async (string provider, HttpContext context, IAuthenticationSchemeProvider schemes) =>
        {
            if (provider != GitHubProvider || (!fakeLogin && await schemes.GetSchemeAsync(provider) is null))
            {
                return Results.NotFound();
            }

            if (!TryLocalRedirect(context.Request.Query["post_login_redirect_uri"], out var target))
            {
                return Results.BadRequest();
            }

#if DEBUG
            if (fakeLogin)
            {
                if (!TatlEdge.IsDirectLoopback(context))
                {
                    return Results.NotFound();
                }

                // Development only (checked at startup), not in a Release build: sign in as any user.
                var query = context.Request.Query;
                var principal = Principal(provider, query["userId"].FirstOrDefault() ?? "1", query["userDetails"].FirstOrDefault() ?? "dev-user");
                await context.SignInAsync(principal, new AuthenticationProperties { IsPersistent = true });
                return Results.Redirect(target);
            }
#endif

            return Results.Challenge(new AuthenticationProperties { RedirectUri = target }, [provider]);
        });

        // Logout changes state, so it is a POST. GET only redirects back.
        app.MapPost("/.auth/logout", async (HttpContext context) =>
        {
            if (!TryLocalRedirect(context.Request.Query["post_logout_redirect_uri"], out var target))
            {
                return Results.BadRequest();
            }

            await context.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return Results.Redirect(target);
        });
        app.MapGet("/.auth/logout", () => Results.Redirect("/"));

        app.MapGet("/.auth/me", (HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            return TryCaller(context.User) is { } caller
                ? Results.Json(new { provider = caller.Provider, userId = caller.UserId, displayName = caller.DisplayName })
                : Results.Unauthorized();
        });
    }

    /// <summary>The identity of the signed-in user. Use it in endpoints behind the Allowed policy.</summary>
    public static CallerIdentity Caller(this HttpContext context) =>
        TryCaller(context.User) ?? throw new InvalidOperationException("No signed-in user. Put the endpoint behind the Allowed policy.");

    /// <summary>The identity from the login cookie, or null. Request headers are never read.</summary>
    public static CallerIdentity? TryCaller(ClaimsPrincipal user) =>
        user.FindFirst(ProviderClaim)?.Value is { Length: > 0 } provider && user.FindFirst(UserIdClaim)?.Value is { Length: > 0 } userId
            ? new CallerIdentity(provider, userId, user.FindFirst(NameClaim)?.Value)
            : null;

    /// <summary>Accepts a same-site path that starts with one "/" and has no control characters or "\". No value means "/".</summary>
    public static bool TryLocalRedirect(string? value, out string target)
    {
        target = "/";
        if (string.IsNullOrEmpty(value))
        {
            return true;
        }

        if (value[0] != '/' || (value.Length > 1 && value[1] is '/' or '\\') || value.Any(c => char.IsControl(c) || c == '\\'))
        {
            return false;
        }

        target = value;
        return true;
    }

    private static bool FakeLoginEnabled(IConfiguration config) => config.GetValue<bool>("Auth:FakeLogin:Enabled");

    /// <summary>The fake login exists only in a Debug build. A Release build refuses to start with it on.</summary>
    public const bool FakeLoginBuilt =
#if DEBUG
        true;
#else
        false;
#endif

    private static ClaimsPrincipal Principal(string provider, string userId, string? name) =>
        new(new ClaimsIdentity(
            name is null
                ? [new Claim(ProviderClaim, provider), new Claim(UserIdClaim, userId)]
                : [new Claim(ProviderClaim, provider), new Claim(UserIdClaim, userId), new Claim(NameClaim, name)],
            CookieAuthenticationDefaults.AuthenticationScheme));

    /// <summary>Replaces the GitHub claims with the numeric id and a display name, and makes the cookie persistent.</summary>
    private static Task SignInAsGitHub(TicketReceivedContext context)
    {
        if (context.Principal?.FindFirst(ClaimTypes.NameIdentifier)?.Value is not { Length: > 0 } userId)
        {
            context.Fail("The github login returned no user id.");
            return Task.CompletedTask;
        }

        context.Principal = Principal(GitHubProvider, userId, context.Principal.FindFirst(ClaimTypes.Name)?.Value);
        context.Properties!.IsPersistent = true;
        return Task.CompletedTask;
    }

    private static Task LoginFailed(RemoteFailureContext context)
    {
        context.HttpContext.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(TatlAuth))
            .LogWarning(context.Failure, "Login with {Scheme} failed.", context.Scheme.Name);
        context.Response.Redirect("/");
        context.HandleResponse();
        return Task.CompletedTask;
    }

    private static Task SetStatus(HttpResponse response, int status)
    {
        response.StatusCode = status;
        return Task.CompletedTask;
    }

    private sealed class AllowedRequirement : IAuthorizationRequirement;

    /// <summary>Succeeds only for Allowed. The policy evaluator then answers 401 without a login and 403 with one.</summary>
    private sealed class AllowedHandler(AllowList allowList) : AuthorizationHandler<AllowedRequirement>
    {
        protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, AllowedRequirement requirement)
        {
            if (allowList.Check(TryCaller(context.User)) == Access.Allowed)
            {
                context.Succeed(requirement);
            }

            return Task.CompletedTask;
        }
    }
}
