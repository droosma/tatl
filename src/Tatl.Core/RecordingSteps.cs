namespace Tatl.Core;

/// <summary>
/// The step number (1..5) of each state, for the progress shown on the pages. It must equal the steps in <c>web/lib/status.js</c>
/// (a test keeps the two equal). Null: the state belongs to no step.
/// </summary>
public static class RecordingSteps
{
    public static int? Of(RecordingState state) => state switch
    {
        RecordingState.Uploaded or RecordingState.Queued or RecordingState.Converting or RecordingState.AwaitingDetails => 1,
        RecordingState.Transcribing => 2,
        RecordingState.Correcting or RecordingState.AwaitingSpeakers => 3,
        RecordingState.Writing or RecordingState.AwaitingType or RecordingState.AwaitingAnswers or RecordingState.Finalizing => 4,
        RecordingState.Done => 5,
        _ => null,
    };
}
