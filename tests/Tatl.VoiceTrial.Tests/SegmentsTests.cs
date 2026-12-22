using Tatl.Pipeline;

namespace Tatl.VoiceTrial.Tests;

public sealed class SegmentsTests : IDisposable
{
    private readonly string _tenant = Directory.CreateTempSubdirectory("voice-trial-").FullName;

    public void Dispose() => Directory.Delete(_tenant, recursive: true);

    private static Phrase Phrase(int speaker, long offsetMs, long durationMs) => new(speaker, offsetMs, durationMs, "text");

    private static Dictionary<string, string?> Names(string label, string? name) => new() { [label] = name };

    [Fact]
    public void The_longest_phrase_is_cut_to_the_total_and_short_phrases_are_dropped()
    {
        var picked = Segments.Pick([Phrase(1, 0, 500), Phrase(1, 1000, 2000), Phrase(1, 4000, 40_000)], Names("Guest-1", "Ann"));

        Assert.Equal([(4000L, 34_000L)], picked["Guest-1"]);
    }

    [Fact]
    public void Phrases_are_taken_longest_first_until_the_total()
    {
        var picked = Segments.Pick([Phrase(1, 0, 500), Phrase(1, 1000, 2000), Phrase(1, 4000, 3000)], Names("Guest-1", "Ann"));

        Assert.Equal([(4000L, 7000L), (1000L, 3000L)], picked["Guest-1"]);
    }

    [Fact]
    public void A_label_without_a_name_has_no_entry() =>
        Assert.Empty(Segments.Pick([Phrase(2, 0, 5000)], Names("Guest-2", null)));

    [Fact]
    public void A_label_with_only_short_phrases_has_no_entry() =>
        Assert.Empty(Segments.Pick([Phrase(1, 0, 1499), Phrase(1, 2000, 500)], Names("Guest-1", "Ann")));

    private sealed class FakeEmbedder : IEmbedder
    {
        public List<int> Lengths { get; } = [];

        public float[] Embed(ReadOnlySpan<short> pcm16k)
        {
            Lengths.Add(pcm16k.Length);
            return [1, 0, 0];
        }
    }

    /// <summary>A recording folder with 2 s of audio. The LIST chunk is what ffmpeg writes before the data.</summary>
    private void Recording(string id, bool withNames = true)
    {
        var folder = Directory.CreateDirectory(Path.Combine(_tenant, id)).FullName;
        const int length = 2000 * 32;
        using (var w = new BinaryWriter(File.Create(Path.Combine(folder, "audio.wav"))))
        {
            w.Write("RIFF"u8); w.Write(48 + length); w.Write("WAVEfmt "u8); w.Write(16); w.Write((short)1); w.Write((short)1);
            w.Write(16000); w.Write(32000); w.Write((short)2); w.Write((short)16);
            w.Write("LIST"u8); w.Write(4); w.Write("INFO"u8);
            w.Write("data"u8); w.Write(length);
            for (var i = 0; i < length / 2; i++) w.Write((short)(i % 160 * 200));
        }

        File.WriteAllText(Path.Combine(folder, "speech.response.json"),
            """{"phrases":[{"speaker":1,"offsetMilliseconds":0,"durationMilliseconds":2000,"text":"hello"}]}""");
        if (withNames) File.WriteAllText(Path.Combine(folder, "speakers.json"), """{"Guest-1":"Ann"}""");
    }

    private Dictionary<string, DateTime> WriteTimes() =>
        Directory.EnumerateFileSystemEntries(_tenant, "*", SearchOption.AllDirectories).ToDictionary(p => p, File.GetLastWriteTimeUtc);

    [Fact]
    public void A_named_recording_folder_gives_one_sample()
    {
        Recording("r1");
        var embedder = new FakeEmbedder();
        var error = new StringWriter();

        var sample = Assert.Single(VoiceTrialCommand.ReadSamples(_tenant, embedder, int.MaxValue, error));

        Assert.Equal(("r1", "Ann"), (sample.RecordingId, sample.Name));
        Assert.Equal([32_000], embedder.Lengths);
        Assert.Empty(error.ToString());
    }

    [Fact]
    public void A_folder_without_speaker_names_is_skipped()
    {
        Recording("r1", withNames: false);

        Assert.Empty(VoiceTrialCommand.ReadSamples(_tenant, new FakeEmbedder(), int.MaxValue, TextWriter.Null));
    }

    [Fact]
    public void A_broken_folder_is_left_out_and_the_others_are_read()
    {
        Recording("r1");
        Recording("r2");
        File.WriteAllText(Path.Combine(_tenant, "r1", "speakers.json"), "not json");
        var error = new StringWriter();

        var samples = VoiceTrialCommand.ReadSamples(_tenant, new FakeEmbedder(), int.MaxValue, error);

        Assert.Equal("r2", Assert.Single(samples).RecordingId);
        Assert.Contains("Left out recording r1", error.ToString());
    }

    [Fact]
    public void Max_recordings_limits_the_recordings_that_are_read()
    {
        Recording("r1");
        Recording("r2");

        var samples = VoiceTrialCommand.ReadSamples(_tenant, new FakeEmbedder(), 1, TextWriter.Null);

        Assert.Equal("r1", Assert.Single(samples).RecordingId);
    }

    [Fact]
    public void The_command_prints_the_report_and_writes_no_file()
    {
        Recording("r1");
        Recording("r2");
        Recording("r3", withNames: false);
        var before = WriteTimes();
        var output = new StringWriter();

        var exit = VoiceTrialCommand.Run(["--tenant-dir", _tenant, "--model", "unused"], _ => new FakeEmbedder(), output, TextWriter.Null);

        Assert.Equal(0, exit);
        Assert.Contains("Recordings: 2, names: 1, samples: 2", output.ToString());
        Assert.Contains("0.30", output.ToString());
        Assert.Contains("0.80", output.ToString());
        Assert.Equal(before, WriteTimes());
    }

    private sealed class VoiceModelFactAttribute : FactAttribute
    {
        public VoiceModelFactAttribute()
        {
            if (!File.Exists(Environment.GetEnvironmentVariable("TATL_VOICE_MODEL"))) Skip = "Set TATL_VOICE_MODEL to a speaker model file";
        }
    }

    [VoiceModelFact]
    public void The_real_model_gives_an_embedding()
    {
        var model = Environment.GetEnvironmentVariable("TATL_VOICE_MODEL")!;
        Recording("r1");
        using var embedder = new SherpaEmbedder(model);

        var sample = Assert.Single(VoiceTrialCommand.ReadSamples(_tenant, embedder, int.MaxValue, TextWriter.Null));

        Assert.NotEmpty(sample.Embedding);
        Assert.Contains(sample.Embedding, v => v != 0);
    }
}
