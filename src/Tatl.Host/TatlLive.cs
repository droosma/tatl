using System.Net.WebSockets;
using System.Text.Json;
using Tatl.Core;

namespace Tatl.Host;

public sealed record LiveMessage(string Type, Guid Id, string State, int? Step);

/// <summary>
/// Pushes recording state changes to open sockets. One loop runs while at least one socket is open: every second it reads the
/// states of the tenants that have sockets and sends the changes to the sockets of that tenant.
/// </summary>
public sealed class LiveHub(IServiceScopeFactory scopes, AllowList allow, ILogger<LiveHub> log)
{
    private sealed record Conn(TenantId Tenant, CallerIdentity Caller, WebSocket Socket, CancellationTokenSource Cts);

    public static readonly TimeSpan Tick = TimeSpan.FromSeconds(1);
    private readonly object gate = new();
    private readonly List<Conn> conns = [];
    private readonly Dictionary<Guid, RecordingState> last = [];
    private readonly HashSet<TenantId> seen = [];
    private bool looping;

    public async Task Attach(TenantId tenant, CallerIdentity caller, WebSocket socket, CancellationToken ct)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var conn = new Conn(tenant, caller, socket, cts);
        lock (gate)
        {
            conns.Add(conn);
            if (!looping)
            {
                looping = true;
                _ = Task.Run(Loop);
            }
        }

        try
        {
            // Incoming frames are read only to see a close.
            var buffer = new byte[256];
            while (socket.State is WebSocketState.Open or WebSocketState.CloseSent
                   && (await socket.ReceiveAsync(buffer, cts.Token)).MessageType != WebSocketMessageType.Close)
            {
            }
        }
        catch (Exception e) when (e is OperationCanceledException or WebSocketException)
        {
        }
        finally
        {
            lock (gate)
            {
                conns.Remove(conn);
            }
        }
    }

    private async Task Loop()
    {
        while (true)
        {
            await Task.Delay(Tick);
            Conn[] open;
            lock (gate)
            {
                if (conns.Count == 0)
                {
                    last.Clear();
                    seen.Clear();
                    looping = false;
                    return;
                }

                open = [.. conns];
            }

            try
            {
                await TickOnce(open);
            }
            catch (Exception e)
            {
                log.LogWarning(e, "Live tick failed.");
            }
        }
    }

    private async Task TickOnce(Conn[] open)
    {
        // The allow-list is read again each tick: a user who lost access loses the socket.
        var kept = new List<Conn>();
        foreach (var c in open)
        {
            if (allow.Check(c.Caller) == Access.Allowed)
            {
                kept.Add(c);
                continue;
            }

            try
            {
                await c.Socket.CloseOutputAsync(WebSocketCloseStatus.PolicyViolation, "access removed", CancellationToken.None);
            }
            catch (WebSocketException)
            {
            }

            c.Cts.CancelAfter(TimeSpan.FromSeconds(5));
        }

        if (kept.Count == 0)
        {
            return;
        }

        var tenants = kept.Select(c => c.Tenant).Distinct().ToList();
        using var scope = scopes.CreateScope();
        var states = await scope.ServiceProvider.GetRequiredService<IRecordingRepository>().ListStates(tenants, CancellationToken.None);
        foreach (var (tenant, id, state) in states)
        {
            // The first read of a tenant is the baseline: only later changes are sent.
            if (seen.Contains(tenant) && !(last.TryGetValue(id, out var old) && old == state))
            {
                var json = JsonSerializer.SerializeToUtf8Bytes(new LiveMessage("state", id, state.ToString(), RecordingSteps.Of(state)), JsonSerializerOptions.Web);
                foreach (var c in kept.Where(c => c.Tenant == tenant))
                {
                    try
                    {
                        await c.Socket.SendAsync(json, WebSocketMessageType.Text, true, CancellationToken.None);
                    }
                    catch (Exception e) when (e is WebSocketException or ObjectDisposedException or InvalidOperationException)
                    {
                    }
                }
            }

            last[id] = state;
        }

        seen.UnionWith(tenants);
    }
}

public static class TatlLive
{
    public static void AddTatlLive(this WebApplicationBuilder builder) => builder.Services.AddSingleton<LiveHub>();

    public static void MapTatlLive(this WebApplication app)
    {
        var development = app.Environment.IsDevelopment();
        app.MapGet("/api/live", async (HttpContext context, LiveHub hub) =>
        {
            if (!OriginAllowed(context.Request, development))
            {
                return Results.StatusCode(StatusCodes.Status403Forbidden);
            }

            if (!context.WebSockets.IsWebSocketRequest)
            {
                return Results.BadRequest();
            }

            var caller = context.Caller();
            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            await hub.Attach(TenantId.Of(caller), caller, socket, context.RequestAborted);
            return Results.Empty;
        }).RequireAuthorization(TatlAuth.AllowedPolicy);
    }

    /// <summary>A missing Origin passes. Otherwise it must be https://host (http://host also in Development).</summary>
    private static bool OriginAllowed(HttpRequest request, bool development) =>
        !request.Headers.TryGetValue("Origin", out var origin) || origin.Count == 0
        || string.Equals(origin.ToString(), $"https://{request.Host}", StringComparison.OrdinalIgnoreCase)
        || (development && string.Equals(origin.ToString(), $"http://{request.Host}", StringComparison.OrdinalIgnoreCase));
}
