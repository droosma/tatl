using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

public class HtmlOutputTests
{
    private static readonly TenantId Tenant = new("github", "1");
    private static readonly string Meta = $"<meta http-equiv=\"Content-Security-Policy\" content=\"{HtmlOutput.Csp}\">";
    private const string Doc = "<!doctype html><html lang=\"en\"><head><title>T</title></head><body>x</body></html>";

    [Fact]
    public void A_fenced_reply_loses_the_fence() =>
        Assert.StartsWith("<!doctype html><html lang=\"en\"><head>" + Meta, HtmlOutput.Prepare("```html\n" + Doc + "\n```"));

    [Fact]
    public void Prose_around_the_document_is_dropped()
    {
        var html = HtmlOutput.Prepare("Here you go:\n" + Doc + "\nHope it helps.");
        Assert.StartsWith("<!doctype html>", html);
        Assert.EndsWith("</html>", html);
    }

    [Fact]
    public void A_reply_without_html_fails() =>
        Assert.Equal(FailureCode.ClaudeFailed, Assert.Throws<PipelineFailure>(() => HtmlOutput.Prepare("Sorry, no.")).Code);

    [Theory]
    [InlineData("<head>")]
    [InlineData("<head lang=\"en\">")]
    public void The_csp_meta_is_the_first_child_of_head(string head) =>
        Assert.Contains(head + Meta + "<title>", HtmlOutput.Prepare($"<html>{head}<title>T</title></head><body></body></html>"));

    [Fact]
    public void A_missing_head_is_added() =>
        Assert.Equal($"<html lang=\"en\"><head>{Meta}</head><body></body></html>", HtmlOutput.Prepare("<html lang=\"en\"><body></body></html>"));

    [Fact]
    public void A_csp_meta_from_claude_stays_after_ours()
    {
        var theirs = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src *\">";
        var html = HtmlOutput.Prepare($"<html><head>{theirs}</head><body></body></html>");
        Assert.True(html.IndexOf(Meta, StringComparison.Ordinal) < html.IndexOf(theirs, StringComparison.Ordinal));
        Assert.Contains(theirs, html);
    }

    [Fact]
    public void The_source_hash_covers_the_prompt()
    {
        var md = Encoding.UTF8.GetBytes("# Notes");
        Assert.NotEqual(Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(md)).ToLowerInvariant(), HtmlOutput.SourceHash(md));
        Assert.Equal(HtmlOutput.SourceHash(md), HtmlOutput.SourceHash(Encoding.UTF8.GetBytes("# Notes")));
    }

    private sealed class Connections(bool configured = true) : IClaudeConnectionStore
    {
        public Task Save(TenantId t, string? p, CancellationToken ct) => Task.CompletedTask;
        public Task<ClaudeConnection?> Get(TenantId t, CancellationToken ct) =>
            Task.FromResult<ClaudeConnection?>(configured ? new ClaudeConnection(t, "cdef", DateTimeOffset.UtcNow) : null);
        public Task<string?> UnprotectToken(TenantId t, CancellationToken ct) => Task.FromResult<string?>(configured ? "oauth-token-0123456789abcdef" : null);
        public Task Delete(TenantId t, CancellationToken ct) => Task.CompletedTask;
    }

    private sealed class Cli(string text, string stop = "end_turn") : IClaudeCli
    {
        public int Calls;
        public Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> arguments, string stdin, IReadOnlyDictionary<string, string> environment, TimeSpan timeout, CancellationToken ct)
        {
            Calls++;
            return Task.FromResult(new ClaudeCliResult(0, JsonSerializer.Serialize(new { result = text, stop_reason = stop }), ""));
        }
    }

    private sealed class Artifacts : IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => Task.CompletedTask;
        public readonly Dictionary<string, byte[]> Files = [];
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) { var m = new MemoryStream(); c.CopyTo(m); Files[name] = m.ToArray(); return Task.CompletedTask; }
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) => Task.FromResult<Stream?>(Files.TryGetValue(name, out var b) ? new MemoryStream(b) : null);
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => name + ".tmp";
    }

    private static readonly byte[] Md = Encoding.UTF8.GetBytes("# Summary\n\nText.\n");

    private static (HtmlOutputHandler handler, Artifacts store, Cli cli, Recording rec) Setup(Cli cli, bool configured = true, string mdName = "output.md")
    {
        var store = new Artifacts();
        store.Files[mdName] = Md;
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "", [], [], "nl-NL", RecordingState.Done, null);
        var handler = new HtmlOutputHandler(new ClaudeCall(cli, NullLogger<ClaudeCall>.Instance), new Connections(configured), new InMemoryStepSettingsStore(), store);
        return (handler, store, cli, rec);
    }

    private static SideRequest Request(Recording rec, string? key = null) => new(Guid.NewGuid(), Tenant, rec.Id, HtmlOutput.Kind, key ?? HtmlOutput.SourceHash(Md));

    [Theory]
    [InlineData("output.md")]
    [InlineData("summary.md")]
    public async Task The_handler_writes_the_page_and_its_source_hash(string mdName)
    {
        var (handler, store, _, rec) = Setup(new Cli(Doc), mdName: mdName);
        await handler.Handle(Request(rec), rec, default);
        Assert.Contains(Meta, Encoding.UTF8.GetString(store.Files[HtmlOutput.Artifact]));
        Assert.Equal(HtmlOutput.SourceHash(Md), Encoding.UTF8.GetString(store.Files[HtmlOutput.SourceArtifact]));
    }

    [Fact]
    public async Task The_page_is_made_from_the_owners_version_and_an_edit_outdates_the_request()
    {
        var (handler, store, cli, rec) = Setup(new Cli(Doc));
        var before = Request(rec);
        Assert.True(await CurrentOutput.Save(store, Tenant, rec.Id, "# Mine", default));

        await handler.Handle(before, rec, default);
        Assert.Equal(0, cli.Calls);

        var mine = HtmlOutput.SourceHash(Encoding.UTF8.GetBytes("# Mine"));
        await handler.Handle(Request(rec, mine), rec, default);
        Assert.Equal(1, cli.Calls);
        Assert.Equal(mine, Encoding.UTF8.GetString(store.Files[HtmlOutput.SourceArtifact]));
    }

    [Fact]
    public async Task A_stale_request_makes_no_call()
    {
        var (handler, store, cli, rec) = Setup(new Cli(Doc));
        await handler.Handle(Request(rec, "OLD"), rec, default);
        Assert.Equal(0, cli.Calls);
        Assert.DoesNotContain(HtmlOutput.Artifact, store.Files.Keys);
    }

    [Fact]
    public async Task A_truncated_reply_fails_and_writes_nothing()
    {
        var (handler, store, _, rec) = Setup(new Cli(Doc, "max_tokens"));
        Assert.Equal(FailureCode.ClaudeFailed, (await Assert.ThrowsAsync<PipelineFailure>(() => handler.Handle(Request(rec), rec, default))).Code);
        Assert.DoesNotContain(HtmlOutput.Artifact, store.Files.Keys);
        Assert.DoesNotContain(HtmlOutput.SourceArtifact, store.Files.Keys);
    }

    [Fact]
    public async Task A_missing_token_is_blocked()
    {
        var (handler, _, cli, rec) = Setup(new Cli(Doc), configured: false);
        Assert.Equal(FailureCode.ClaudeNotConfigured, (await Assert.ThrowsAsync<PipelineBlocked>(() => handler.Handle(Request(rec), rec, default))).Code);
        Assert.Equal(0, cli.Calls);
    }
}
