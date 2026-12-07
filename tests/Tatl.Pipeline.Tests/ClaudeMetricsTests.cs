using Microsoft.Extensions.Logging.Abstractions;
using Tatl.Pipeline;
using Tatl.TestSupport;

namespace Tatl.Pipeline.Tests;

public class ClaudeMetricsTests
{
    private sealed class Cli(string stdout) : IClaudeCli
    {
        public Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> arguments, string stdin, IReadOnlyDictionary<string, string> environment, TimeSpan timeout, CancellationToken ct) =>
            Task.FromResult(new ClaudeCliResult(0, stdout, ""));
    }

    private static Task Ask(string stdout) =>
        new ClaudeCall(new Cli(stdout), NullLogger<ClaudeCall>.Instance).Ask("metrics-test", "s", "r", "haiku", "in", "token", TimeSpan.FromSeconds(1), default);

    private static bool Mine(Measurement m) => m.Tags.GetValueOrDefault("step") == "metrics-test" || !m.Tags.ContainsKey("step");

    [Fact]
    public async Task Usage_fields_give_token_and_cost_counters_next_to_the_duration()
    {
        using var capture = new MeterCapture();
        await Ask("""{"is_error":false,"result":"ok","total_cost_usd":0.5,"usage":{"input_tokens":2,"output_tokens":230,"cache_creation_input_tokens":10,"cache_read_input_tokens":5}}""");

        var duration = Assert.Single(capture.Of("tatl.claude.duration", Mine));
        Assert.Equal(("metrics-test", "haiku", "Success"), (duration.Tags["step"], duration.Tags["model"], duration.Tags["result"]));
        var tokens = capture.Of("tatl.claude.tokens").ToDictionary(m => m.Tags["type"], m => m.Value);
        Assert.Equal(new Dictionary<string, double> { ["input"] = 2, ["output"] = 230, ["cache"] = 15 }, tokens);
        Assert.Equal(0.5, Assert.Single(capture.Of("tatl.claude.cost_usd")).Value);
        capture.AssertNoForbiddenLabels();
    }

    [Fact]
    public async Task Without_usage_fields_only_the_duration_is_measured()
    {
        using var capture = new MeterCapture();
        await Ask("""{"is_error":false,"result":"ok"}""");

        Assert.Single(capture.Of("tatl.claude.duration", Mine));
        Assert.Empty(capture.Of("tatl.claude.tokens"));
        Assert.Empty(capture.Of("tatl.claude.cost_usd"));
    }
}
