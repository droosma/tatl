using Microsoft.AspNetCore.DataProtection;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;
using Tatl.Worker;

var builder = Host.CreateApplicationBuilder(args);
builder.Services.AddDbContext<TatlDbContext>(options =>
    TatlDbContext.Configure(options, builder.Configuration.GetConnectionString("Tatl") ?? throw new InvalidOperationException("ConnectionStrings:Tatl is required.")));
builder.Services.AddSingleton<IArtifactStore>(new DiskArtifactStore(builder.Configuration["Storage:DataRoot"] ?? "data"));
builder.Services.AddScoped<IRecordingRepository, PostgresRecordingRepository>();
builder.Services.AddScoped<IJobQueue, PostgresJobQueue>();
builder.Services.AddScoped<IStepStore, PostgresStepStore>();
builder.Services.AddDataProtection().SetApplicationName("tatl").PersistKeysToDbContext<TatlDbContext>();
builder.Services.AddSingleton<ISpeechKeyProtector, SpeechKeyProtector>();
builder.Services.AddScoped<ISpeechConnectionStore, SpeechConnectionStore>();
builder.Services.AddSingleton(new HttpClient { Timeout = TimeSpan.FromSeconds(1800) });
builder.Services.AddSingleton<IFastTranscriptionClient, AzureFastTranscriptionClient>();
builder.Services.AddScoped<PipelineRunner>(); // The steps are registered as IPipelineStep, in order.
// ConvertStep goes before this line when it lands.
builder.Services.AddScoped<IPipelineStep, TranscribeStep>();
builder.Services.AddHostedService<Worker>();

builder.Build().Run();
