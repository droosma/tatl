using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using OpenTelemetry.Logs;
using OpenTelemetry.Metrics;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;
using Tatl.Core;

namespace Tatl.Adapters;

public static class TatlTelemetryExtensions
{
    public const string EndpointKey = "OTEL_EXPORTER_OTLP_ENDPOINT";

    /// <summary>Exports metrics, traces and logs over OTLP. Does nothing when OTEL_EXPORTER_OTLP_ENDPOINT is empty.</summary>
    public static IServiceCollection AddTatlTelemetry(this IServiceCollection services, IConfiguration config, string serviceName)
    {
        if (string.IsNullOrWhiteSpace(config[EndpointKey])) return services;
        services.AddOpenTelemetry()
            .ConfigureResource(r => r.AddService(serviceName))
            .WithMetrics(m => m.AddMeter(TatlTelemetry.Name, "Npgsql").AddHttpClientInstrumentation().AddRuntimeInstrumentation().AddOtlpExporter())
            .WithTracing(t => t.AddSource(TatlTelemetry.Name).AddHttpClientInstrumentation().AddSource("Npgsql").AddOtlpExporter())
            .WithLogging(l => l.AddOtlpExporter());
        return services;
    }
}
