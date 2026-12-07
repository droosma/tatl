using System.Diagnostics.Metrics;
using Tatl.Core;

namespace Tatl.TestSupport;

/// <summary>Collects every measurement of the Tatl meter. Tests that use it share the xunit collection <c>UsageMetrics</c>, because the meter is static.</summary>
public sealed class MetricCapture : IDisposable
{
    public sealed record Sample(string Instrument, double Value, IReadOnlyDictionary<string, string?> Tags);

    private readonly MeterListener listener = new();
    private readonly List<Sample> samples = [];

    public MetricCapture()
    {
        listener.InstrumentPublished = (instrument, l) => { if (instrument.Meter == TatlTelemetry.Meter) l.EnableMeasurementEvents(instrument); };
        listener.SetMeasurementEventCallback<long>((i, v, t, _) => Add(i, v, t));
        listener.SetMeasurementEventCallback<double>((i, v, t, _) => Add(i, v, t));
        listener.Start();
    }

    private void Add(Instrument instrument, double value, ReadOnlySpan<KeyValuePair<string, object?>> tags)
    {
        var map = tags.ToArray().ToDictionary(t => t.Key, t => t.Value?.ToString());
        lock (samples) samples.Add(new Sample(instrument.Name, value, map));
    }

    public IReadOnlyList<Sample> Samples { get { lock (samples) return [.. samples]; } }

    public IReadOnlyList<Sample> Of(string instrument) => [.. Samples.Where(s => s.Instrument == instrument)];

    /// <summary>The sum of one instrument for one label value.</summary>
    public double Sum(string instrument, string label, string value) => Of(instrument).Where(s => s.Tags.GetValueOrDefault(label) == value).Sum(s => s.Value);

    public void Dispose() => listener.Dispose();
}
