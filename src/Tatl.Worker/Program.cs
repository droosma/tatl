using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Worker;

var builder = Host.CreateApplicationBuilder(args);
builder.Services.AddDbContext<TatlDbContext>(options =>
    TatlDbContext.Configure(options, builder.Configuration.GetConnectionString("Tatl") ?? throw new InvalidOperationException("ConnectionStrings:Tatl is required.")));
builder.Services.AddSingleton<IArtifactStore>(new DiskArtifactStore(builder.Configuration["Storage:DataRoot"] ?? "data"));
builder.Services.AddScoped<IRecordingRepository, PostgresRecordingRepository>();
builder.Services.AddScoped<IJobQueue, PostgresJobQueue>();
builder.Services.AddScoped<IStepStore, PostgresStepStore>();
builder.Services.AddScoped<PipelineRunner>(); // The steps are registered as IPipelineStep, in order. None yet.
builder.Services.AddHostedService<Worker>();

builder.Build().Run();
