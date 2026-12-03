namespace Tatl.Core.Pipeline;

public enum FailureCode
{
    SpeechNotConfigured, SpeechAuth, SpeechUnavailable, SpeechTruncated, SpeechEmpty,
    FfmpegMissing, FfmpegFailed, OriginalMissing, Internal,
}

/// <summary>A step failure with a known code. The detail goes to the log, never to the recording.</summary>
public sealed class PipelineFailure(FailureCode code, string detail, Exception? inner = null) : Exception(detail, inner)
{
    public FailureCode Code { get; } = code;

    /// <summary>The reason code for any exception. Unknown exceptions give "internal".</summary>
    public static string ReasonOf(Exception e) => e switch
    {
        PipelineFailure f => f.Code.ToReason(),
        OperationCanceledException => FailureCode.SpeechUnavailable.ToReason(), // an HttpClient timeout
        _ => FailureCode.Internal.ToReason(),
    };
}

public static class FailureCodes
{
    public static string ToReason(this FailureCode code) => code switch
    {
        FailureCode.SpeechNotConfigured => "speech-not-configured",
        FailureCode.SpeechAuth => "speech-auth",
        FailureCode.SpeechUnavailable => "speech-unavailable",
        FailureCode.SpeechTruncated => "speech-truncated",
        FailureCode.SpeechEmpty => "speech-empty",
        FailureCode.FfmpegMissing => "ffmpeg-missing",
        FailureCode.FfmpegFailed => "ffmpeg-failed",
        FailureCode.OriginalMissing => "original-missing",
        _ => "internal",
    };
}
