using Tatl.Core.Pipeline;

namespace Tatl.Core.Tests;

public class FailureCodeTests
{
    [Theory]
    [InlineData(FailureCode.SpeechNotConfigured, "speech-not-configured")]
    [InlineData(FailureCode.SpeechAuth, "speech-auth")]
    [InlineData(FailureCode.SpeechUnavailable, "speech-unavailable")]
    [InlineData(FailureCode.SpeechTruncated, "speech-truncated")]
    [InlineData(FailureCode.SpeechEmpty, "speech-empty")]
    [InlineData(FailureCode.FfmpegMissing, "ffmpeg-missing")]
    [InlineData(FailureCode.FfmpegFailed, "ffmpeg-failed")]
    [InlineData(FailureCode.OriginalMissing, "original-missing")]
    [InlineData(FailureCode.Internal, "internal")]
    [InlineData(FailureCode.ClaudeNotConfigured, "claude-not-configured")]
    [InlineData(FailureCode.ClaudeAuth, "claude-auth")]
    [InlineData(FailureCode.ClaudeQuota, "claude-quota")]
    [InlineData(FailureCode.ClaudeMissing, "claude-missing")]
    [InlineData(FailureCode.ClaudeUnavailable, "claude-unavailable")]
    [InlineData(FailureCode.ClaudeFailed, "claude-failed")]
    public void Every_code_has_its_reason(FailureCode code, string reason) => Assert.Equal(reason, code.ToReason());

    [Fact]
    public void Every_code_has_a_distinct_reason() =>
        Assert.Equal(Enum.GetValues<FailureCode>().Length, Enum.GetValues<FailureCode>().Select(c => c.ToReason()).Distinct().Count());

    [Fact]
    public void Unknown_exception_gives_internal_and_hides_the_message() =>
        Assert.Equal("internal", PipelineFailure.ReasonOf(new InvalidOperationException("/data/secret path")));

    [Fact]
    public void Pipeline_failure_gives_its_code() =>
        Assert.Equal("ffmpeg-missing", PipelineFailure.ReasonOf(new PipelineFailure(FailureCode.FfmpegMissing, "detail")));
}
