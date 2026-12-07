using Tatl.Core;
using Tatl.TestSupport;
using Xunit.Abstractions;

namespace Tatl.Core.Tests;

[Collection("UsageMetrics")]
public class UsageMetricsTests(ITestOutputHelper output)
{
    private static readonly string[] AllowedLabels = ["state", "source", "output_type", "kind", "result"];

    [Fact]
    public void Leaving_AwaitingAnswers_after_90_seconds_records_90_seconds_for_that_state()
    {
        using var metrics = new MetricCapture();
        var since = new DateTimeOffset(2026, 12, 7, 10, 0, 0, TimeSpan.Zero);
        UsageMetrics.StateLeft(nameof(RecordingState.AwaitingAnswers), since, since.AddSeconds(90));
        var sample = Assert.Single(metrics.Of("tatl.state.duration"));
        Assert.Equal(90, sample.Value);
        Assert.Equal(nameof(RecordingState.AwaitingAnswers), sample.Tags["state"]);
    }

    [Fact]
    public void Every_instrument_records_a_sample_and_only_fixed_set_labels()
    {
        using var metrics = new MetricCapture();
        var t = DateTimeOffset.UnixEpoch;
        UsageMetrics.Count(UsageMetrics.RecordingsCreated, "source", "share");
        UsageMetrics.Done(t, t.AddSeconds(60), seededType: true);
        UsageMetrics.RecordingsDeleted.Add(1);
        UsageMetrics.RecordingsRetried.Add(1);
        UsageMetrics.AudioSeconds.Add(30);
        UsageMetrics.DetailsAutoConfirmed.Add(1);
        UsageMetrics.Count(UsageMetrics.QuestionsAsked, "kind", "term");
        UsageMetrics.Count(UsageMetrics.QuestionsAnswered, "result", "answered");
        UsageMetrics.QuestionsSkipAll.Add(1);
        UsageMetrics.Count(UsageMetrics.SpeakerLabels, "result", "kept");
        UsageMetrics.SpeakersAskAgain.Add(1);
        UsageMetrics.StateLeft(nameof(RecordingState.Writing), t, t.AddSeconds(5));

        string[] names = ["tatl.recordings.created", "tatl.recordings.done", "tatl.recordings.deleted", "tatl.recordings.retried", "tatl.audio.seconds",
            "tatl.details.auto_confirmed", "tatl.questions.asked", "tatl.questions.answered", "tatl.questions.skip_all", "tatl.speakers.labels",
            "tatl.speakers.ask_again", "tatl.state.duration", "tatl.recording.time_to_done"];
        foreach (var name in names)
        {
            var sample = metrics.Of(name).First();
            Assert.All(sample.Tags.Keys, k => Assert.Contains(k, AllowedLabels));
            output.WriteLine($"{sample.Instrument} = {sample.Value} {{{string.Join(", ", sample.Tags.Select(k => $"{k.Key}={k.Value}"))}}}");
        }

        Assert.Equal("seeded", metrics.Of("tatl.recordings.done").Single().Tags["output_type"]);
    }
}
