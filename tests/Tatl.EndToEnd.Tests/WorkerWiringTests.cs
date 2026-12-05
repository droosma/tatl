using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Tatl.Core.Pipeline;
using Tatl.Worker;

namespace Tatl.EndToEnd.Tests;

[Trait("Backend", "Postgres")]
public class WorkerWiringTests : IDisposable
{
    private readonly string dir = Directory.CreateTempSubdirectory("tatl-di-").FullName;

    public void Dispose() => Directory.Delete(dir, true);

    [Fact]
    public void Worker_host_with_the_production_config_shape_resolves_Worker_PipelineRunner_and_every_step()
    {
        var builder = Microsoft.Extensions.Hosting.Host.CreateApplicationBuilder(new HostApplicationBuilderSettings { EnvironmentName = "Production" });
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ConnectionStrings:Tatl"] = "Host=localhost;Database=tatl;Username=u;Password=p",
            ["Storage:DataRoot"] = dir,
            ["DataProtection:CertificatePath"] = TatlStack.NewCertificate(dir, "pw"),
            ["DataProtection:CertificatePassword"] = "pw",
            ["Pipeline:Ffmpeg"] = "ffmpeg",
        });
        builder.AddTatlWorker();
        using var host = builder.Build();

        Assert.Single(host.Services.GetServices<IHostedService>().OfType<Tatl.Worker.Worker>());
        using var scope = host.Services.CreateScope();
        Assert.NotNull(scope.ServiceProvider.GetRequiredService<PipelineRunner>());
        Assert.Equal(["convert", "transcribe", "correct", "speakers", "output", "finalize"], scope.ServiceProvider.GetServices<IPipelineStep>().Select(s => s.Name));
    }
}
