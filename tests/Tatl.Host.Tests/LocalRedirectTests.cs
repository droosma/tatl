namespace Tatl.Host.Tests;

public class LocalRedirectTests
{
    [Theory]
    [InlineData(null, "/")]
    [InlineData("", "/")]
    [InlineData("/", "/")]
    [InlineData("/recordings/1?x=y", "/recordings/1?x=y")]
    public void Same_site_paths_are_accepted(string? value, string expected)
    {
        Assert.True(TatlAuth.TryLocalRedirect(value, out var target));
        Assert.Equal(expected, target);
    }

    [Theory]
    [InlineData("https://evil.example")]
    [InlineData("//evil.example")]
    [InlineData("/\\evil.example")]
    [InlineData("evil")]
    [InlineData("/a\r\nSet-Cookie: x=1")]
    public void Off_site_or_unsafe_targets_are_rejected(string value) =>
        Assert.False(TatlAuth.TryLocalRedirect(value, out _));
}
