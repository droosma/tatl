using Tatl.Worker;

var builder = Host.CreateApplicationBuilder(args);
builder.AddTatlWorker();
builder.Build().Run();
