using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Tatl.Core;

namespace Tatl.Host.Tests;

public class StepSettingsApiTests
{
    private sealed class MemoryStore : IStepSettingsStore
    {
        private readonly ConcurrentDictionary<(TenantId, string), StepSetting> rows = new();

        public Task<IReadOnlyList<StepSetting>> List(TenantId tenant, CancellationToken ct) =>
            Task.FromResult<IReadOnlyList<StepSetting>>([.. PipelineStepCatalog.Defaults.Select(d => rows.GetValueOrDefault((tenant, d.Step), d))]);

        public async Task<StepSetting> Get(TenantId tenant, string step, CancellationToken ct) =>
            (await List(tenant, ct)).First(s => s.Step == step);

        public Task Save(TenantId tenant, StepSetting setting, CancellationToken ct)
        {
            PipelineStepCatalog.Validate(setting);
            rows[(tenant, setting.Step)] = setting;
            return Task.CompletedTask;
        }
    }

    private static WebApplicationFactory<Program> Host() => new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
        .UseEnvironment("Development")
        .UseSetting("Auth:AllowedUsers", "github:1, github:2")
        .UseSetting("Auth:FakeLogin:Enabled", "true")
        .ConfigureServices(s => s.AddSingleton<IStepSettingsStore>(new MemoryStore())));

    private static async Task<HttpClient> SignedIn(WebApplicationFactory<Program> host, string userId)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private static async Task<JsonElement[]> Rows(HttpClient client) =>
        (await client.GetFromJsonAsync<JsonElement[]>("/api/settings/steps"))!;

    [Fact]
    public async Task Get_for_a_new_tenant_lists_three_rows_with_defaults_and_labels()
    {
        using var host = Host();
        var rows = await Rows(await SignedIn(host, "1"));

        Assert.Equal(["correct", "speakers", "output"], rows.Select(r => r.GetProperty("step").GetString()));
        Assert.Equal(["Fix obvious mistakes", "Name the attendees", "Write the output"], rows.Select(r => r.GetProperty("label").GetString()));
        Assert.Equal([true, true, false], rows.Select(r => r.GetProperty("canSwitchOff").GetBoolean()));
        Assert.All(rows, r => Assert.True(r.GetProperty("enabled").GetBoolean()));
        Assert.Equal(["haiku", "haiku", "sonnet"], rows.Select(r => r.GetProperty("model").GetString()));
    }

    [Fact]
    public async Task Put_saves_for_the_caller_only()
    {
        using var host = Host();
        var one = await SignedIn(host, "1");
        var two = await SignedIn(host, "2");

        Assert.Equal(HttpStatusCode.NoContent, (await one.PutAsJsonAsync("/api/settings/steps/correct", new { enabled = false, model = "haiku" })).StatusCode);

        var mine = (await Rows(one))[0];
        Assert.False(mine.GetProperty("enabled").GetBoolean());
        Assert.True((await Rows(two))[0].GetProperty("enabled").GetBoolean());
    }

    [Theory]
    [InlineData("output", false, "sonnet", "enabled:")]
    [InlineData("speakers", true, "bad model", "model:")]
    public async Task Put_invalid_is_400_with_errors(string step, bool enabled, string model, string error)
    {
        using var host = Host();
        var response = await (await SignedIn(host, "1")).PutAsJsonAsync($"/api/settings/steps/{step}", new { enabled, model });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("errors");
        Assert.StartsWith(error, errors[0].GetString());
    }

    [Fact]
    public async Task Put_unknown_step_is_404()
    {
        using var host = Host();
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn(host, "1")).PutAsJsonAsync("/api/settings/steps/nope", new { enabled = true, model = "haiku" })).StatusCode);
    }

    [Fact]
    public async Task Anonymous_is_401_and_not_allowed_is_403()
    {
        using var host = Host();
        var anonymous = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync("/api/settings/steps")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await (await SignedIn(host, "99")).GetAsync("/api/settings/steps")).StatusCode);
    }
}
