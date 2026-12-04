using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography.X509Certificates;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Tatl.Core;
using Tatl.Pipeline;
using Tatl.Worker;
using Testcontainers.PostgreSql;

namespace Tatl.EndToEnd.Tests;

/// <summary>Counts the Speech calls. Answers 401 unless the key is the accepted one.</summary>
public sealed class FakeSpeechHandler : HttpMessageHandler
{
    public const string Transcript = "[Guest-1]: Hello from the fake speech service.\n";
    public volatile string AcceptedKey = "";
    private int calls;
    public int Calls => calls;

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        Interlocked.Increment(ref calls);
        await request.Content!.ReadAsByteArrayAsync(ct); // read the upload like the real service
        if (request.Headers.GetValues("Ocp-Apim-Subscription-Key").Single() != AcceptedKey) return new HttpResponseMessage(HttpStatusCode.Unauthorized);
        return new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent("""{"phrases":[{"speaker":1,"offsetMilliseconds":0,"durationMilliseconds":0,"text":"Hello from the fake speech service."}]}"""),
        };
    }
}

/// <summary>Writes a valid 1 s 16 kHz mono WAV in place of ffmpeg and counts the conversions.</summary>
public sealed class FakeProcessRunner : IProcessRunner
{
    private int converts;
    public int Converts => converts;

    public Task<ProcessResult> Run(string file, IReadOnlyList<string> args, TimeSpan timeout, CancellationToken ct)
    {
        if (!args.Contains("-i")) return Task.FromResult(new ProcessResult(0, "")); // the startup "-version" check
        Interlocked.Increment(ref converts);
        const int data = 32000;
        using var m = new MemoryStream();
        using var w = new BinaryWriter(m);
        w.Write("RIFF"u8); w.Write(36 + data); w.Write("WAVEfmt "u8); w.Write(16); w.Write((short)1); w.Write((short)1);
        w.Write(16000); w.Write(32000); w.Write((short)2); w.Write((short)16); w.Write("data"u8); w.Write(data); w.Write(new byte[data]);
        File.WriteAllBytes(args[^1], m.ToArray());
        return Task.FromResult(new ProcessResult(0, ""));
    }
}

/// <summary>Answers every Claude call with NO_CORRECTIONS.</summary>
public sealed class FakeClaudeCli : IClaudeCli
{
    public Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> arguments, string stdin, IReadOnlyDictionary<string, string> environment, TimeSpan timeout, CancellationToken ct) =>
        Task.FromResult(new ClaudeCliResult(0, """{"result":"NO_CORRECTIONS"}""", ""));
}

/// <summary>Postgres (Testcontainers), the real host and the real worker wiring in one process.</summary>
public sealed class TatlStack : IAsyncLifetime
{
    private readonly PostgreSqlContainer postgres = new PostgreSqlBuilder("postgres:17-alpine").Build();
    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-e2e-" + Guid.NewGuid().ToString("N"));
    private WebApplicationFactory<Program>? factory;
    private IHost? worker;

    public HttpClient Host { get; private set; } = null!; // signed in via fake login
    public FakeSpeechHandler Speech { get; } = new();
    public FakeProcessRunner Convert { get; } = new();

    public async Task InitializeAsync()
    {
        await postgres.StartAsync();
        var connection = postgres.GetConnectionString();
        factory = new WebApplicationFactory<Program>().WithWebHostBuilder(b => b
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Database:MigrateOnStart", "true")
            .UseSetting("ConnectionStrings:Tatl", connection)
            .UseSetting("Storage:DataRoot", root));
        Host = factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await Host.GetAsync("/.auth/login/github?userId=1"); // also starts the host, which migrates the database

        var builder = Microsoft.Extensions.Hosting.Host.CreateApplicationBuilder(new HostApplicationBuilderSettings
        {
            EnvironmentName = "Development",
            Configuration = new() { },
        });
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?> { ["ConnectionStrings:Tatl"] = connection, ["Storage:DataRoot"] = root });
        builder.AddTatlWorker();
        builder.Services.RemoveAll<HttpClient>();
        builder.Services.AddSingleton(new HttpClient(Speech));
        builder.Services.Replace(ServiceDescriptor.Singleton<IProcessRunner>(Convert));
        builder.Services.Replace(ServiceDescriptor.Singleton<IClaudeCli>(new FakeClaudeCli()));
        worker = builder.Build();
        using (var scope = worker.Services.CreateScope())
            await scope.ServiceProvider.GetRequiredService<IClaudeConnectionStore>()
                .Save(new TenantId("github", "1"), "claude-oauth-token-0001-test", ClaudeSettings.DefaultModel, default);
        await worker.StartAsync();
    }

    public async Task DisposeAsync()
    {
        if (worker is not null) { await worker.StopAsync(); worker.Dispose(); }
        Host.Dispose();
        factory?.Dispose();
        await postgres.DisposeAsync();
        if (Directory.Exists(root)) Directory.Delete(root, true);
    }

    /// <summary>Sets the Speech key the host stores and the fake service accepts.</summary>
    public async Task SetSpeechKey(string key, bool accepted)
    {
        if (accepted) Speech.AcceptedKey = key;
        var response = await Host.PutAsJsonAsync("/api/settings/speech", new { endpoint = "https://x.cognitiveservices.azure.com/", key });
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
    }

    /// <summary>A tus upload in two chunks. Returns the recording id.</summary>
    public async Task<Guid> Upload(string fileName, byte[] data)
    {
        HttpRequestMessage Tus(HttpMethod m, string url) => new(m, url) { Headers = { { "Tus-Resumable", "1.0.0" } } };
        var create = Tus(HttpMethod.Post, "/api/uploads");
        create.Headers.Add("Upload-Length", data.Length.ToString());
        create.Headers.Add("Upload-Metadata", $"filename {System.Convert.ToBase64String(Encoding.UTF8.GetBytes(fileName))},filetype {System.Convert.ToBase64String("audio/mp4"u8.ToArray())}");
        var created = await Host.SendAsync(create);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var url = created.Headers.Location!.ToString();

        HttpResponseMessage last = null!;
        var half = data.Length / 2;
        foreach (var (offset, count) in new[] { (0, half), (half, data.Length - half) })
        {
            var patch = Tus(HttpMethod.Patch, url);
            patch.Headers.Add("Upload-Offset", offset.ToString());
            patch.Content = new ByteArrayContent(data, offset, count);
            patch.Content.Headers.ContentType = new("application/offset+octet-stream");
            last = await Host.SendAsync(patch);
            Assert.Equal(HttpStatusCode.NoContent, last.StatusCode);
        }

        return Guid.Parse(last.Headers.GetValues("X-Tatl-Recording").Single());
    }

    public async Task<JsonElement> Get(Guid id) => await Host.GetFromJsonAsync<JsonElement>($"/api/recordings/{id}");

    /// <summary>A new upload stops after Convert. This waits for that stop, then confirms the details.</summary>
    public async Task Confirm(Guid id, TimeSpan timeout)
    {
        await WaitForState(id, RecordingState.AwaitingDetails, timeout);
        var response = await Host.PostAsync($"/api/recordings/{id}/confirm", null);
        if (response.StatusCode != System.Net.HttpStatusCode.Accepted) throw new InvalidOperationException($"Confirm gave {(int)response.StatusCode}.");
    }

    /// <summary>Without a type the pipeline stops in AwaitingType after Correct. This waits for that stop, then picks the first type, which queues the recording.</summary>
    public async Task ChooseType(Guid id, TimeSpan timeout)
    {
        await WaitForState(id, RecordingState.AwaitingType, timeout);
        var typeId = (await Host.GetFromJsonAsync<JsonElement>("/api/types"))[0].GetProperty("id").GetGuid();
        var response = await Host.PatchAsJsonAsync($"/api/recordings/{id}", new { typeId });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    public async Task WaitForState(Guid id, RecordingState state, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        var last = "";
        while (DateTime.UtcNow < deadline)
        {
            var json = await Get(id);
            last = json.GetProperty("state").GetString()!;
            if (last == state.ToString()) return;
            await Task.Delay(200);
        }

        throw new TimeoutException($"Recording {id} did not reach {state} in {timeout}. Last state: {last}.");
    }

    /// <summary>A PFX in a temp file, for the production-shaped worker config.</summary>
    public static string NewCertificate(string directory, string password)
    {
        using var rsa = RSA.Create(2048);
        var request = new CertificateRequest("CN=tatl-test", rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        using var cert = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddDays(1));
        var path = Path.Combine(directory, "dp.pfx");
        File.WriteAllBytes(path, cert.Export(X509ContentType.Pfx, password));
        return path;
    }
}
