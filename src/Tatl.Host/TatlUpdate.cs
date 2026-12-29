using System.Globalization;
using System.Net;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Tatl.Core;

namespace Tatl.Host;

public sealed record UpdateView(string? Current, string? Latest, bool Available, string? NotesUrl, bool Supported,
    string State, string? Step, string? From, string? To, string? Message);

public sealed record RunningRelease(string Version);

public static partial class TatlUpdate
{
    internal const string ClientName = "TatlUpdate";

    private const string Idle = "idle";
    private const string Running = "running";
    private const string Done = "done";
    private const string Failed = "failed";

    public static void AddTatlUpdate(this WebApplicationBuilder builder)
    {
        builder.Services.AddSingleton(new RunningRelease(ReleaseFolder.VersionAt(AppContext.BaseDirectory)));
        builder.Services.AddSingleton<LatestRelease>();
        builder.Services.AddSingleton<Updates>();
        builder.Services.AddHttpClient(ClientName, http =>
            {
                http.Timeout = GitHubUsers.Timeout;
                http.DefaultRequestHeaders.UserAgent.ParseAdd("Tatl");
                http.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
            })
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false });
    }

    public static void MapTatlUpdate(this WebApplication app)
    {
        var group = app.MapGroup("/api/update").RequireAuthorization(TatlAuth.AdminPolicy);

        group.MapGet("", async (HttpContext context, Updates updates) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            return Results.Json(await updates.View(context.RequestAborted));
        });

        group.MapPost("", (HttpContext context, Updates updates) => updates.Start(context.Caller(), context.RequestAborted));
    }

    [GeneratedRegex(@"\A[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}\z")]
    private static partial Regex ReleaseNumber();

    private static bool IsRelease(string version) => ReleaseNumber().IsMatch(version);

    private sealed class LatestRelease(IHttpClientFactory clients, TimeProvider time, ILogger<LatestRelease> log)
    {
        private static readonly TimeSpan AskEvery = TimeSpan.FromHours(1);

        private readonly SemaphoreSlim gate = new(1, 1);
        private DateTimeOffset? askedAt;
        private string? latest;

        private sealed record Release([property: JsonPropertyName("tag_name")] string? Tag);

        public async Task<string?> Get(CancellationToken ct)
        {
            await gate.WaitAsync(ct);
            try
            {
                var now = time.GetUtcNow();
                if (askedAt is not { } asked || now - asked >= AskEvery)
                {
                    latest = await Ask();
                    askedAt = now;
                }

                return latest;
            }
            finally
            {
                gate.Release();
            }
        }

        private async Task<string?> Ask()
        {
            try
            {
                using var http = clients.CreateClient(ClientName);
                using var response = await http.GetAsync("https://api.github.com/repos/droosma/tatl/releases/latest", CancellationToken.None);
                if (response.StatusCode != HttpStatusCode.OK)
                {
                    log.LogWarning("The newest release is not known: GitHub answered {Status}.", (int)response.StatusCode);
                    return null;
                }

                var tag = (await response.Content.ReadFromJsonAsync<Release>(CancellationToken.None))?.Tag;
                if (tag is ['v', .. var number] && IsRelease(number))
                {
                    return number;
                }

                log.LogWarning("The newest release is not known: GitHub named no release of the form v1.2.3.");
                return null;
            }
            catch (Exception e) when (e is HttpRequestException or JsonException or OperationCanceledException or InvalidOperationException)
            {
                log.LogWarning(e, "The newest release is not known: GitHub cannot be reached or read.");
                return null;
            }
        }
    }

    private sealed class Updates(RunningRelease release, LatestRelease newest, IConfiguration config, TimeProvider time, ILogger<Updates> log)
    {
        private static readonly TimeSpan PickUpTime = TimeSpan.FromMinutes(2);

        private readonly string requests = config["Update:RequestFolder"] ?? "/var/lib/tatl/requests";
        private readonly string stateFile = config["Update:StateFile"] ?? "/var/lib/tatl/update-state.json";
        private readonly string processes = config["Update:ProcFolder"] ?? "/proc";
        private readonly SemaphoreSlim starting = new(1, 1);

        private sealed record Progress(string State, string? Step = null, string? From = null, string? To = null, string? Message = null);

        private sealed record StateFile(string? State, string? Step, string? From, string? To, string? Message, int? Pid, long? Start);

        private string RequestFile => Path.Combine(requests, "update");

        private bool Supported => IsRelease(release.Version) && Directory.Exists(requests);

        public async Task<UpdateView> View(CancellationToken ct)
        {
            var supported = Supported;
            var latest = supported ? await newest.Get(ct) : null;
            return View(supported, latest, Read());
        }

        public async Task<IResult> Start(CallerIdentity caller, CancellationToken ct)
        {
            if (!Supported)
            {
                return Reason("not-supported", StatusCodes.Status503ServiceUnavailable);
            }

            var latest = await newest.Get(ct);
            await starting.WaitAsync(ct);
            try
            {
                if (Read().State == Running)
                {
                    return Reason("update-running", StatusCodes.Status409Conflict);
                }

                if (latest is not null && !IsHigher(latest))
                {
                    return Reason("already-current", StatusCodes.Status409Conflict);
                }

                try
                {
                    MakeRequest();
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                {
                    log.LogError(e, "User {Provider}:{UserId} could not start an update: the request file cannot be made.", caller.Provider, caller.UserId);
                    return Reason("not-started", StatusCodes.Status503ServiceUnavailable);
                }

                log.LogInformation("User {Provider}:{UserId} started an update from {From} to {To}.",
                    caller.Provider, caller.UserId, release.Version, latest ?? "the newest release");
                return Results.Json(View(true, latest, new Progress(Running)), statusCode: StatusCodes.Status202Accepted);
            }
            finally
            {
                starting.Release();
            }
        }

        private UpdateView View(bool supported, string? latest, Progress progress) => new(
            release.Version == ReleaseFolder.NoRelease ? null : release.Version,
            latest,
            latest is not null && IsHigher(latest),
            latest is null ? null : $"https://github.com/droosma/tatl/releases/tag/v{latest}",
            supported,
            progress.State, progress.Step, progress.From, progress.To, progress.Message);

        private bool IsHigher(string latest) => Version.Parse(latest) > Version.Parse(release.Version);

        private void MakeRequest()
        {
            File.Delete(RequestFile);
            using var file = new FileStream(RequestFile, FileMode.CreateNew, FileAccess.Write);
            File.SetLastWriteTimeUtc(file.SafeFileHandle, time.GetUtcNow().UtcDateTime);
        }

        private Progress Read()
        {
            var request = new FileInfo(RequestFile);
            var waiting = request.Exists;
            var overdue = waiting && time.GetUtcNow().UtcDateTime - request.LastWriteTimeUtc > PickUpTime;
            if (waiting && !overdue)
            {
                return new Progress(Running);
            }

            var written = FromStateFile();
            return overdue && written.State != Running
                ? new Progress(Failed, Message: "The server did not start the update.")
                : written;
        }

        private Progress FromStateFile()
        {
            var file = ReadStateFile();
            if (file is { State: Running, Pid: { } pid, Start: { } start } && !IsAlive(pid, start))
            {
                file = ReadStateFile();
                if (file is { State: Running, Pid: { } last, Start: { } since } && !IsAlive(last, since))
                {
                    return Unfinished(file, "The update stopped before its end.");
                }
            }

            return file switch
            {
                { State: Running, Pid: not null, Start: not null } => new Progress(Running, file.Step, file.From, file.To),
                { State: Done } when file.To == release.Version => new Progress(Done, From: file.From, To: file.To),
                { State: Failed } => Unfinished(file, file.Message),
                _ => new Progress(Idle),
            };
        }

        private Progress Unfinished(StateFile file, string? message) => file.To == release.Version && file.From != file.To
            ? new Progress(Done, From: file.From, To: file.To)
            : new Progress(Failed, From: file.From, To: file.To, Message: message);

        private StateFile? ReadStateFile()
        {
            try
            {
                using var stream = File.OpenRead(stateFile);
                return JsonSerializer.Deserialize<StateFile>(stream, JsonSerializerOptions.Web);
            }
            catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException)
            {
                return null;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
            {
                log.LogWarning(e, "The state of the update cannot be read.");
                return null;
            }
        }

        private bool IsAlive(int pid, long start)
        {
            try
            {
                var stat = File.ReadAllText(Path.Combine(processes, pid.ToString(CultureInfo.InvariantCulture), "stat"));
                var fields = stat[(stat.LastIndexOf(')') + 1)..].Split(' ', StringSplitOptions.RemoveEmptyEntries);
                return fields.Length > 19 && fields[19] == start.ToString(CultureInfo.InvariantCulture);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                return false;
            }
        }

        private static IResult Reason(string reason, int status) => Results.Json(new { reason }, statusCode: status);
    }
}
