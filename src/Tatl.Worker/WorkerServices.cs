using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Options;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Worker;

public static class WorkerServices
{
    /// <summary>The production wiring of the worker. Program and the tests both call it.</summary>
    public static HostApplicationBuilder AddTatlWorker(this HostApplicationBuilder builder)
    {
        builder.Services.AddTatlTelemetry(builder.Configuration, "tatl-worker");
        builder.Services.AddDbContext<TatlDbContext>(options =>
            TatlDbContext.Configure(options, builder.Configuration.GetConnectionString("Tatl") ?? throw new InvalidOperationException("ConnectionStrings:Tatl is required.")));
        TatlStorageOptions.AddTatlStorage(builder.Services, builder.Configuration);
        builder.Services.AddScoped<IRecordingRepository, PostgresRecordingRepository>();
        builder.Services.AddScoped<IRecordingJoins, PostgresRecordingJoins>();
        builder.Services.AddScoped<IOutputTypeReader, PostgresOutputTypeRepository>();
        builder.Services.AddScoped<IJobQueue, PostgresJobQueue>();
        builder.Services.AddScoped<ISideRequestQueue, SideRequestQueue>();
        builder.Services.AddScoped<IStepStore, PostgresStepStore>();
        builder.Services.AddTatlDataProtection(builder.Configuration, builder.Environment);
        builder.Services.AddScoped<ISpeechConnectionStore, SpeechConnectionStore>();
        builder.Services.AddSingleton(new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(1800) });
        builder.Services.AddSingleton<IFastTranscriptionClient, AzureFastTranscriptionClient>();
        builder.Services.Configure<PipelineOptions>(builder.Configuration.GetSection("Pipeline"));
        builder.Services.AddSingleton<IProcessRunner, ProcessRunner>();
        builder.Services.AddScoped<PipelineRunner>(); // The steps are registered as IPipelineStep, in order.
        builder.Services.AddSingleton<IPipelineStep, ConvertStep>();
        builder.Services.AddScoped<IPipelineStep, TranscribeStep>();
        builder.Services.AddScoped<IClaudeConnectionStore, ClaudeConnectionStore>();
        builder.Services.AddScoped<IStepSettingsStore, PostgresStepSettingsStore>();
        builder.Services.AddSingleton<IClaudeCli>(sp => new ProcessClaudeCli(sp.GetRequiredService<IOptions<PipelineOptions>>().Value.Claude));
        builder.Services.AddSingleton<ClaudeCall>();
        builder.Services.AddScoped<IPipelineStep, CorrectStep>();
        builder.Services.AddScoped<IPipelineStep, SpeakersStep>();
        builder.Services.AddScoped<IPipelineStep, OutputStep>();
        builder.Services.AddScoped<IPipelineStep, FinalizeStep>();
        builder.Services.AddScoped<ISideRequestHandler, HtmlOutputHandler>();
        builder.Services.AddScoped<ISideRequestHandler, TypeTryHandler>();
        builder.Services.AddHostedService<FfmpegCheck>();
        builder.Services.AddHostedService<ClaudeCheck>();
        builder.Services.AddScoped<IWorkerHeartbeat, PostgresWorkerHeartbeat>();
        builder.Services.AddHostedService<HeartbeatService>();
        builder.Services.AddHostedService<PipelineGauges>();
        builder.Services.AddHostedService<Worker>();
        builder.Services.AddScoped<ISideRequestHandler, ClipHandler>();
        builder.Services.AddHostedService<SideRequestWorker>();
        builder.Services.AddScoped<IConnectionTests, PostgresConnectionTests>();
        builder.Services.AddScoped<IConnectionTester, SpeechConnectionTester>();
        builder.Services.AddScoped<IConnectionTester, ClaudeConnectionTester>();
        builder.Services.AddHostedService<ConnectionTestWorker>();
        return builder;
    }
}
