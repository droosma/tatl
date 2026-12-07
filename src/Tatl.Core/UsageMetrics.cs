using System.Diagnostics.Metrics;

namespace Tatl.Core;

/// <summary>The usage instruments of Tatl, created once on <see cref="TatlTelemetry.Meter"/>. Every label has a fixed set of values.</summary>
public static class UsageMetrics
{
    private static readonly Meter M = TatlTelemetry.Meter;

    public static readonly Counter<long> RecordingsCreated = M.CreateCounter<long>("tatl.recordings.created", "{recording}");
    public static readonly Counter<long> RecordingsDone = M.CreateCounter<long>("tatl.recordings.done", "{recording}");
    public static readonly Counter<long> RecordingsDeleted = M.CreateCounter<long>("tatl.recordings.deleted", "{recording}");
    public static readonly Counter<long> RecordingsRetried = M.CreateCounter<long>("tatl.recordings.retried", "{recording}");
    public static readonly Counter<double> AudioSeconds = M.CreateCounter<double>("tatl.audio.seconds", "s");
    public static readonly Counter<long> DetailsAutoConfirmed = M.CreateCounter<long>("tatl.details.auto_confirmed", "{recording}");
    public static readonly Counter<long> QuestionsAsked = M.CreateCounter<long>("tatl.questions.asked", "{question}");
    public static readonly Counter<long> QuestionsAnswered = M.CreateCounter<long>("tatl.questions.answered", "{question}");
    public static readonly Counter<long> QuestionsSkipAll = M.CreateCounter<long>("tatl.questions.skip_all", "{recording}");
    public static readonly Counter<long> SpeakerLabels = M.CreateCounter<long>("tatl.speakers.labels", "{speaker}");
    public static readonly Counter<long> SpeakersAskAgain = M.CreateCounter<long>("tatl.speakers.ask_again", "{speaker}");
    public static readonly Histogram<double> StateDuration = M.CreateHistogram<double>("tatl.state.duration", "s");
    public static readonly Histogram<double> TimeToDone = M.CreateHistogram<double>("tatl.recording.time_to_done", "s");

    /// <summary>The recording left <paramref name="state"/>, which it entered at <paramref name="since"/>.</summary>
    public static void StateLeft(string state, DateTimeOffset since, DateTimeOffset now) =>
        StateDuration.Record(Math.Max(0, (now - since).TotalSeconds), new KeyValuePair<string, object?>("state", state));

    /// <summary>The label is <c>seeded</c> for the type that Tatl creates, <c>custom</c> for any other: the type id has no fixed set.</summary>
    public static void Done(DateTimeOffset uploadedAt, DateTimeOffset now, bool seededType)
    {
        RecordingsDone.Add(1, new KeyValuePair<string, object?>("output_type", seededType ? "seeded" : "custom"));
        TimeToDone.Record(Math.Max(0, (now - uploadedAt).TotalSeconds));
    }

    public static void Count(Counter<long> counter, string label, string value, long n = 1)
    {
        if (n > 0) counter.Add(n, new KeyValuePair<string, object?>(label, value));
    }
}
