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
    public void Every_code_has_its_reason(FailureCode code, string reason) => Assert.Equal(reason, code.ToReason());

    [Fact]
    public void Unknown_exception_gives_internal_and_hides_the_message() =>
        Assert.Equal("internal", PipelineFailure.ReasonOf(new InvalidOperationException("/data/secret path")));

    [Fact]
    public void Pipeline_failure_gives_its_code() =>
        Assert.Equal("ffmpeg-missing", PipelineFailure.ReasonOf(new PipelineFailure(FailureCode.FfmpegMissing, "detail")));
}
