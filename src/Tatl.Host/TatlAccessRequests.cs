using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Mvc;
using Tatl.Core;

namespace Tatl.Host;

/// <summary>
/// A signed-in person without access asks for it, and an admin answers. The person is always the one of the login cookie:
/// nothing of a request comes from the body. The login and the name of a person are data; a page shows them as text only.
/// </summary>
public static class TatlAccessRequests
{
    public const int MaxOpen = 50;
    public const int CallsPerMinute = 5;
    private const string RateLimit = "access-request";

    public static void AddTatlAccessRequests(this WebApplicationBuilder builder) => builder.Services.AddRateLimiter(options =>
    {
        options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
        options.AddPolicy(RateLimit, context =>
        {
            var caller = TatlAuth.TryCaller(context.User);
            return RateLimitPartition.GetFixedWindowLimiter((caller?.Provider, caller?.UserId), _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = CallsPerMinute,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0,
            });
        });
    });

    public static void MapTatlAccessRequests(this WebApplication app)
    {
        var own = app.MapGroup("/api/access-request").RequireAuthorization(TatlAuth.SignedInPolicy).RequireRateLimiting(RateLimit);

        own.MapGet("", async (HttpContext context, [FromServices] IUserStore store, CancellationToken ct) =>
        {
            var caller = context.Caller();
            return (await store.Get(caller.Provider, caller.UserId, ct))?.Status switch
            {
                UserStatus.Active => Results.Conflict(),
                UserStatus.Requested or UserStatus.Declined => State("asked"),
                UserStatus.Blocked => State("blocked"), // the page then has no button
                _ => State("none"),
            };
        });

        own.MapPost("", async (HttpContext context, [FromServices] IUserStore store, TimeProvider time, CancellationToken ct) =>
        {
            var caller = context.Caller();
            switch ((await store.Get(caller.Provider, caller.UserId, ct))?.Status)
            {
                case UserStatus.Active:
                    return Results.Conflict();
                case UserStatus.Blocked:
                    return Results.StatusCode(StatusCodes.Status403Forbidden);
                case UserStatus.Requested or UserStatus.Declined:
                    return State("asked");
            }

            // CallerIdentity.DisplayName is the GitHub login name.
            var user = new AppUser(caller.Provider, caller.UserId, caller.DisplayName, TatlAuth.FullName(context.User),
                UserRole.User, UserStatus.Requested, time.GetUtcNow());
            return await store.Request(user, MaxOpen, ct)
                ? State("asked")
                : Results.Json(new { reason = "too-many" }, statusCode: StatusCodes.Status503ServiceUnavailable);
        });

        var all = app.MapGroup("/api/access-requests").RequireAuthorization(TatlAuth.AdminPolicy);

        all.MapGet("", async ([FromServices] IUserStore store, CancellationToken ct) =>
            Results.Json((await store.List(ct))
                .Where(u => u.Status == UserStatus.Requested)
                .Select(u => new { provider = u.Provider, id = u.UserId, login = u.Login, name = u.DisplayName, date = u.CreatedAt })));

        all.MapPost("/{provider}/{userId}", async (string provider, string userId, AccessAnswer answer,
            [FromServices] IUserStore store, UserAccess users, PersonActions actions, CancellationToken ct) =>
        {
            if (answer.Add is not { } add)
            {
                return Results.BadRequest();
            }

            IResult? refused = null;
            using var entered = add ? actions.TryEnter(provider, userId, PersonAction.GiveAccess, out refused) : null;
            if (refused is not null)
            {
                return refused;
            }

            if (await store.Get(provider, userId, ct) is not { Status: UserStatus.Requested } user)
            {
                return Results.NotFound();
            }

            if (add)
            {
                await store.Add(user with { Role = UserRole.User, Status = UserStatus.Active }, ct);
            }
            else
            {
                await store.SetStatus(provider, userId, UserStatus.Declined, ct);
            }

            await users.Reload(CancellationToken.None);
            return Results.NoContent();
        });
    }

    private static IResult State(string state) => Results.Json(new { state });
}

public sealed record AccessAnswer(bool? Add);
