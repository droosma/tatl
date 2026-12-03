using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Tatl.Adapters.Postgres;
using Testcontainers.PostgreSql;

namespace Tatl.Adapters.Tests;

public sealed class DataProtectionTests : IDisposable
{
    private readonly string dir = Directory.CreateTempSubdirectory("tatl-dp").FullName;

    public void Dispose() => Directory.Delete(dir, true);

    private string NewPfx(string name)
    {
        using var rsa = RSA.Create(2048);
        var request = new CertificateRequest($"CN={name}", rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        using var cert = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddDays(30));
        var path = Path.Combine(dir, name + ".pfx");
        File.WriteAllBytes(path, cert.Export(X509ContentType.Pfx, "pw"));
        return path;
    }

    private sealed class Env(string name) : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = name;
        public string ApplicationName { get; set; } = "t";
        public string ContentRootPath { get; set; } = ".";
        public IFileProvider ContentRootFileProvider { get; set; } = null!;
    }

    private sealed class Capture : ILoggerProvider, ILogger
    {
        public List<(LogLevel Level, string Message)> Lines { get; } = [];
        public ILogger CreateLogger(string categoryName) => this;
        public void Dispose() { }
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
            => Lines.Add((logLevel, formatter(state, exception)));
    }

    private static IConfiguration Config(string? path) => new ConfigurationBuilder().AddInMemoryCollection(
        path is null ? [] : new Dictionary<string, string?> { ["DataProtection:CertificatePath"] = path, ["DataProtection:CertificatePassword"] = "pw" }).Build();

    [Fact]
    public void Production_without_a_certificate_throws()
    {
        Assert.Throws<InvalidOperationException>(() =>
            new ServiceCollection().AddTatlDataProtection(Config(null), new Env("Production")));
    }

    [Fact]
    public void Production_with_an_unreadable_certificate_throws()
    {
        var bad = Path.Combine(dir, "bad.pfx");
        File.WriteAllText(bad, "not a pfx");
        Assert.ThrowsAny<Exception>(() =>
            new ServiceCollection().AddTatlDataProtection(Config(bad), new Env("Production")));
    }

    [Fact]
    public void Development_without_a_certificate_starts_and_warns_once()
    {
        var capture = new Capture();
        var services = new ServiceCollection().AddLogging(l => l.AddProvider(capture));
        services.AddDbContext<TatlDbContext>(o => TatlDbContext.Configure(o, "Host=localhost;Database=x"));
        services.AddTatlDataProtection(Config(null), new Env("Development"));
        using var provider = services.BuildServiceProvider();

        _ = provider.GetRequiredService<IDataProtectionProvider>().CreateProtector("a");
        _ = provider.GetRequiredService<Microsoft.Extensions.Options.IOptions<Microsoft.AspNetCore.DataProtection.KeyManagement.KeyManagementOptions>>().Value;

        Assert.Single(capture.Lines, l => l.Level == LogLevel.Warning && l.Message.Contains("CertificatePath"));
    }

    [Trait("Backend", "Postgres")]
    public sealed class WithPostgres : IAsyncLifetime
    {
        private readonly DataProtectionTests outer = new();
        private readonly PostgreSqlContainer postgres = new PostgreSqlBuilder("postgres:17-alpine").Build();

        public Task InitializeAsync() => postgres.StartAsync();

        public async Task DisposeAsync()
        {
            outer.Dispose();
            await postgres.DisposeAsync();
        }

        private ServiceProvider Services(string pfx)
        {
            var services = new ServiceCollection();
            services.AddDbContext<TatlDbContext>(o => TatlDbContext.Configure(o, postgres.GetConnectionString()));
            services.AddTatlDataProtection(Config(pfx), new Env("Production"));
            return services.BuildServiceProvider();
        }

        [Fact]
        public async Task Key_ring_is_encrypted_and_only_the_same_certificate_can_read_it()
        {
            var pfx = outer.NewPfx("one");
            string cipher;
            using (var host = Services(pfx))
            {
                await host.GetRequiredService<TatlDbContext>().Database.MigrateAsync();
                cipher = host.GetRequiredService<IDataProtectionProvider>().CreateProtector("speech").Protect("secret");
            }

            using (var worker = Services(pfx))
            {
                var xml = (await worker.GetRequiredService<TatlDbContext>().DataProtectionKeys.AsNoTracking().ToListAsync())
                    .Select(k => k.Xml).ToList();
                Assert.NotEmpty(xml);
                Assert.All(xml, x => Assert.Contains("encryptedSecret", x));
                Assert.All(xml, x => Assert.DoesNotContain("<value>", x));
                Assert.Equal("secret", worker.GetRequiredService<IDataProtectionProvider>().CreateProtector("speech").Unprotect(cipher));
            }

            using var other = Services(outer.NewPfx("two"));
            Assert.ThrowsAny<CryptographicException>(() =>
                other.GetRequiredService<IDataProtectionProvider>().CreateProtector("speech").Unprotect(cipher));
        }
    }
}
