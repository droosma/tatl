using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using OpenTelemetry.Metrics;
using OpenTelemetry.Trace;
using Tatl.Host;

if (args is [SetupKeyCommand.Name, ..])
{
    var environment = new ConfigurationBuilder().AddEnvironmentVariables().Build();
    Environment.ExitCode = await SetupKeyCommand.Run(args, environment, Console.Out, Console.Error);
    return;
}

var builder = WebApplication.CreateBuilder(args);
await builder.AddTatlStoredSettings();
builder.AddSetupGate();

// Cookie keys must survive restarts. They go to Postgres when ConnectionStrings:Tatl is set.
if (builder.Configuration.GetConnectionString("Tatl") is { Length: > 0 } connectionString)
{
    builder.Services.AddDbContext<TatlDbContext>(options => TatlDbContext.Configure(options, connectionString));
    builder.Services.AddTatlDataProtection(builder.Configuration, builder.Environment);
    builder.Services.AddScoped<ISpeechConnectionStore, SpeechConnectionStore>();
    builder.Services.AddScoped<IClaudeConnectionStore, ClaudeConnectionStore>();
    builder.Services.AddScoped<IOneDriveConnectionStore, OneDriveConnectionStore>();
    builder.Services.AddScoped<IInboxEntries, InboxEntries>();
    builder.Services.AddScoped<IStepSettingsStore, PostgresStepSettingsStore>();
    builder.Services.AddScoped<IWorkerHeartbeat, PostgresWorkerHeartbeat>();
    builder.Services.AddScoped<IConnectionTests, PostgresConnectionTests>();
    builder.Services.AddScoped<IUserStore, PostgresUserStore>();
    builder.Services.AddScoped<IUserDataStore, PostgresUserData>();
    builder.Services.AddScoped<IServerSettings, PostgresServerSettings>();
}
else if (!builder.Environment.IsDevelopment())
{
    throw new InvalidOperationException("ConnectionStrings:Tatl is required outside Development: the Data Protection key ring lives in Postgres.");
}
else
{
    builder.Services.AddDataProtection().SetApplicationName("tatl");
}

builder.Services.AddTatlTelemetry(builder.Configuration, "tatl-host");
builder.Services.ConfigureOpenTelemetryMeterProvider(m => m.AddAspNetCoreInstrumentation());
builder.Services.ConfigureOpenTelemetryTracerProvider(t => t.AddAspNetCoreInstrumentation());
builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.Converters.Add(new System.Text.Json.Serialization.JsonStringEnumConverter()));
builder.AddTatlHealth();
builder.AddTatlAuth();
builder.AddTatlRecordings();
builder.AddTatlTypes();
builder.AddTatlLive();
builder.AddTatlUsers();
builder.AddTatlAccessRequests();
builder.AddTatlAvatars();
builder.AddTatlOneDrive();
builder.AddTatlImport();
builder.AddTatlUpdate();
var app = builder.Build();

// Database:MigrateOnStart defaults to true in Development only. Production applies the migrations with dotnet ef before start.
if (app.Configuration.GetValue("Database:MigrateOnStart", app.Environment.IsDevelopment())
    && app.Configuration.GetConnectionString("Tatl") is { Length: > 0 })
{
    using var scope = app.Services.CreateScope();
    await scope.ServiceProvider.GetRequiredService<TatlDbContext>().Database.MigrateAsync();
}

app.UseSetupGate();
app.UseTatlEdge();
app.MapGet("/health", async (HttpContext context, TimeProvider time) =>
{
    using var scope = context.RequestServices.CreateScope();
    var report = await TatlHealth.Check(scope.ServiceProvider.GetService<IWorkerHeartbeat>(), time, TimeSpan.FromMinutes(context.RequestServices.GetRequiredService<IConfiguration>().GetValue("Health:StartGraceMinutes", 5.0)), context.RequestAborted);
    return Results.Json(report, statusCode: report.Status == "ok" ? 200 : 503);
});

// Static files come from web/ (override with Web:Dir); missing dir serves nothing.
var webDir = SetupGate.WebDir(app);
if (Directory.Exists(webDir))
{
    var files = new PhysicalFileProvider(webDir);
    app.MapServiceWorker(webDir);
    app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = files });
    app.UseStaticFiles(new StaticFileOptions
    {
        FileProvider = files,
        OnPrepareResponse = c => c.Context.Response.Headers.CacheControl = "no-cache",
    });
}

app.UseWebSockets(new() { KeepAliveInterval = TimeSpan.FromSeconds(30) });
app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();
app.MapTatlAuth();
app.MapTatlAccessRequests();
app.MapTatlUploads();
app.MapTatlRecordings();
app.MapTatlTypes();
app.MapTatlLive();
app.MapTatlUsers();
app.MapTatlSettings();
app.MapTatlAvatars();
app.MapTatlExport();
app.MapTatlOneDrive();
app.MapTatlImport();
app.MapTatlUpdate();

// Every /api/* endpoint requires the Allowed policy.
var api = app.MapGroup("/api").RequireAuthorization(TatlAuth.AllowedPolicy);
api.MapGet("/me", (HttpContext context, UserAccess users) =>
{
    var caller = context.Caller();
    return new { caller.Provider, caller.UserId, caller.DisplayName, role = users.IsAdmin(caller) ? UserRole.Admin : UserRole.User };
});
api.MapTatlClientTelemetry();


// Per-user Azure Speech connection. The key is write-only: GET returns the last 4 characters.
var speech = api.MapGroup("/settings/speech");
speech.MapGet("", async (HttpContext context, [FromServices] ISpeechConnectionStore store, [FromServices] IConnectionTests tests, CancellationToken ct) =>
    await store.Get(TenantId.Of(context.Caller()), ct) is { } c
        ? Results.Json(new { endpoint = c.Endpoint, keyLast4 = c.KeyLast4, updatedAt = c.UpdatedAt, test = TatlSettings.TestView(await tests.Get(c.Tenant, ConnectionService.Speech, ct)) })
        : Results.NotFound());
speech.MapPost("/test", async (HttpContext context, [FromServices] ISpeechConnectionStore store, [FromServices] IConnectionTests tests, CancellationToken ct) =>
{
    var tenant = TenantId.Of(context.Caller());
    if (await store.Get(tenant, ct) is null)
    {
        return Results.Conflict();
    }

    await tests.Request(tenant, ConnectionService.Speech, ct);
    return Results.Accepted();
});
speech.MapPut("", async (SpeechPut body, HttpContext context, [FromServices] ISpeechConnectionStore store, CancellationToken ct) =>
{
    if (!SpeechSettings.TryParseEndpoint(body.Endpoint, out var endpoint) || !SpeechSettings.IsValidKey(body.Key))
    {
        return Results.BadRequest();
    }

    await store.Save(TenantId.Of(context.Caller()), endpoint, body.Key!, ct);
    return Results.NoContent();
});
speech.MapDelete("", async (HttpContext context, [FromServices] ISpeechConnectionStore store, CancellationToken ct) =>
{
    await store.Delete(TenantId.Of(context.Caller()), ct);
    return Results.NoContent();
});

// Per-user Claude token. The models are per step (step settings). The token is write-only: GET returns the last 4 characters.
var claude = api.MapGroup("/settings/claude");
claude.MapGet("", async (HttpContext context, [FromServices] IClaudeConnectionStore store, [FromServices] IConnectionTests tests, CancellationToken ct) =>
    await store.Get(TenantId.Of(context.Caller()), ct) is { } c
        ? Results.Json(new { tokenLast4 = c.TokenLast4, savedAt = c.SavedAt, expiresAbout = c.ExpiresAbout, test = TatlSettings.TestView(await tests.Get(c.Tenant, ConnectionService.Claude, ct)) })
        : Results.NotFound());
claude.MapPost("/test", async (HttpContext context, [FromServices] IClaudeConnectionStore store, [FromServices] IConnectionTests tests, CancellationToken ct) =>
{
    var tenant = TenantId.Of(context.Caller());
    if (await store.Get(tenant, ct) is null)
    {
        return Results.Conflict();
    }

    await tests.Request(tenant, ConnectionService.Claude, ct);
    return Results.Accepted();
});
claude.MapPut("", async (ClaudePut body, HttpContext context, [FromServices] IClaudeConnectionStore store,
    [FromServices] IRecordingRepository recordings, CancellationToken ct) =>
{
    var tenant = TenantId.Of(context.Caller());
    var stored = await store.Get(tenant, ct);
    if (body.Token is null ? stored is null : !ClaudeSettings.IsValidToken(body.Token))
    {
        return Results.BadRequest();
    }

    await store.Save(tenant, body.Token, ct);
    return Results.Json(new { requeued = await recordings.RequeueForCorrection(tenant, ct) });
});
claude.MapDelete("", async (HttpContext context, [FromServices] IClaudeConnectionStore store, CancellationToken ct) =>
{
    await store.Delete(TenantId.Of(context.Caller()), ct);
    return Results.NoContent();
});

app.Run();

public partial class Program;

public sealed record SpeechPut(string? Endpoint, string? Key);
public sealed record ClaudePut(string? Token);
