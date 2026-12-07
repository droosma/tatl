using System.Diagnostics;
using System.Diagnostics.Metrics;
using Tatl.Core.Pipeline;

namespace Tatl.Core;

/// <summary>
/// The instruments of the pipeline, created once on <see cref="TatlTelemetry.Meter"/>.
/// Labels hold fixed-set values only. The recording id goes on spans, never on a metric.
/// </summary>
public static class PipelineMetrics
{
    public static readonly Histogram<double> StepDuration = TatlTelemetry.Meter.CreateHistogram<double>("tatl.step.duration", "s");
    public static readonly Counter<long> LeaseExpired = TatlTelemetry.Meter.CreateCounter<long>("tatl.job.lease_expired", "{lease}");
    public static readonly Histogram<int> JobAttempts = TatlTelemetry.Meter.CreateHistogram<int>("tatl.job.attempts", "{attempt}");
    public static readonly Histogram<double> ClaudeDuration = TatlTelemetry.Meter.CreateHistogram<double>("tatl.claude.duration", "s");
    public static readonly Counter<long> ClaudeTokens = TatlTelemetry.Meter.CreateCounter<long>("tatl.claude.tokens", "{token}");
    public static readonly Counter<double> ClaudeCost = TatlTelemetry.Meter.CreateCounter<double>("tatl.claude.cost_usd", "USD");
    public static readonly Histogram<double> SpeechDuration = TatlTelemetry.Meter.CreateHistogram<double>("tatl.speech.duration", "s");
    public static readonly Counter<double> SpeechAudio = TatlTelemetry.Meter.CreateCounter<double>("tatl.speech.audio_seconds", "s");
    public static readonly Counter<long> SpeechErrors = TatlTelemetry.Meter.CreateCounter<long>("tatl.speech.errors", "{error}");

    private static KeyValuePair<string, object?> Tag(string key, object value) => new(key, value);

    public static void Step(string step, string outcome, string reason, TimeSpan elapsed) =>
        StepDuration.Record(elapsed.TotalSeconds, new("step", step), new("outcome", outcome), new("reason", reason));

    public static void Claude(string step, string model, string result, TimeSpan elapsed, long input, long output, long cache, double? costUsd)
    {
        ClaudeDuration.Record(elapsed.TotalSeconds, new("step", step), new("model", model), new("result", result));
        if (input + output + cache == 0 && costUsd is null) return;
        ClaudeTokens.Add(input, Tag("type", "input"));
        ClaudeTokens.Add(output, Tag("type", "output"));
        ClaudeTokens.Add(cache, Tag("type", "cache"));
        if (costUsd is { } c) ClaudeCost.Add(c, new KeyValuePair<string, object?>("step", step), new("model", model));
    }

    public static void Speech(TimeSpan elapsed, string? errorReason)
    {
        SpeechDuration.Record(elapsed.TotalSeconds, Tag("result", errorReason is null ? "ok" : "error"));
        if (errorReason is not null) SpeechErrors.Add(1, Tag("reason", errorReason));
    }

    /// <summary>The outcome label of a failed step: blocked for <see cref="PipelineBlocked"/>, failed for any other error.</summary>
    public static (string Outcome, string Reason) OutcomeOf(Exception e) =>
        (e is PipelineBlocked ? "blocked" : "failed", PipelineFailure.ReasonOf(e));
}
