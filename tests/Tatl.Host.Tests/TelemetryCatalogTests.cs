using System.Diagnostics.Metrics;
using System.Runtime.CompilerServices;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Xunit.Abstractions;

namespace Tatl.Host.Tests;

/// <summary>Lists every instrument of the Tatl meter and checks its name and unit. A new instrument that breaks the scheme fails here.</summary>
public partial class TelemetryCatalogTests(ITestOutputHelper output)
{
    // UCUM: a base unit or an annotation in braces. USD is the one currency code, which UCUM does not define.
    private static readonly string[] Units = ["s", "By", "1", "USD"];

    [GeneratedRegex(@"^tatl\.[a-z]+(\.[a-z_]+)+$")] private static partial Regex NamePattern();
    [GeneratedRegex(@"^\{[a-z_]+\}$")] private static partial Regex AnnotationPattern();

    [Fact]
    public void Every_instrument_follows_the_naming_scheme_and_unit()
    {
        foreach (var type in new[] { typeof(PipelineMetrics), typeof(UsageMetrics), typeof(TatlClientTelemetry), typeof(TatlHealth) })
            RuntimeHelpers.RunClassConstructor(type.TypeHandle);
        var found = new List<Instrument>();
        using var listener = new MeterListener { InstrumentPublished = (i, _) => { if (i.Meter == TatlTelemetry.Meter) lock (found) found.Add(i); } };
        listener.Start();
        _ = new PipelineGauges(null!, Options.Create(new TatlStorageOptions()));
        Microsoft.AspNetCore.Builder.WebApplication.CreateBuilder().AddTatlHealth();

        Instrument[] seen; lock (found) seen = found.ToArray(); // other tests publish instruments at the same time
        var catalog = seen.GroupBy(i => i.Name).OrderBy(g => g.Key).ToList();
        foreach (var g in catalog)
        {
            var i = g.First();
            output.WriteLine($"{i.Name} | {i.GetType().Name.Split('`')[0]} | {i.Unit ?? "-"}");
        }
        Assert.True(catalog.Count >= 30, $"found only {catalog.Count} instruments");
        Assert.All(catalog, g =>
        {
            Assert.Matches(NamePattern(), g.Key);
            var unit = g.First().Unit;
            Assert.True(unit is not null && (Units.Contains(unit) || AnnotationPattern().IsMatch(unit)), $"{g.Key} has unit '{unit}'");
        });
    }
}
