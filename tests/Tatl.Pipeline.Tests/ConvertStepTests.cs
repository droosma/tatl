using System.Diagnostics;
using Microsoft.Extensions.Options;
using Tatl.Adapters;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

public sealed class ConvertStepTests : IDisposable
{
    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-test-" + Guid.NewGuid().ToString("N"));
    private readonly TenantId tenant = new("github", "1");
    private readonly Guid id = Guid.NewGuid();

    public void Dispose() { try { Directory.Delete(root, true); } catch (DirectoryNotFoundException) { } }

    private sealed class Fake(Func<IReadOnlyList<string>, CancellationToken, Task<ProcessResult>> run) : IProcessRunner
    {
        public string? File; public IReadOnlyList<string>? Args;
        public Task<ProcessResult> Run(string file, IReadOnlyList<string> args, TimeSpan timeout, CancellationToken ct)
        { File = file; Args = args; return run(args, ct); }
    }

    private async Task<(DiskArtifactStore store, StepContext ctx)> Setup(string fileName = "Meeting.M4A")
    {
        var store = new DiskArtifactStore(root);
        await store.Write(tenant, id, "original.m4a", new MemoryStream([1, 2, 3]), default);
        var rec = new Recording(id, tenant, fileName, "audio/mp4", 3, DateTimeOffset.UtcNow, null, "t", [], [], "nl-NL", RecordingState.Converting, null);
        return (store, new StepContext(rec, store, default));
    }

    private static ConvertStep Step(IProcessRunner p, TimeSpan? timeout = null, string ffmpeg = "ff") =>
        new(p, Options.Create(new PipelineOptions { Ffmpeg = ffmpeg, ConvertTimeout = timeout ?? TimeSpan.FromSeconds(30) }));

    [Fact]
    public async Task Runs_ffmpeg_with_exact_args_and_stores_audio_wav()
    {
        var (store, ctx) = await Setup();
        var fake = new Fake((args, _) => { File.WriteAllText(args[^1], "RIFF"); return Task.FromResult(new ProcessResult(0, "")); });
        var result = await Step(fake).Run(ctx);

        Assert.Equal("audio.wav", result.ArtifactName);
        Assert.Equal("ff", fake.File);
        Assert.Equal(["-y", "-protocol_whitelist", "file", "-format_whitelist", ConvertStep.InputFormats, "-i", store.LocalPath(tenant, id, "original.m4a"), "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", "-f", "wav"], fake.Args!.Take(15));
        Assert.EndsWith(".tmp", fake.Args![^1]);
        Assert.Equal(Path.GetDirectoryName(store.LocalPath(tenant, id, "audio.wav")), Path.GetDirectoryName(fake.Args[^1]));
        Assert.Equal(16, fake.Args.Count);
        Assert.False(File.Exists(fake.Args[^1]));
        await using var stored = await store.OpenRead(tenant, id, "audio.wav", default);
        Assert.NotNull(stored);
    }

    [Fact]
    public async Task Failure_throws_last_500_chars_of_stderr_and_writes_nothing()
    {
        var (store, ctx) = await Setup();
        var stderr = new string('a', 300) + new string('b', 500);
        var ex = await Assert.ThrowsAsync<PipelineFailure>(() =>
            Step(new Fake((_, _) => Task.FromResult(new ProcessResult(1, stderr)))).Run(ctx));

        Assert.Equal(FailureCode.FfmpegFailed, ex.Code);
        Assert.Contains(new string('b', 500), ex.Message);
        Assert.DoesNotContain("a", ex.Message.Split(": ", 2)[1]);
        Assert.Null(await store.OpenRead(tenant, id, "audio.wav", default));
    }

    [Fact]
    public async Task Hanging_runner_times_out()
    {
        var (_, ctx) = await Setup();
        var hang = new Fake(async (_, _) => { await Task.Delay(Timeout.Infinite); return new ProcessResult(0, ""); });
        var ex = await Assert.ThrowsAsync<PipelineFailure>(() => Step(hang, TimeSpan.FromMilliseconds(100)).Run(ctx));
        Assert.Equal(FailureCode.FfmpegFailed, ex.Code);
    }

    [Fact]
    public async Task Missing_ffmpeg_binary_is_ffmpeg_missing()
    {
        var (_, ctx) = await Setup();
        var gone = new Fake((_, _) => throw new System.ComponentModel.Win32Exception("An error occurred trying to start process 'ffmpeg' with working directory '/secret'"));
        var ex = await Assert.ThrowsAsync<PipelineFailure>(() => Step(gone).Run(ctx));
        Assert.Equal(FailureCode.FfmpegMissing, ex.Code);
    }

    [Fact]
    public async Task Missing_original_is_original_missing()
    {
        var (store, ctx) = await Setup("Other.mp3");
        var ex = await Assert.ThrowsAsync<PipelineFailure>(() => Step(new Fake((_, _) => throw new InvalidOperationException())).Fingerprint(ctx));
        Assert.Equal(FailureCode.OriginalMissing, ex.Code);
    }

    [Fact]
    public async Task Fingerprint_is_sha256_of_original_plus_format()
    {
        var (_, ctx) = await Setup();
        var fp = await Step(new Fake((_, _) => throw new InvalidOperationException())).Fingerprint(ctx);
        Assert.Equal(Convert.ToHexString(System.Security.Cryptography.SHA256.HashData([1, 2, 3])).ToLowerInvariant() + "|ffmpeg:16000:1:pcm_s16le", fp);
    }

    [Fact, Trait("Backend", "Ffmpeg")]
    public async Task Real_ffmpeg_makes_16khz_mono_16bit_wav()
    {
        var src = Path.Combine(root, "sine.m4a");
        Directory.CreateDirectory(root);
        var gen = await new ProcessRunner().Run("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:a", "aac", src], TimeSpan.FromSeconds(60), default);
        Assert.Equal(0, gen.ExitCode);

        var store = new DiskArtifactStore(root);
        await using (var f = File.OpenRead(src)) await store.Write(tenant, id, "original.m4a", f, default);
        var rec = new Recording(id, tenant, "sine.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "nl-NL", RecordingState.Converting, null);
        await Step(new ProcessRunner(), ffmpeg: "ffmpeg").Run(new StepContext(rec, store, default));

        var h = await File.ReadAllBytesAsync(store.LocalPath(tenant, id, "audio.wav"));
        Assert.Equal("RIFF", System.Text.Encoding.ASCII.GetString(h, 0, 4));
        Assert.Equal(1, BitConverter.ToUInt16(h, 22));
        Assert.Equal(16000u, BitConverter.ToUInt32(h, 24));
        Assert.Equal(16, BitConverter.ToUInt16(h, 34));
    }

    private static readonly RecordingPart[] TwoParts = [new(1, "a.m4a", "audio/mp4", 3, 1), new(2, "b.m4a", "audio/mp4", 3, 2)];

    private async Task<(DiskArtifactStore store, StepContext ctx)> SetupParts(params RecordingPart[] parts)
    {
        var (store, ctx) = await Setup("a.m4a");
        await store.Write(tenant, id, "original.2.m4a", new MemoryStream([4, 5, 6]), default);
        return (store, ctx with { Parts = parts });
    }

    [Fact]
    public async Task Parts_fingerprint_covers_the_ordered_part_hashes()
    {
        var (_, ctx) = await SetupParts(TwoParts);
        var step = Step(new Fake((_, _) => throw new InvalidOperationException()));
        var h = (byte[] b) => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(b)).ToLowerInvariant();
        Assert.Equal($"{h([1, 2, 3])},{h([4, 5, 6])}|ffmpeg:16000:1:pcm_s16le|join", await step.Fingerprint(ctx));
        var swapped = await step.Fingerprint(ctx with { Parts = [TwoParts[1] with { Order = 1 }, TwoParts[0] with { Order = 2 }] });
        Assert.Equal($"{h([4, 5, 6])},{h([1, 2, 3])}|ffmpeg:16000:1:pcm_s16le|join", swapped);
    }

    [Fact]
    public async Task Parts_are_joined_by_one_ffmpeg_call_in_order()
    {
        var (store, ctx) = await SetupParts(TwoParts);
        var fake = new Fake((args, _) => { File.WriteAllText(args[^1], "RIFF"); return Task.FromResult(new ProcessResult(0, "")); });
        await Step(fake).Run(ctx);

        var inputs = fake.Args!.Where((a, i) => i > 0 && fake.Args![i - 1] == "-i").ToList();
        Assert.Equal([store.LocalPath(tenant, id, "original.m4a"), store.LocalPath(tenant, id, "original.2.m4a")], inputs);
        Assert.Contains("[a0][a1]concat=n=2:v=0:a=1[out]", fake.Args!.Single(a => a.Contains("concat")));
        Assert.NotNull(await store.OpenRead(tenant, id, "audio.wav", default));
    }

    [Fact]
    public async Task A_joined_wav_over_the_limit_fails_with_audio_too_long_and_stores_nothing()
    {
        var (store, ctx) = await SetupParts(TwoParts);
        var fake = new Fake((args, _) =>
        {
            using var f = File.Create(args[^1]);
            f.SetLength(ConvertStep.MaxJoinedBytes + 1);
            return Task.FromResult(new ProcessResult(0, ""));
        });
        var ex = await Assert.ThrowsAsync<PipelineFailure>(() => Step(fake).Run(ctx));
        Assert.Equal(FailureCode.AudioTooLong, ex.Code);
        Assert.Null(await store.OpenRead(tenant, id, "audio.wav", default));
    }

    [Fact, Trait("Backend", "Ffmpeg")]
    public async Task Real_ffmpeg_joins_two_tones_in_order_and_the_duration_is_the_sum()
    {
        Directory.CreateDirectory(root);
        var store = new DiskArtifactStore(root);
        // Different lengths, rates and channel counts: the join must still work.
        string[][] gens = [["-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100", "-ac", "2"], ["-f", "lavfi", "-i", "sine=frequency=880:duration=3:sample_rate=22050", "-ac", "1"]];
        for (var i = 0; i < 2; i++)
        {
            var src = Path.Combine(root, $"t{i}.m4a");
            var gen = await new ProcessRunner().Run("ffmpeg", ["-y", .. gens[i], "-c:a", "aac", src], TimeSpan.FromSeconds(60), default);
            Assert.Equal(0, gen.ExitCode);
            await using var f = File.OpenRead(src);
            await store.Write(tenant, id, i == 0 ? "original.m4a" : "original.2.m4a", f, default);
        }

        var rec = new Recording(id, tenant, "t0.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "nl-NL", RecordingState.Converting, null);
        var step = Step(new ProcessRunner(), ffmpeg: "ffmpeg");
        var ctx = new StepContext(rec, store, default, [new(1, "t0.m4a", "audio/mp4", 1, 1), new(2, "t1.m4a", "audio/mp4", 1, 2)]);
        var before = await step.Fingerprint(ctx);
        await step.Run(ctx);
        var h = await File.ReadAllBytesAsync(store.LocalPath(tenant, id, "audio.wav"));
        Assert.Equal(1, BitConverter.ToUInt16(h, 22));
        Assert.Equal(16000u, BitConverter.ToUInt32(h, 24));
        Assert.InRange((h.Length - 44) / 32000.0, 4.9, 5.2); // 2 s + 3 s (aac padding adds a little)

        // The second tone (880 Hz) comes last: more zero crossings in the second half than in the first.
        int Crossings(int from, int to) { var c = 0; for (var i = from + 1; i < to; i++) if ((BitConverter.ToInt16(h, 44 + 2 * i) >= 0) != (BitConverter.ToInt16(h, 44 + 2 * (i - 1)) >= 0)) c++; return c; }
        var samples = (h.Length - 44) / 2;
        Assert.True(Crossings(samples * 3 / 4, samples * 3 / 4 + 8000) > Crossings(1000, 9000) * 1.5);

        Assert.NotEqual(before, await step.Fingerprint(ctx with { Parts = [ctx.Parts![1] with { Order = 1 }, ctx.Parts[0] with { Order = 2 }] }));
    }

    [Fact]
    public async Task Process_runner_passes_only_PATH_to_the_child()
    {
        Environment.SetEnvironmentVariable("TATL_TEST_SECRET", "x");
        var script = Path.Combine(root, "env.sh");
        Directory.CreateDirectory(root);
        await File.WriteAllTextAsync(script, "#!/bin/sh\n/usr/bin/env | cut -d= -f1 >&2\n");
        File.SetUnixFileMode(script, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        var r = await new ProcessRunner().Run(script, [], TimeSpan.FromSeconds(10), default);
        Assert.DoesNotContain("TATL_TEST_SECRET", r.StdErrTail);
        Assert.Contains("PATH", r.StdErrTail);
    }
}
