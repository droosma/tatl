using System.Diagnostics.Metrics;

namespace Tatl.TestSupport;

public sealed record Measurement(string Instrument, double Value, IReadOnlyDictionary<string, string> Tags);

/// <summary>Collects every measurement that the Tatl meter reports while it lives.</summary>
public sealed class MeterCapture : IDisposable
{
    public static readonly string[] ForbiddenLabels = ["title", "attendee", "file", "recording", "tag", "transcript", "prompt", "message", "error", "text", "name", "email", "user", "id"];

    private readonly MeterListener listener = new();
    private readonly List<Measurement> items = [];

    public MeterCapture()
    {
        listener.InstrumentPublished = (instrument, l) => { if (instrument.Meter.Name == "Tatl") l.EnableMeasurementEvents(instrument); };
        listener.SetMeasurementEventCallback<double>((i, v, t, _) => Add(i, v, t));
        listener.SetMeasurementEventCallback<long>((i, v, t, _) => Add(i, v, t));
        listener.SetMeasurementEventCallback<int>((i, v, t, _) => Add(i, v, t));
        listener.Start();
    }

    private void Add(Instrument instrument, double value, ReadOnlySpan<KeyValuePair<string, object?>> tags)
    {
        var map = tags.ToArray().ToDictionary(t => t.Key, t => t.Value?.ToString() ?? "");
        lock (items) items.Add(new Measurement(instrument.Name, value, map));
    }

    /// <summary>Reads the observable gauges once.</summary>
    public void Observe() => listener.RecordObservableInstruments();

    public IReadOnlyList<Measurement> Of(string instrument, Func<Measurement, bool>? where = null)
    {
        lock (items) return [.. items.Where(m => m.Instrument == instrument && (where?.Invoke(m) ?? true))];
    }

    public void AssertNoForbiddenLabels()
    {
        lock (items)
            foreach (var m in items)
                foreach (var key in m.Tags.Keys)
                    if (ForbiddenLabels.Contains(key)) throw new InvalidOperationException($"{m.Instrument} has the label '{key}'.");
    }

    public void Dispose() => listener.Dispose();
}
