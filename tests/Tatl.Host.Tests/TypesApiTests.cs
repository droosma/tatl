using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;

namespace Tatl.Host.Tests;

public class TypesApiTests : IDisposable
{
    internal sealed class MemoryTypes : IOutputTypeRepository
    {
        public readonly ConcurrentDictionary<Guid, OutputType> Items = new();
        private IEnumerable<OutputType> Mine(TenantId t) => Items.Values.Where(x => x.Tenant == t);
        private bool Taken(TenantId t, string name, Guid? except = null) =>
            Mine(t).Any(x => x.Id != except && string.Equals(x.Name, name, StringComparison.OrdinalIgnoreCase));

        public Task<IReadOnlyList<OutputType>> List(TenantId tenant, CancellationToken ct) =>
            Task.FromResult<IReadOnlyList<OutputType>>(Mine(tenant).OrderBy(x => x.UpdatedAt).ToList());
        public Task<OutputType?> Get(TenantId tenant, Guid id, CancellationToken ct) =>
            Task.FromResult(Items.TryGetValue(id, out var x) && x.Tenant == tenant ? x : null);
        public Task<OutputType> EnsureSeeded(TenantId tenant, string name, string instructions, CancellationToken ct, string? statusLine = null) =>
            Task.FromResult(Mine(tenant).FirstOrDefault(x => x.Name == name) ?? Put(tenant, name, instructions, statusLine));
        public Task<OutputType> Add(TenantId tenant, string name, string instructions, CancellationToken ct, string? statusLine = null) =>
            Taken(tenant, name) ? throw new DuplicateNameException(name) : Task.FromResult(Put(tenant, name, instructions, statusLine));
        public Task<OutputType?> Update(TenantId tenant, Guid id, string name, string instructions, CancellationToken ct, string? statusLine = null)
        {
            if (!Items.TryGetValue(id, out var x) || x.Tenant != tenant) return Task.FromResult<OutputType?>(null);
            if (Taken(tenant, name, id)) throw new DuplicateNameException(name);
            return Task.FromResult<OutputType?>(Items[id] = x with { Name = name, Instructions = instructions, StatusLine = statusLine, UpdatedAt = DateTimeOffset.UtcNow });
        }
        public Task<DeleteResult> Delete(TenantId tenant, Guid id, CancellationToken ct) =>
            Task.FromResult(Items.TryGetValue(id, out var x) && x.Tenant == tenant && Items.TryRemove(id, out _)
                ? new DeleteResult(DeleteOutcome.Deleted) : new DeleteResult(DeleteOutcome.NotFound));
        private OutputType Put(TenantId t, string name, string instructions, string? statusLine = null)
        {
            var x = new OutputType(Guid.NewGuid(), t, name, instructions, DateTimeOffset.UtcNow, statusLine);
            Items[x.Id] = x;
            return x;
        }
    }

    private readonly MemoryTypes types = new();
    private readonly WebApplicationFactory<Program> host;

    public TypesApiTests() =>
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureServices(services => services.Replace(ServiceDescriptor.Singleton<IOutputTypeRepository>(types))));

    public void Dispose() => host.Dispose();

    private async Task<HttpClient> SignedIn(string userId)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private static async Task<string[]> Names(HttpClient client) =>
        (await client.GetFromJsonAsync<JsonElement>("/api/types")).EnumerateArray().Select(e => e.GetProperty("name").GetString()!).ToArray();

    [Fact]
    public async Task First_get_seeds_Meeting_once()
    {
        var client = await SignedIn("1");
        Assert.Equal(["Meeting"], await Names(client));
        Assert.Equal(["Meeting"], await Names(client));
        Assert.Single(types.Items);
    }

    [Fact]
    public async Task Post_adds_a_type_and_get_lists_two()
    {
        var client = await SignedIn("1");
        await Names(client);
        var response = await client.PostAsJsonAsync("/api/types", new { name = " Interview ", instructions = "Ask." });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal("Interview", (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("name").GetString());
        Assert.Equal(2, (await Names(client)).Length);
    }

    [Fact]
    public async Task Status_line_round_trips_and_Meeting_is_seeded_with_Summarizing()
    {
        var client = await SignedIn("1");
        var list = await client.GetFromJsonAsync<JsonElement>("/api/types");
        Assert.Equal("Summarizing", list[0].GetProperty("statusLine").GetString());
        var id = list[0].GetProperty("id").GetGuid();
        var put = await client.PutAsJsonAsync($"/api/types/{id}", new { name = "Meeting", instructions = "x", statusLine = "Drafting the memo" });
        Assert.Equal(HttpStatusCode.OK, put.StatusCode);
        Assert.Equal("Drafting the memo", (await client.GetFromJsonAsync<JsonElement>("/api/types"))[0].GetProperty("statusLine").GetString());
        var tooLong = await client.PutAsJsonAsync($"/api/types/{id}", new { name = "Meeting", instructions = "x", statusLine = new string('s', 81) });
        Assert.Equal(HttpStatusCode.BadRequest, tooLong.StatusCode);
    }

    [Fact]
    public async Task Invalid_and_duplicate_names_give_400_with_the_field()
    {
        var client = await SignedIn("1");
        await Names(client);
        var empty = await client.PostAsJsonAsync("/api/types", new { name = "", instructions = "" });
        Assert.Equal(HttpStatusCode.BadRequest, empty.StatusCode);
        var errors = (await empty.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("errors");
        Assert.True(errors.TryGetProperty("name", out _) && errors.TryGetProperty("instructions", out _));
        var duplicate = await client.PostAsJsonAsync("/api/types", new { name = "meeting", instructions = "x" });
        Assert.Equal(HttpStatusCode.BadRequest, duplicate.StatusCode);
        Assert.True((await duplicate.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("errors").TryGetProperty("name", out _));
    }

    [Fact]
    public async Task Copy_numbers_the_name_when_it_exists()
    {
        var client = await SignedIn("1");
        await Names(client);
        var id = types.Items.Keys.Single();
        foreach (var expected in new[] { "Meeting (copy)", "Meeting (copy 2)" })
        {
            var response = await client.PostAsync($"/api/types/{id}/copy", null);
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
            Assert.Equal(expected, (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("name").GetString());
        }
    }

    [Fact]
    public async Task Put_updates_and_another_tenants_id_is_404_for_every_verb()
    {
        var one = await SignedIn("1");
        await Names(one);
        var id = types.Items.Keys.Single();
        var put = await one.PutAsJsonAsync($"/api/types/{id}", new { name = "Renamed", instructions = "New." });
        Assert.Equal(HttpStatusCode.OK, put.StatusCode);
        Assert.Equal("Renamed", types.Items[id].Name);
        Assert.Equal(HttpStatusCode.BadRequest, (await one.PutAsJsonAsync($"/api/types/{id}", new { name = "", instructions = "x" })).StatusCode);

        var two = await SignedIn("2");
        Assert.Equal(HttpStatusCode.NotFound, (await two.PutAsJsonAsync($"/api/types/{id}", new { name = "Hijack", instructions = "x" })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await two.PostAsync($"/api/types/{id}/copy", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await two.DeleteAsync($"/api/types/{id}")).StatusCode);
        Assert.Equal("Renamed", types.Items[id].Name);
    }

    [Fact]
    public async Task Delete_gives_204_then_404()
    {
        var client = await SignedIn("1");
        await Names(client);
        var id = types.Items.Keys.Single();
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"/api/types/{id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.DeleteAsync($"/api/types/{id}")).StatusCode);
    }

    [Fact]
    public async Task Signed_out_gets_401()
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/types")).StatusCode);
    }
}
