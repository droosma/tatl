using System.Diagnostics;
using System.Diagnostics.Metrics;

namespace Tatl.Core;

/// <summary>The one Meter and ActivitySource of Tatl. Host and worker both register the name.</summary>
public static class TatlTelemetry
{
    public const string Name = "Tatl";
    public static readonly Meter Meter = new(Name);
    public static readonly ActivitySource Source = new(Name);
}
