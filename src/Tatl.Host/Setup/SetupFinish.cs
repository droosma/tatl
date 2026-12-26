using System.Collections.Concurrent;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http.Features;
using Tatl.Core;

namespace Tatl.Host;

/// <summary>The one-time tickets of the setup sign-in. They are kept in memory only, and a new epoch ends them.</summary>
public sealed class SetupTickets(TimeProvider time)
{
    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(10);
    private readonly ConcurrentDictionary<string, Entry> tickets = new();

    private sealed record Entry(string Epoch, DateTimeOffset Until, string Page);

    /// <summary><paramref name="page"/> is the setup page that asked, where a failed sign-in goes back to.</summary>
    public string Issue(string epoch, string page = SetupGate.Path)
    {
        foreach (var (old, entry) in tickets)
        {
            if (entry.Until <= time.GetUtcNow() || entry.Epoch != epoch)
            {
                tickets.TryRemove(old, out _);
            }
        }

        var ticket = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
        tickets[ticket] = new Entry(epoch, time.GetUtcNow() + Lifetime, page);
        return ticket;
    }

    /// <summary>The page of a ticket that is still good, or null. It does not use the ticket.</summary>
    public string? Page(string ticket, string epoch) =>
        tickets.TryGetValue(ticket, out var entry) && Good(entry, epoch) ? entry.Page : null;

    public bool Take(string ticket, string epoch) => tickets.TryRemove(ticket, out var entry) && Good(entry, epoch);

    private bool Good(Entry entry, string epoch) => entry.Epoch == epoch && entry.Until > time.GetUtcNow();
}

/// <summary>
/// The last step of the browser setup. POST /setup/finish starts the host again, so that GitHub, the proxy and the host name
/// are active. POST /setup/ticket gives a ticket and the address
/// that takes it in a form POST. That sign-in makes its person the admin and ends the setup.
/// </summary>
public static class SetupFinish
{
    public const string SignInPath = SetupGate.Path + "/signin";
    /// <summary>The callback path of the GitHub handler.</summary>
    public const string CallbackPath = "/signin-github";
    public const string AfterSetup = "/settings.html#connections";

    internal const string Cancelled = "The sign-in at GitHub was cancelled. Start it again when you are ready.";
    internal const string GitHubFailed = "GitHub could not sign you in. Check the client id, the client secret and the callback address, then try again.";
    internal const string Expired = "That sign-in link was used before or is older than 10 minutes. Start the sign-in again.";
    internal const string NoDatabase = "Tatl could not reach its database at the last step. Nobody became admin. Try again in a moment.";

    private const string TicketItem = "tatl/setup-ticket";
    private const string PageItem = "tatl/setup-page";
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(10);
    private const long LargestForm = 4096;

    public static void MapSetupFinish(this WebApplication app)
    {
        app.MapPost("/setup/finish", Finish).RequireSetupCookie();
        app.MapPost("/setup/ticket", Ticket).RequireSetupCookie();
        app.MapPost(SignInPath, SignIn);
    }

    private static Task<IResult> Finish(HttpContext http, SetupProgress progress, IHostApplicationLifetime lifetime, IHostEnvironment environment) =>
        SetupSteps.Guard(http, async (settings, ct) =>
        {
            if ((await progress.Read(settings, ct)).Next != "signin")
            {
                return NotYet();
            }

            // The answer goes out first. The service manager starts the host again.
            http.Response.OnCompleted(() =>
            {
                lifetime.StopApplication();
                return Task.CompletedTask;
            });
            return Results.Ok(new { restart = environment.IsDevelopment() ? "manual" : "automatic" });
        });

    private static Task<IResult> Ticket(HttpContext http, SetupProgress progress, SetupTickets tickets) =>
        SetupSteps.Guard(http, async (settings, ct) =>
        {
            var view = await progress.Read(settings, ct);
            if (view.Next != "signin")
            {
                return NotYet();
            }

            if (!view.Active)
            {
                return Results.Problem(statusCode: StatusCodes.Status409Conflict, title: "Tatl must start again before you can sign in.");
            }

            var state = await settings.Setup(ct);
            var ticket = tickets.Issue(state.Epoch!, $"{http.Request.Scheme}://{http.Request.Host}{SetupGate.Path}");
            progress.SignInFailed(null);
            http.Response.Headers.CacheControl = "no-store";
            return Results.Ok(new { address = $"{view.PublicAddress}{SignInPath}", ticket });
        });

    private static Task<IResult> SignIn(HttpContext http, SetupTickets tickets, IAuthenticationSchemeProvider schemes) =>
        SetupSteps.Guard(http, async (settings, ct) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var ticket = await PostedTicket(http, ct);
            if (ticket is null || (await settings.Setup(ct)).Epoch is not { } epoch || tickets.Page(ticket, epoch) is not { } page
                || await schemes.GetSchemeAsync(TatlAuth.GitHubProvider) is null)
            {
                return Results.Text("This sign-in link does not work any more. Go back to the setup page on your home network and start again.",
                    statusCode: StatusCodes.Status400BadRequest);
            }

            var properties = new AuthenticationProperties { RedirectUri = "/" };
            properties.Items[TicketItem] = ticket;
            properties.Items[PageItem] = page;
            await http.ChallengeAsync(TatlAuth.GitHubProvider, properties);
            if (http.Response.StatusCode == StatusCodes.Status302Found)
            {
                // The browser leaves the POST behind: it asks for the next address with GET.
                http.Response.StatusCode = StatusCodes.Status303SeeOther;
            }

            return Results.Empty;
        });

    /// <summary>The field "ticket" of the posted form, or null. Anybody can post here, so the form is small.</summary>
    private static async Task<string?> PostedTicket(HttpContext http, CancellationToken ct)
    {
        if (http.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } body)
        {
            body.MaxRequestBodySize = LargestForm;
        }

        if (!http.Request.HasFormContentType)
        {
            return null;
        }

        try
        {
            return (await http.Request.ReadFormAsync(ct))["ticket"].FirstOrDefault();
        }
        catch (Exception e) when (e is IOException or InvalidDataException)
        {
            return null;
        }
    }

    /// <summary>
    /// Called when GitHub says who signed in. Without a ticket nothing happens. With a good ticket the person becomes the admin
    /// and the setup is done. After the setup the person signs in as anybody else does.
    /// </summary>
    internal static async Task SignedIn(TicketReceivedContext context, CallerIdentity caller, string? displayName)
    {
        var properties = context.Properties;
        if (properties is null || !properties.Items.TryGetValue(TicketItem, out var ticket))
        {
            return;
        }

        properties.Items.TryGetValue(PageItem, out var page);
        properties.Items.Remove(TicketItem);
        properties.Items.Remove(PageItem);
        var http = context.HttpContext;
        var services = http.RequestServices;
        var log = services.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(SetupFinish));
        try
        {
            var settings = new SetupSteps.BoundedSettings(services.GetRequiredService<IServerSettings>(), Limit);
            var state = await settings.Setup(http.RequestAborted);
            if (state.Done)
            {
                return;
            }

            if (ticket is null || state.Epoch is null || !services.GetRequiredService<SetupTickets>().Take(ticket, state.Epoch))
            {
                Back(http, page, Expired);
                context.HandleResponse();
                return;
            }

            var admin = new AppUser(caller.Provider, caller.UserId, caller.DisplayName, displayName,
                UserRole.Admin, UserStatus.Active, services.GetRequiredService<TimeProvider>().GetUtcNow());
            if (!await settings.FinishSetup(admin, state.Epoch, http.RequestAborted))
            {
                return;
            }
        }
        catch (Exception e) when (!http.RequestAborted.IsCancellationRequested)
        {
            log.LogWarning(e, "The last step of the setup failed.");
            Back(http, page, NoDatabase);
            context.HandleResponse();
            return;
        }

        services.GetRequiredService<SetupMode>().Invalidate();
        context.ReturnUri = AfterSetup;
        try
        {
            await services.GetRequiredService<UserAccess>().Reload(http.RequestAborted);
        }
        catch (Exception e) when (!http.RequestAborted.IsCancellationRequested)
        {
            log.LogWarning(e, "The setup is done, but the users cannot be read yet.");
        }
    }

    /// <summary>
    /// Sends a sign-in of the setup that did not work back to the setup page, with the reason. False for any other sign-in,
    /// and after the setup.
    /// </summary>
    internal static async Task<bool> Failed(HttpContext http, AuthenticationProperties? properties, string reason)
    {
        if (properties?.Items.ContainsKey(TicketItem) != true
            || await http.RequestServices.GetRequiredService<SetupMode>().Status(http.RequestAborted) == SetupStatus.Done)
        {
            return false;
        }

        properties.Items.TryGetValue(PageItem, out var page);
        Back(http, page, reason);
        return true;
    }

    private static void Back(HttpContext http, string? page, string reason)
    {
        http.RequestServices.GetRequiredService<SetupProgress>().SignInFailed(reason);
        http.Response.Redirect(page ?? SetupGate.Path);
    }

    private static IResult NotYet() =>
        Results.Problem(statusCode: StatusCodes.Status409Conflict, title: "Finish the steps before this one first.");
}
