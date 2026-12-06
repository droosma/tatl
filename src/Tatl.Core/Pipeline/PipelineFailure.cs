namespace Tatl.Core.Pipeline;

public enum FailureCode
{
    SpeechNotConfigured, SpeechAuth, SpeechUnavailable, SpeechTruncated, SpeechEmpty,
    FfmpegMissing, FfmpegFailed, OriginalMissing, AudioTooLong, Internal,
    ClaudeNotConfigured, ClaudeAuth, ClaudeQuota, ClaudeMissing, ClaudeUnavailable, ClaudeFailed,
}

/// <summary>A step failure with a known code. The detail goes to the log, never to the recording.</summary>
public class PipelineFailure(FailureCode code, string detail, Exception? inner = null) : Exception(detail, inner)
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

/// <summary>The job cannot go on until something outside it changes: a token, or the usage limit.</summary>
public sealed class PipelineBlocked(FailureCode code, string detail) : PipelineFailure(code, detail)
{
    public RecordingState State => Code == FailureCode.ClaudeQuota ? RecordingState.BlockedQuota : RecordingState.BlockedAuth;
}

/// <summary>The Speech response ends before the audio does. Coverage is the fraction of the audio that the phrases reach (0.72 = 72%).</summary>
public sealed class TruncatedTranscript(double coverage) : PipelineFailure(FailureCode.SpeechTruncated,
    $"Transcription appears truncated: speech covers {coverage:P0} of the audio.")
{
    public double Coverage { get; } = coverage;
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
        FailureCode.AudioTooLong => "audio-too-long",
        FailureCode.ClaudeNotConfigured => "claude-not-configured",
        FailureCode.ClaudeAuth => "claude-auth",
        FailureCode.ClaudeQuota => "claude-quota",
        FailureCode.ClaudeMissing => "claude-missing",
        FailureCode.ClaudeUnavailable => "claude-unavailable",
        FailureCode.ClaudeFailed => "claude-failed",
        _ => "internal",
    };
}
