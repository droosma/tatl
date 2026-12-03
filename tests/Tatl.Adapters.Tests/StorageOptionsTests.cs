using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Tatl.Core;

namespace Tatl.Adapters.Tests;

public class StorageOptionsTests
{
    private static ServiceProvider Provider(string? root)
    {
        var config = new Microsoft.Extensions.Configuration.ConfigurationBuilder()
            .AddInMemoryCollection(root is null ? [] : new Dictionary<string, string?> { ["Storage:DataRoot"] = root }).Build();
        return TatlStorageOptions.AddTatlStorage(new ServiceCollection(), config).BuildServiceProvider();
    }

    [Fact]
    public void Absolute_root_is_used() =>
        Assert.Equal("/tmp/x", Provider("/tmp/x").GetRequiredService<IOptions<TatlStorageOptions>>().Value.DataRoot);

    [Theory]
    [InlineData(null)]
    [InlineData("data")]
    public void Missing_or_relative_root_throws(string? root) =>
        Assert.Throws<OptionsValidationException>(() => Provider(root).GetRequiredService<IArtifactStore>());
}
