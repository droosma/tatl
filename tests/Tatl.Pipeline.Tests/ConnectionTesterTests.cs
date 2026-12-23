using System.ComponentModel;
using System.Net;
using Microsoft.Extensions.Logging.Abstractions;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline.Tests;

// The speech client records on the static meter, which TranscribeTests counts.
[Collection("UsageMetrics")]
public class ConnectionTesterTests
{
    private const string Key = "super-secret-key-1234";
    private const string Token = "claude-secret-token-000001";
    private static readonly TenantId Tenant = new("github", "1");

    private sealed class Speech(Func<CancellationToken, Task<HttpResponseMessage>> reply) : HttpMessageHandler
    {
        public int Calls;
        public string Definition = "";
        public byte[] Audio = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++;
            foreach (var part in (MultipartFormDataContent)request.Content!)
            {
                if (part.Headers.ContentDisposition!.Name!.Trim('"') == "audio") Audio = await part.ReadAsByteArrayAsync(ct);
                else Definition = await part.ReadAsStringAsync(ct);
            }

            return await reply(ct);
        }
    }

    private sealed class SpeechStore : ISpeechConnectionStore
    {
        public Task Save(TenantId t, Uri e, string k, CancellationToken ct) => Task.CompletedTask;
        public Task<SpeechConnection?> Get(TenantId t, CancellationToken ct) =>
            Task.FromResult<SpeechConnection?>(new SpeechConnection(t, new Uri("https://x.cognitiveservices.azure.com/"), "1234", DateTimeOffset.UtcNow));
        public Task<string?> UnprotectKey(TenantId t, CancellationToken ct) => Task.FromResult<string?>(Key);
        public Task Delete(TenantId t, CancellationToken ct) => Task.CompletedTask;
    }

    private static Task<HttpResponseMessage> Reply(HttpStatusCode status, string body) =>
        Task.FromResult(new HttpResponseMessage(status) { Content = new StringContent(body) });

    private static SpeechConnectionTester Tester(Speech handler) => new(new SpeechStore(), new AzureFastTranscriptionClient(new HttpClient(handler)) { Backoff = [TimeSpan.Zero] });

    private static async Task<string> Reason(IConnectionTester tester)
    {
        var failure = await Assert.ThrowsAnyAsync<Exception>(() => tester.Run(Tenant, default));
        return PipelineFailure.ReasonOf(failure);
    }

    [Fact]
    public async Task Speech_passes_on_200_with_no_phrases_and_sends_two_seconds_of_silence()
    {
        var handler = new Speech(_ => Reply(HttpStatusCode.OK, "{\"phrases\":[]}"));
        await Tester(handler).Run(Tenant, default);

        Assert.Equal(1, handler.Calls);
        Assert.Contains("\"locales\":[\"en-US\"]", handler.Definition);
        Assert.Equal(44 + 2 * 32000, handler.Audio.Length);
        Assert.All(handler.Audio[44..], b => Assert.Equal(0, b));
    }

    [Theory]
    [InlineData(HttpStatusCode.Unauthorized, "speech-auth")]
    [InlineData(HttpStatusCode.Forbidden, "speech-auth")]
    [InlineData(HttpStatusCode.TooManyRequests, "speech-unavailable")]
    [InlineData(HttpStatusCode.InternalServerError, "speech-unavailable")]
    public async Task Speech_maps_the_status_in_one_attempt(HttpStatusCode status, string reason)
    {
        var handler = new Speech(_ => Reply(status, "body"));
        Assert.Equal(reason, await Reason(Tester(handler)));
        Assert.Equal(1, handler.Calls);
    }

    [Fact]
    public async Task Speech_timeout_and_unreachable_host_are_unavailable_in_one_attempt()
    {
        var slow = new Speech(async ct => { await Task.Delay(Timeout.Infinite, ct); throw new InvalidOperationException(); });
        var tester = new SpeechConnectionTester(new SpeechStore(), new AzureFastTranscriptionClient(new HttpClient(slow))) { Timeout = TimeSpan.FromMilliseconds(100) };
        Assert.Equal("speech-unavailable", await Reason(tester));
        Assert.Equal(1, slow.Calls);

        var unreachable = new Speech(_ => throw new HttpRequestException("No such host."));
        Assert.Equal("speech-unavailable", await Reason(Tester(unreachable)));
        Assert.Equal(1, unreachable.Calls);
    }

    private sealed class Cli(Func<ClaudeCliResult> reply) : IClaudeCli
    {
        public IReadOnlyList<string> Arguments = [];
        public TimeSpan Timeout;

        public Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> arguments, string stdin, IReadOnlyDictionary<string, string> environment, TimeSpan timeout, CancellationToken ct)
        {
            Arguments = arguments;
            Timeout = timeout;
            Assert.Equal(Token, environment["CLAUDE_CODE_OAUTH_TOKEN"]);
            return Task.FromResult(reply());
        }
    }

    private sealed class ClaudeStore : IClaudeConnectionStore
    {
        public Task Save(TenantId t, string? token, CancellationToken ct) => Task.CompletedTask;
        public Task<ClaudeConnection?> Get(TenantId t, CancellationToken ct) => Task.FromResult<ClaudeConnection?>(null);
        public Task<string?> UnprotectToken(TenantId t, CancellationToken ct) => Task.FromResult<string?>(Token);
        public Task Delete(TenantId t, CancellationToken ct) => Task.CompletedTask;
    }

    private static ClaudeConnectionTester Tester(Cli cli) => new(new ClaudeStore(), new ClaudeCall(cli, NullLogger<ClaudeCall>.Instance));

    [Fact]
    public async Task Claude_passes_with_one_haiku_call_and_a_60_second_limit()
    {
        var cli = new Cli(() => new ClaudeCliResult(0, "{\"result\":\"OK\"}", ""));
        await Tester(cli).Run(Tenant, default);

        Assert.Equal("haiku", cli.Arguments[cli.Arguments.ToList().IndexOf("--model") + 1]);
        Assert.Equal(TimeSpan.FromSeconds(60), cli.Timeout);
    }

    [Theory]
    [InlineData("{\"is_error\":true,\"api_error_status\":401}", "claude-auth")]
    [InlineData("{\"is_error\":true,\"api_error_status\":429}", "claude-quota")]
    [InlineData("{\"is_error\":true,\"api_error_status\":500}", "claude-failed")]
    public async Task Claude_maps_the_error_reply(string stdout, string reason) =>
        Assert.Equal(reason, await Reason(Tester(new Cli(() => new ClaudeCliResult(1, stdout, "")))));

    [Fact]
    public async Task Claude_missing_cli_and_timeout_have_their_reasons()
    {
        Assert.Equal("claude-missing", await Reason(Tester(new Cli(() => throw new Win32Exception()))));
        Assert.Equal("claude-unavailable", await Reason(Tester(new Cli(() => throw new TimeoutException()))));
    }
}
