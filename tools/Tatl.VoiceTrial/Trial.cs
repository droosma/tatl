using System.Globalization;
using System.Text;

namespace Tatl.VoiceTrial;

/// <summary>One named speaker of one recording: the mean embedding of its segments.</summary>
public sealed record Sample(string RecordingId, string Name, float[] Embedding);

public sealed record ThresholdRow(double Threshold, int Known, int Correct, int WrongName, int Missed, int Unknown, int FalseAccept);

public sealed record TrialReport(int Recordings, int Names, int Samples, IReadOnlyList<ThresholdRow> Rows);

public static class Trial
{
    // Attendees merge by case in Tatl, so "Ann" and "ann" are one voice.
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    /// <summary>Cosine similarity of two embeddings of equal length. A zero vector is similar to nothing: 0.</summary>
    public static double Cosine(float[] a, float[] b)
    {
        if (a.Length != b.Length)
            throw new ArgumentException($"Embeddings differ in length: {a.Length} and {b.Length}.");

        double dot = 0, normA = 0, normB = 0;
        for (var i = 0; i < a.Length; i++)
        {
            dot += (double)a[i] * b[i];
            normA += (double)a[i] * a[i];
            normB += (double)b[i] * b[i];
        }

        return normA == 0 || normB == 0 ? 0 : dot / Math.Sqrt(normA * normB);
    }

    /// <summary>Leave one recording out: enroll each name as the mean of its samples in the other recordings.
    /// A held-out sample whose name is enrolled is Known: Correct when the best name is its name with score >= t,
    /// WrongName when another name scores best with score >= t, Missed when the best score &lt; t.
    /// A held-out sample whose name is not enrolled is Unknown: FalseAccept when the best score >= t.</summary>
    public static TrialReport Run(IReadOnlyList<Sample> samples, IReadOnlyList<double> thresholds)
    {
        var scored = samples
            .GroupBy(s => s.RecordingId)
            .SelectMany(heldOut =>
            {
                var enrolled = samples
                    .Where(s => s.RecordingId != heldOut.Key)
                    .GroupBy(s => s.Name, Names)
                    .Select(g => (Name: g.Key, Embedding: Mean(g.Select(s => s.Embedding).ToList())))
                    .ToList();

                return heldOut.Select(sample =>
                {
                    var best = enrolled
                        .Select(e => (e.Name, Score: Cosine(sample.Embedding, e.Embedding)))
                        .OrderByDescending(e => e.Score)
                        .FirstOrDefault();
                    return (
                        Known: enrolled.Any(e => Names.Equals(e.Name, sample.Name)),
                        Right: Names.Equals(best.Name, sample.Name),
                        // Nobody enrolled: there is no score that can pass a threshold.
                        Score: enrolled.Count == 0 ? double.NegativeInfinity : best.Score);
                });
            })
            .ToList();

        var known = scored.Where(s => s.Known).ToList();
        var unknown = scored.Where(s => !s.Known).ToList();
        var rows = thresholds
            .Select(t => new ThresholdRow(
                t,
                known.Count,
                known.Count(s => s.Score >= t && s.Right),
                known.Count(s => s.Score >= t && !s.Right),
                known.Count(s => s.Score < t),
                unknown.Count,
                unknown.Count(s => s.Score >= t)))
            .ToList();

        return new TrialReport(
            samples.Select(s => s.RecordingId).Distinct().Count(),
            samples.Select(s => s.Name).Distinct(Names).Count(),
            samples.Count,
            rows);
    }

    /// <summary>A plain-text table of counts and percentages, without names or recording ids.
    /// Correct, wrong name and missed are shares of the known samples; false accept is a share of the unknown samples.</summary>
    public static string Format(TrialReport report)
    {
        const string columns = "{0,-9}  {1,5}  {2,11}  {3,11}  {4,11}  {5,7}  {6,12}";
        var text = new StringBuilder()
            .Append(CultureInfo.InvariantCulture, $"Recordings: {report.Recordings}, names: {report.Names}, samples: {report.Samples}\n")
            .AppendFormat(columns, "Threshold", "Known", "Correct", "Wrong name", "Missed", "Unknown", "False accept")
            .Append('\n');

        foreach (var row in report.Rows)
        {
            text.AppendFormat(
                    columns,
                    row.Threshold.ToString("0.00", CultureInfo.InvariantCulture),
                    row.Known,
                    Share(row.Correct, row.Known),
                    Share(row.WrongName, row.Known),
                    Share(row.Missed, row.Known),
                    row.Unknown,
                    Share(row.FalseAccept, row.Unknown))
                .Append('\n');
        }

        return text.ToString();
    }

    private static string Share(int count, int total) =>
        total == 0 ? "-" : string.Create(CultureInfo.InvariantCulture, $"{count} ({100.0 * count / total:0}%)");

    private static float[] Mean(IReadOnlyList<float[]> embeddings)
    {
        var mean = new float[embeddings[0].Length];
        foreach (var embedding in embeddings)
        {
            if (embedding.Length != mean.Length)
                throw new ArgumentException($"Embeddings differ in length: {mean.Length} and {embedding.Length}.");
            for (var i = 0; i < mean.Length; i++)
                mean[i] += embedding[i] / embeddings.Count;
        }

        return mean;
    }
}
