namespace Tatl.VoiceTrial.Tests;

public class TrialTests
{
    private static readonly float[] Ann = [1, 0, 0];
    private static readonly float[] Bob = [0, 1, 0];

    private static ThresholdRow RunAtHalf(params Sample[] samples) => Assert.Single(Trial.Run(samples, [0.5]).Rows);

    [Fact]
    public void Voices_heard_in_two_recordings_are_known_and_correct()
    {
        Sample[] samples = [new("r1", "Ann", Ann), new("r2", "Ann", Ann), new("r1", "Bob", Bob), new("r2", "Bob", Bob)];

        var report = Trial.Run(samples, [0.5]);

        Assert.Equal((2, 2, 4), (report.Recordings, report.Names, report.Samples));
        Assert.Equal(new ThresholdRow(0.5, Known: 4, Correct: 4, WrongName: 0, Missed: 0, Unknown: 0, FalseAccept: 0), Assert.Single(report.Rows));
    }

    [Fact]
    public void A_voice_in_one_recording_only_is_unknown()
    {
        var row = RunAtHalf(new("r1", "Ann", Ann), new("r1", "Bob", Bob), new("r2", "Bob", Bob));

        Assert.Equal(new ThresholdRow(0.5, Known: 2, Correct: 2, WrongName: 0, Missed: 0, Unknown: 1, FalseAccept: 0), row);
    }

    [Fact]
    public void A_new_voice_close_to_an_enrolled_one_is_a_false_accept()
    {
        // Each recording is held out once, so Ann is also unknown and close to Cy.
        var row = RunAtHalf(new("r1", "Ann", Ann), new("r2", "Cy", [0.9f, 0.1f, 0]));

        Assert.Equal(new ThresholdRow(0.5, Known: 0, Correct: 0, WrongName: 0, Missed: 0, Unknown: 2, FalseAccept: 2), row);
    }

    [Fact]
    public void A_known_voice_below_the_threshold_is_missed()
    {
        // Cosine 0.4 between the two samples of Ann.
        var row = RunAtHalf(new("r1", "Ann", Ann), new("r2", "Ann", [0.4f, MathF.Sqrt(0.84f), 0]));

        Assert.Equal(new ThresholdRow(0.5, Known: 2, Correct: 0, WrongName: 0, Missed: 2, Unknown: 0, FalseAccept: 0), row);
    }

    [Fact]
    public void Another_name_that_scores_best_is_a_wrong_name()
    {
        var row = RunAtHalf(new("r1", "Ann", Ann), new("r2", "Ann", Bob), new("r2", "Bob", Ann));

        Assert.Equal((2, 0, 1, 1), (row.Known, row.Correct, row.WrongName, row.Missed));
    }

    [Fact]
    public void A_name_is_enrolled_as_the_mean_of_its_other_recordings()
    {
        // Held out r1 and r3 have cosine 0.71 with the mean of the other two, and r2 has 0.
        Sample[] samples = [new("r1", "Ann", Ann), new("r2", "Ann", Bob), new("r3", "Ann", Ann)];

        var row = Assert.Single(Trial.Run(samples, [0.7]).Rows);

        Assert.Equal((3, 2, 1), (row.Known, row.Correct, row.Missed));
    }

    [Fact]
    public void Names_that_differ_in_case_are_one_voice()
    {
        var row = RunAtHalf(new("r1", "Ann", Ann), new("r2", "ann", Ann));

        Assert.Equal((2, 2), (row.Known, row.Correct));
    }

    [Fact]
    public void With_one_recording_nothing_is_accepted()
    {
        var row = Assert.Single(Trial.Run([new("r1", "Ann", Ann)], [-1]).Rows);

        Assert.Equal((1, 0), (row.Unknown, row.FalseAccept));
    }

    [Fact]
    public void Cosine_is_one_for_equal_and_zero_for_orthogonal_vectors()
    {
        Assert.Equal(1, Trial.Cosine([0.3f, 0.5f, 0.2f], [0.3f, 0.5f, 0.2f]), 12);
        Assert.Equal(0, Trial.Cosine(Ann, Bob));
        Assert.Equal(0, Trial.Cosine(Ann, [0, 0, 0]));
        Assert.Throws<ArgumentException>(() => Trial.Cosine(Ann, [1, 0]));
    }

    [Fact]
    public void Format_shows_counts_and_percentages_without_names_or_recording_ids()
    {
        Sample[] samples =
        [
            new("rec-secret-1", "Ann", Ann), new("rec-secret-2", "Ann", Ann),
            new("rec-secret-1", "Bob", Bob), new("rec-secret-2", "Bob", Bob),
        ];

        var text = Trial.Format(Trial.Run(samples, [0.5]));

        Assert.Equal(
            "Recordings: 2, names: 2, samples: 4\n" +
            "Threshold  Known      Correct   Wrong name       Missed  Unknown  False accept\n" +
            "0.50           4     4 (100%)       0 (0%)       0 (0%)        0             -\n",
            text);
        Assert.DoesNotContain("Ann", text);
        Assert.DoesNotContain("Bob", text);
        Assert.DoesNotContain("rec-secret", text);
    }
}
