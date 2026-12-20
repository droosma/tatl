using System.ComponentModel;
using System.Diagnostics;
using System.Security.Cryptography;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

public sealed class PipelineOptions
{
    /// <summary>Path of the ffmpeg binary. The default finds it on PATH.</summary>
    public string Ffmpeg { get; set; } = "ffmpeg";

    public TimeSpan ConvertTimeout { get; set; } = TimeSpan.FromMinutes(30);

    /// <summary>Path of the Claude Code CLI. The default finds it on PATH.</summary>
    public string Claude { get; set; } = "claude";

    /// <summary>The CLI version the worker expects. Empty means no pin. The claude-live workflow installs this version.</summary>
    public string ClaudeVersion { get; set; } = "2.1.336";

    public TimeSpan ClaudeTimeout { get; set; } = TimeSpan.FromMinutes(3);

    /// <summary>The timeout of one Output call.</summary>
    public TimeSpan OutputTimeout { get; set; } = TimeSpan.FromMinutes(15);
}

public sealed record ProcessResult(int ExitCode, string StdErrTail);

public interface IProcessRunner
{
    Task<ProcessResult> Run(string file, IReadOnlyList<string> args, TimeSpan timeout, CancellationToken ct);
}

/// <summary>Starts a process with an argument list (no shell). Kills it on timeout or cancel.</summary>
public sealed class ProcessRunner : IProcessRunner
{
    public const int TailLength = 500;

    public async Task<ProcessResult> Run(string file, IReadOnlyList<string> args, TimeSpan timeout, CancellationToken ct)
    {
        var info = new ProcessStartInfo(file) { RedirectStandardError = true, RedirectStandardOutput = true, RedirectStandardInput = true };
        foreach (var a in args) info.ArgumentList.Add(a);
        // The child gets PATH only, not the worker's secrets.
        info.Environment.Clear();
        if (Environment.GetEnvironmentVariable("PATH") is { } path) info.Environment["PATH"] = path;
        using var process = Process.Start(info) ?? throw new InvalidOperationException($"Cannot start {file}.");
        process.StandardInput.Close();
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(timeout);
        var stdout = process.StandardOutput.ReadToEndAsync(CancellationToken.None);
        var stderr = process.StandardError.ReadToEndAsync(CancellationToken.None);
        try
        {
            await process.WaitForExitAsync(cts.Token);
        }
        catch (OperationCanceledException)
        {
            process.Kill(entireProcessTree: true);
            if (ct.IsCancellationRequested) throw;
            throw new TimeoutException($"{Path.GetFileName(file)} ran longer than {timeout}.");
        }

        await stdout;
        var text = await stderr;
        return new ProcessResult(process.ExitCode, text.Length > TailLength ? text[^TailLength..] : text);
    }
}

/// <summary>Converts the original recording to 16 kHz mono pcm_s16le WAV and stores it as audio.wav. A recording with parts joins them in order.</summary>
public sealed class ConvertStep(IProcessRunner process, IOptions<PipelineOptions> options) : IPipelineStep
{
    public const string ArtifactName = ArtifactNames.Wav;
    private const string Format = "|ffmpeg:16000:1:pcm_s16le";

    /// <summary>ffmpeg demuxers for the upload types: m4a, mp3, wav, ogg, aac, opus (ogg), webm. Both the full names and their parts are listed.</summary>
    public const string InputFormats = "mov,mp4,m4a,3gp,3g2,mj2,mp3,wav,ogg,aac,matroska,webm";

    /// <summary>The Fast transcription limits of DESIGN.md, held once in JoinPlan so the pre-check and the step cannot drift apart. The WAV is 32000 bytes per second, so the size limit is the tighter one.</summary>
    public const long MaxJoinedBytes = JoinPlan.MaxBytes;
    public static readonly TimeSpan MaxJoinedDuration = JoinPlan.MaxDuration;
    private const int WavHeaderBytes = 44, WavBytesPerSecond = 32000;

    public string Name => "convert";

    private static IReadOnlyList<string> Sources(StepContext ctx) =>
        ctx.Parts is { Count: > 0 } parts ? [.. parts.Select(p => ArtifactNames.Part(p.Number, p.FileName))] : [ArtifactNames.Original(ctx.Recording.FileName)];

    public RecordingState RunningState => RecordingState.Converting;

    public async Task<string> Fingerprint(StepContext ctx)
    {
        var hashes = new List<string>();
        foreach (var name in Sources(ctx))
        {
            await using var original = await ctx.Artifacts.OpenRead(ctx.Recording.Tenant, ctx.Recording.Id, name, ctx.Ct)
                ?? throw new PipelineFailure(FailureCode.OriginalMissing, "The original recording is missing.");
            hashes.Add(Convert.ToHexString(await SHA256.HashDataAsync(original, ctx.Ct)).ToLowerInvariant());
        }

        // The part hashes are in join order, so a new order gives a new fingerprint.
        return string.Join(',', hashes) + Format + (ctx.Parts is { Count: > 0 } ? "|join" : "");
    }

    public async Task<StepResult> Run(StepContext ctx)
    {
        var r = ctx.Recording;
        var inputs = Sources(ctx).Select(n => ctx.Artifacts.LocalPath(r.Tenant, r.Id, n)).ToList();
        var temp = ctx.Artifacts.TempPath(r.Tenant, r.Id, ArtifactName);
        try
        {
            var o = options.Value;
            var args = ctx.Parts is { Count: > 0 } ? JoinArgs(inputs, temp)
                : new[] { "-y", "-protocol_whitelist", "file", "-format_whitelist", InputFormats, "-i", inputs[0], "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", "-f", "wav", temp };
            // WaitAsync also stops a runner that ignores the token.
            ProcessResult result;
            try
            {
                result = await process.Run(o.Ffmpeg, args, o.ConvertTimeout, ctx.Ct).WaitAsync(o.ConvertTimeout, ctx.Ct);
            }
            catch (Win32Exception e)
            {
                throw new PipelineFailure(FailureCode.FfmpegMissing, $"Cannot start ffmpeg '{o.Ffmpeg}'.", e);
            }
            catch (TimeoutException e)
            {
                throw new PipelineFailure(FailureCode.FfmpegFailed, "ffmpeg timed out.", e);
            }

            if (result.ExitCode != 0)
            {
                var tail = result.StdErrTail.Length > 500 ? result.StdErrTail[^500..] : result.StdErrTail;
                throw new PipelineFailure(FailureCode.FfmpegFailed, $"ffmpeg failed with exit code {result.ExitCode}: {tail}");
            }

            await using var wav = File.OpenRead(temp);
            if (ctx.Parts is { Count: > 0 } && (wav.Length > MaxJoinedBytes || TimeSpan.FromSeconds((double)Math.Max(0, wav.Length - WavHeaderBytes) / WavBytesPerSecond) > MaxJoinedDuration))
                throw new PipelineFailure(FailureCode.AudioTooLong, $"The joined WAV is {wav.Length} bytes. The limit is {MaxJoinedBytes} bytes or {MaxJoinedDuration}.");
            await ctx.Artifacts.Write(r.Tenant, r.Id, ArtifactName, wav, ctx.Ct);
            return new StepResult(ArtifactName);
        }
        finally
        {
            File.Delete(temp);
        }
    }

    /// <summary>One ffmpeg call: every part to 16 kHz mono, then the concat filter in the given order (audio only).</summary>
    private static string[] JoinArgs(IReadOnlyList<string> inputs, string temp)
    {
        var args = new List<string> { "-y" };
        foreach (var input in inputs) args.AddRange(["-protocol_whitelist", "file", "-format_whitelist", InputFormats, "-i", input]);
        var filter = string.Concat(inputs.Select((_, i) => $"[{i}:a:0]aresample=16000,aformat=sample_rates=16000:channel_layouts=mono[a{i}];"))
            + string.Concat(inputs.Select((_, i) => $"[a{i}]")) + $"concat=n={inputs.Count}:v=0:a=1[out]";
        args.AddRange(["-filter_complex", filter, "-map", "[out]", "-c:a", "pcm_s16le", "-f", "wav", temp]);
        return [.. args];
    }
}

/// <summary>Logs an error at startup when ffmpeg is missing. The worker keeps running.</summary>
public sealed class FfmpegCheck(IProcessRunner process, IOptions<PipelineOptions> options, ILogger<FfmpegCheck> logger) : IHostedService
{
    public async Task StartAsync(CancellationToken ct)
    {
        var ffmpeg = options.Value.Ffmpeg;
        try
        {
            var result = await process.Run(ffmpeg, ["-version"], TimeSpan.FromSeconds(10), ct);
            if (result.ExitCode != 0) logger.LogError("ffmpeg '{Ffmpeg}' exited with code {Code}. Converting recordings will fail.", ffmpeg, result.ExitCode);
        }
        catch (Exception e) when (e is Win32Exception or TimeoutException or InvalidOperationException)
        {
            logger.LogError("ffmpeg not found at '{Ffmpeg}'. Install ffmpeg or set Pipeline:Ffmpeg. Converting recordings will fail. {Error}", ffmpeg, e.Message);
        }
    }

    public Task StopAsync(CancellationToken ct) => Task.CompletedTask;
}
