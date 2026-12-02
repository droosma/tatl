using Tatl.Core;

namespace Tatl.Core.Tests;

public class SpeechSettingsTests
{
    [Theory]
    [InlineData("https://a.cognitiveservices.azure.com", true)]
    [InlineData("https://a.api.cognitive.microsoft.com/", true)]
    [InlineData("http://a.cognitiveservices.azure.com", false)]
    [InlineData("https://evil.example.com", false)]
    [InlineData("https://x.cognitiveservices.azure.com.evil.com", false)]
    [InlineData("not a url", false)]
    [InlineData(null, false)]
    public void Endpoint_rules(string? value, bool valid) => Assert.Equal(valid, SpeechSettings.TryParseEndpoint(value, out _));

    [Theory]
    [InlineData("0123456789abcdef", true)]
    [InlineData("0123456789abcde", false)]
    [InlineData("0123456789abcdef 1", false)]
    [InlineData(null, false)]
    public void Key_rules(string? key, bool valid) => Assert.Equal(valid, SpeechSettings.IsValidKey(key));

    [Fact]
    public void Key_of_129_characters_is_invalid() => Assert.False(SpeechSettings.IsValidKey(new string('a', 129)));
}
