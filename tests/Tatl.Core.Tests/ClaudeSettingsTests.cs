using Tatl.Core;

namespace Tatl.Core.Tests;

public class ClaudeSettingsTests
{
    [Theory]
    [InlineData("haiku", true)]
    [InlineData("sonnet", true)]
    [InlineData("claude-haiku-4-5", true)]
    [InlineData("--tools=x", false)]
    [InlineData("-p", false)]
    [InlineData("Haiku", false)]
    [InlineData("a b", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    [InlineData("haiku\n", false)]
    public void Model_rules(string? model, bool valid) => Assert.Equal(valid, ClaudeSettings.IsValidModel(model));

    [Fact]
    public void Model_length_limit()
    {
        Assert.True(ClaudeSettings.IsValidModel(new string('a', 64)));
        Assert.False(ClaudeSettings.IsValidModel(new string('a', 65)));
    }

    [Theory]
    [InlineData(19, false)]
    [InlineData(20, true)]
    [InlineData(100, true)]
    [InlineData(512, true)]
    [InlineData(513, false)]
    public void Token_length_rules(int length, bool valid) => Assert.Equal(valid, ClaudeSettings.IsValidToken(new string('a', length)));

    [Theory]
    [InlineData("0123456789 0123456789")]
    [InlineData("0123456789é0123456789")]
    [InlineData("0123456789\t0123456789")]
    [InlineData(null)]
    public void Token_with_space_non_ascii_or_null_is_invalid(string? token) => Assert.False(ClaudeSettings.IsValidToken(token));
}
