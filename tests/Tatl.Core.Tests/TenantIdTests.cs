using Tatl.Core;

namespace Tatl.Core.Tests;

public class TenantIdTests
{
    [Fact]
    public void Parse_round_trips()
    {
        var tenant = TenantId.Parse("github:1");
        Assert.Equal(new TenantId("github", "1"), tenant);
        Assert.Equal("github:1", tenant.ToString());
    }

    [Theory]
    [InlineData("bad")]
    [InlineData(":1")]
    [InlineData("github:")]
    public void Parse_rejects_a_value_without_provider_and_user(string value) =>
        Assert.Throws<FormatException>(() => TenantId.Parse(value));

    [Theory]
    [InlineData("a.M4A", "original.m4a")]
    [InlineData("a", "original")]
    [InlineData("a.m 4", "original")]
    public void Original_keeps_a_short_alphanumeric_extension(string fileName, string expected) =>
        Assert.Equal(expected, ArtifactNames.Original(fileName));
}
