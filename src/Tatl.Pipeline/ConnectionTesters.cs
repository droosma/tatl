using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>Tries one saved connection. It returns when the service accepts it and throws <see cref="PipelineFailure"/> when not. The reply is dropped.</summary>
public interface IConnectionTester
{
    ConnectionService Service { get; }

    Task Run(TenantId tenant, CancellationToken ct);
}

/// <summary>One fast transcription call with generated silence, in one attempt.</summary>
public sealed class SpeechConnectionTester(ISpeechConnectionStore connections, IFastTranscriptionClient client) : IConnectionTester
{
    private const int SampleRate = 16000;
    private const int Seconds = 2;

    public TimeSpan Timeout { get; init; } = TimeSpan.FromSeconds(30);

    public ConnectionService Service => ConnectionService.Speech;

    public async Task Run(TenantId tenant, CancellationToken ct)
    {
        var connection = await connections.Get(tenant, ct);
        var key = connection is null ? null : await connections.UnprotectKey(tenant, ct);
        if (connection is null || key is null) throw new PipelineFailure(FailureCode.Internal, "No readable Speech connection.");

        using var wav = Silence();
        try
        {
            await client.Transcribe(new FastTranscriptionRequest(connection.Endpoint, key, wav, ["en-US"], MaxAttempts: 1, Timeout: Timeout), ct);
        }
        catch (HttpRequestException e) // no such host, refused or reset
        {
            throw new PipelineFailure(FailureCode.SpeechUnavailable, "The Speech endpoint cannot be reached.", e);
        }
    }

    /// <summary>A 16 kHz mono PCM WAV, the format that the Convert step makes.</summary>
    private static MemoryStream Silence()
    {
        const int data = SampleRate * 2 * Seconds;
        var stream = new MemoryStream(44 + data);
        using (var w = new BinaryWriter(stream, System.Text.Encoding.ASCII, leaveOpen: true))
        {
            w.Write("RIFF"u8); w.Write(36 + data); w.Write("WAVEfmt "u8); w.Write(16); w.Write((short)1); w.Write((short)1);
            w.Write(SampleRate); w.Write(SampleRate * 2); w.Write((short)2); w.Write((short)16); w.Write("data"u8); w.Write(data);
            w.Write(new byte[data]);
        }

        stream.Position = 0;
        return stream;
    }
}

/// <summary>One Claude call with a one-word question and the default model of the Correct step.</summary>
public sealed class ClaudeConnectionTester(IClaudeConnectionStore connections, ClaudeCall claude) : IConnectionTester
{
    public const string Step = "connection-test";
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(60);

    public ConnectionService Service => ConnectionService.Claude;

    public async Task Run(TenantId tenant, CancellationToken ct)
    {
        var token = await connections.UnprotectToken(tenant, ct)
            ?? throw new PipelineFailure(FailureCode.Internal, "No readable Claude token.");
        var model = PipelineStepCatalog.Defaults.Single(d => d.Step == PipelineSteps.Correct).Model;
        await claude.Ask(Step, "Answer with one word.", "Reply with the word OK.", model, "", token, Timeout, ct);
    }
}
