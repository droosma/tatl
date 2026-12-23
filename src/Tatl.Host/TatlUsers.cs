using System.Net;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc;
using Tatl.Core;

namespace Tatl.Host;

public sealed record GitHubUser(string Id, string Login, string? Name);

public interface IGitHubUsers
{
    /// <summary>The GitHub account of the type User with this login, or null. Throws <see cref="GitHubUnavailableException"/> when GitHub gives no answer.</summary>
    Task<GitHubUser?> Find(string login, CancellationToken ct);
}

public sealed class GitHubUnavailableException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>The public user lookup of GitHub, without a token.</summary>
public sealed partial class GitHubUsers(HttpClient http) : IGitHubUsers
{
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(10);

    private sealed record Account(
        [property: JsonPropertyName("id")] long Id,
        [property: JsonPropertyName("login")] string? Login,
        [property: JsonPropertyName("name")] string? Name,
        [property: JsonPropertyName("type")] string? Type);

    [GeneratedRegex(@"\A[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\z")]
    private static partial Regex ValidLogin();

    public async Task<GitHubUser?> Find(string login, CancellationToken ct)
    {
        // A login that GitHub cannot have never reaches the URL.
        if (!ValidLogin().IsMatch(login))
        {
            return null;
        }

        try
        {
            using var response = await http.GetAsync($"https://api.github.com/users/{login}", ct);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                return null;
            }

            if (response.StatusCode != HttpStatusCode.OK)
            {
                throw new GitHubUnavailableException($"GitHub answered {(int)response.StatusCode}.");
            }

            var account = await response.Content.ReadFromJsonAsync<Account>(ct);
            if (account is not { Id: > 0, Login.Length: > 0 })
            {
                throw new GitHubUnavailableException("GitHub answered without a user.");
            }

            return account.Type == "User"
                ? new GitHubUser(account.Id.ToString(System.Globalization.CultureInfo.InvariantCulture), account.Login, account.Name)
                : null;
        }
        catch (Exception e) when (e is HttpRequestException or System.Text.Json.JsonException
            || (e is OperationCanceledException && !ct.IsCancellationRequested)) // the timeout
        {
            throw new GitHubUnavailableException("GitHub cannot be reached.", e);
        }
    }
}

/// <summary>The people who may enter, for an admin. A person is a user with the status active or blocked.</summary>
public static class TatlUsers
{
    public sealed record AddBody(string? Login);
    public sealed record ChangeBody(string? Role, string? Status);

    public static void AddTatlUsers(this WebApplicationBuilder builder)
    {
        builder.Services.AddSingleton<PersonActions>();
        // A factory: without a database (Development) the stores are missing, and only a call may notice that.
        builder.Services.AddScoped(sp => ActivatorUtilities.CreateInstance<UserDataCleaner>(sp));
        builder.Services.AddHttpClient<IGitHubUsers, GitHubUsers>(http =>
            {
                http.Timeout = GitHubUsers.Timeout;
                http.DefaultRequestHeaders.UserAgent.ParseAdd("Tatl");
                http.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
            })
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false })
            .RemoveAllLoggers(); // the default loggers write the URL, and the URL holds the login
    }

    public static void MapTatlUsers(this WebApplication app)
    {
        var group = app.MapGroup("/api/users").RequireAuthorization(TatlAuth.AdminPolicy);

        group.MapGet("", async (HttpContext context, [FromServices] IUserStore store) =>
        {
            var caller = context.Caller();
            return Results.Ok((await store.List(context.RequestAborted)).Where(IsPerson).Select(u => View(u, caller)));
        });

        group.MapPost("", async (AddBody body, HttpContext context, [FromServices] IUserStore store, IGitHubUsers gitHub,
            UserAccess access, PersonActions actions, TimeProvider time, ILogger<AddBody> log) =>
        {
            var ct = context.RequestAborted;
            var caller = context.Caller();
            GitHubUser? found;
            try
            {
                found = await gitHub.Find(body.Login ?? "", ct);
            }
            catch (GitHubUnavailableException e)
            {
                log.LogWarning(e, "User {AdminId} could not add a person: GitHub is unavailable.", caller.UserId);
                return Reason("github-unavailable", StatusCodes.Status503ServiceUnavailable);
            }

            if (found is null)
            {
                return Reason("not-found", StatusCodes.Status404NotFound);
            }

            using var entered = actions.TryEnter(TatlAuth.GitHubProvider, found.Id, PersonAction.GiveAccess, out var refused);
            if (entered is null)
            {
                return refused!;
            }

            var existed = await store.Get(TatlAuth.GitHubProvider, found.Id, ct) is not null;
            await store.Add(new AppUser(TatlAuth.GitHubProvider, found.Id, found.Login, found.Name, UserRole.User, UserStatus.Active, time.GetUtcNow()), ct);
            await access.Reload(CancellationToken.None);
            log.LogInformation("User {AdminId} added user {UserId}.", caller.UserId, found.Id);

            var view = View((await store.Get(TatlAuth.GitHubProvider, found.Id, ct))!, caller);
            return existed ? Results.Ok(view) : Results.Created($"/api/users/{TatlAuth.GitHubProvider}/{found.Id}", view);
        });

        group.MapPatch("/{provider}/{userId}", async (string provider, string userId, ChangeBody body, HttpContext context,
            [FromServices] IUserStore store, UserAccess access, PersonActions actions, ILogger<ChangeBody> log) =>
        {
            UserRole? role = body.Role?.ToLowerInvariant() switch { "admin" => UserRole.Admin, "user" => UserRole.User, _ => null };
            UserStatus? status = body.Status switch { "active" => UserStatus.Active, "blocked" => UserStatus.Blocked, _ => null };
            // Exactly one of the two, with a known value.
            if ((body.Role is null) == (body.Status is null) || (role is null && status is null))
            {
                return Results.BadRequest();
            }

            var ct = context.RequestAborted;
            var caller = context.Caller();
            // Only the status active gives access.
            IResult? refused = null;
            using var entered = status == UserStatus.Active ? actions.TryEnter(provider, userId, PersonAction.GiveAccess, out refused) : null;
            if (refused is not null)
            {
                return refused;
            }

            if (await store.Get(provider, userId, ct) is not { } person || !IsPerson(person))
            {
                return Reason("not-found", StatusCodes.Status404NotFound);
            }

            var change = role is { } r
                ? await store.SetRole(provider, userId, r, ct)
                : await store.SetStatus(provider, userId, status!.Value, ct);
            switch (change)
            {
                case UserChange.NotFound:
                    return Reason("not-found", StatusCodes.Status404NotFound);
                case UserChange.LastAdmin:
                    return Reason("last-admin", StatusCodes.Status409Conflict);
            }

            await access.Reload(CancellationToken.None);
            log.LogInformation("User {AdminId} set {Field} of user {UserId} to {Value}.",
                caller.UserId, role is null ? "status" : "role", userId, (object?)role ?? status);
            return Results.Ok(View((await store.Get(provider, userId, ct))!, caller));
        });

        // Deletes everything of a blocked person, and then the person.
        group.MapDelete("/{provider}/{userId}/data", async (string provider, string userId, HttpContext context,
            [FromServices] IUserStore store, [FromServices] UserDataCleaner cleaner, PersonActions actions, ILogger<UserDataCleaner> log) =>
        {
            // Held from before the status is read until the clear ends, so nobody gives this person access meanwhile.
            using var entered = actions.TryEnter(provider, userId, PersonAction.Clear, out var refused);
            if (entered is null)
            {
                return refused!;
            }

            if (await store.Get(provider, userId, context.RequestAborted) is not { } person || !IsPerson(person))
            {
                return Reason("not-found", StatusCodes.Status404NotFound);
            }

            if (person.Status != UserStatus.Blocked)
            {
                return Reason("not-blocked", StatusCodes.Status409Conflict);
            }

            // A caller that goes away does not stop the clear halfway.
            await cleaner.Clear(new TenantId(person.Provider, person.UserId), CancellationToken.None);
            log.LogInformation("User {AdminId} cleared the data of user {UserId}.", context.Caller().UserId, person.UserId);
            return Results.NoContent();
        });
    }

    private static bool IsPerson(AppUser u) => u.Status is UserStatus.Active or UserStatus.Blocked;

    private static IResult Reason(string reason, int status) => Results.Json(new { reason }, statusCode: status);

    private static object View(AppUser u, CallerIdentity caller) => new
    {
        provider = u.Provider,
        id = u.UserId,
        login = u.Login,
        name = u.DisplayName,
        role = u.Role,
        status = u.Status == UserStatus.Active ? "active" : "blocked",
        isMe = u.Provider == caller.Provider && u.UserId == caller.UserId,
    };
}
