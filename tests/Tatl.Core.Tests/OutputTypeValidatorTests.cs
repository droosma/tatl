using Tatl.Core;

namespace Tatl.Core.Tests;

public class OutputTypeValidatorTests
{
    [Fact]
    public void Valid_input_and_boundaries_pass()
    {
        Assert.Empty(OutputTypeValidator.Validate("Meeting", "Do it."));
        Assert.Empty(OutputTypeValidator.Validate(new string('a', 60), new string('b', 20_000)));
    }

    [Fact]
    public void Status_line_over_80_characters_fails()
    {
        Assert.Contains("statusLine: at most 80 characters.", OutputTypeValidator.Validate("n", "x", new string('s', 81)));
        Assert.Empty(OutputTypeValidator.Validate("n", "x", new string('s', 80)));
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData(null)]
    public void Empty_name_fails(string? name) => Assert.Contains("name: must be 1 to 60 characters.", OutputTypeValidator.Validate(name, "x"));

    [Fact]
    public void Name_of_61_characters_fails_and_trimming_is_applied_first()
    {
        Assert.Contains("name: must be 1 to 60 characters.", OutputTypeValidator.Validate(new string('a', 61), "x"));
        Assert.Empty(OutputTypeValidator.Validate("  " + new string('a', 60) + "  ", "x"));
    }

    [Theory]
    [InlineData("")]
    [InlineData(null)]
    public void Empty_instructions_fail(string? text) => Assert.Contains("instructions: must be 1 to 20000 characters.", OutputTypeValidator.Validate("n", text));

    [Fact]
    public void Instructions_of_20001_characters_fail() =>
        Assert.Contains("instructions: must be 1 to 20000 characters.", OutputTypeValidator.Validate("n", new string('b', 20_001)));
}
