using System.Text;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>Cuts the audio of one transcript line into a clip artifact. Writes nothing when the clip exists.</summary>
public sealed class ClipHandler(IArtifactStore artifacts) : ISideRequestHandler
{
    public string Kind => ClipKeys.Kind;

    public async Task Handle(SideRequest request, Recording recording, CancellationToken ct)
    {
        if (!ClipKeys.TryParse(request.Key, out var purpose, out var line))
            throw new PipelineFailure(FailureCode.Internal, $"Bad clip key '{request.Key}'.");
        var name = ClipKeys.Artifact(purpose, line);
        var (tenant, id) = (recording.Tenant, recording.Id);
        await using (var existing = await artifacts.OpenRead(tenant, id, name, ct))
            if (existing is not null) return;

        await using var response = await artifacts.OpenRead(tenant, id, TranscribeStep.ResponseArtifact, ct);
        await using var wav = await artifacts.OpenRead(tenant, id, ArtifactNames.Wav, ct);
        if (response is null || wav is null) throw new PipelineFailure(FailureCode.OriginalMissing, "audio.wav or speech.response.json is missing.");
        using var reader = new StreamReader(response, Encoding.UTF8);
        var spans = AudioClips.LineSpans(TranscriptFormatter.ParseResponse(await reader.ReadToEndAsync(ct)));
        if (line > spans.Count) throw new PipelineFailure(FailureCode.Internal, $"Line {line} is past the end ({spans.Count} lines).");

        // The cut needs a seekable source, so a file under TempPath is the sink and the source.
        var temp = artifacts.TempPath(tenant, id, name);
        try
        {
            await using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, useAsync: true))
                await AudioClips.Cut(wav, spans[line - 1], output, ct);
            await using var cut = new FileStream(temp, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, useAsync: true);
            await artifacts.Write(tenant, id, name, cut, ct);
        }
        finally
        {
            File.Delete(temp);
        }
    }
}
