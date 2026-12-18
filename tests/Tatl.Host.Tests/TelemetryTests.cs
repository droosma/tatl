using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using OpenTelemetry;
using OpenTelemetry.Logs;
using OpenTelemetry.Metrics;
using OpenTelemetry.Trace;
using Tatl.Core;
using Xunit.Abstractions;

namespace Tatl.Host.Tests;

public class TelemetryTests(ITestOutputHelper output)
{
    private static WebApplicationFactory<Program> Factory(string endpoint, Action<IServiceCollection>? more = null) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(b =>
        {
            b.UseSetting("OTEL_EXPORTER_OTLP_ENDPOINT", endpoint);
            if (more is not null) b.ConfigureServices(more);
        });

    [Fact]
    public void Endpoint_empty_registers_no_provider()
    {
        using var factory = Factory("");
        factory.CreateClient();
        Assert.Null(factory.Services.GetService<MeterProvider>());
        Assert.Null(factory.Services.GetService<TracerProvider>());
        Assert.Null(factory.Services.GetService<LoggerProvider>());
        output.WriteLine("telemetry off: OTEL_EXPORTER_OTLP_ENDPOINT is empty, no MeterProvider, TracerProvider or LoggerProvider registered");
    }

    [Fact]
    public async Task Endpoint_set_exports_metric_span_and_log()
    {
        var metrics = new List<Metric>();
        var spans = new List<System.Diagnostics.Activity>();
        var logs = new List<LogRecord>();
        using var factory = Factory("http://127.0.0.1:4317", s =>
        {
            s.ConfigureOpenTelemetryMeterProvider(m => m.AddInMemoryExporter(metrics));
            s.ConfigureOpenTelemetryTracerProvider(t => t.AddInMemoryExporter(spans));
            s.ConfigureOpenTelemetryLoggerProvider(l => l.AddInMemoryExporter(logs));
        });

        Assert.True((await factory.CreateClient().GetAsync("/health")).IsSuccessStatusCode);
        using (TatlTelemetry.Source.StartActivity("test-span")) { }
        factory.Services.GetRequiredService<ILogger<TelemetryTests>>().LogInformation("hello telemetry");

        factory.Services.GetRequiredService<MeterProvider>().ForceFlush();
        factory.Services.GetRequiredService<TracerProvider>().ForceFlush();
        factory.Services.GetRequiredService<LoggerProvider>().ForceFlush();

        // Background exporters can still add items, so read stable copies.
        var metricSnap = Snapshot(metrics); var spanSnap = Snapshot(spans); var logSnap = Snapshot(logs);

        Assert.Contains(metricSnap, m => m.Name == "http.server.request.duration");
        Assert.Contains(spanSnap, s => s.OperationName == "test-span");
        Assert.Contains(logSnap, l => l.Body == "hello telemetry" || l.FormattedMessage == "hello telemetry");
        output.WriteLine($"metric: {metricSnap.First(m => m.Name == "http.server.request.duration").Name}");
        output.WriteLine($"span: {spanSnap.First(s => s.OperationName == "test-span").OperationName}");
        output.WriteLine($"log: {logSnap.First(l => l.Body == "hello telemetry" || l.FormattedMessage == "hello telemetry").Body ?? "hello telemetry"}");
    }

    private static T[] Snapshot<T>(List<T> list)
    {
        while (true)
        {
            try { return list.ToArray(); }
            catch (InvalidOperationException) { }
        }
    }
}
