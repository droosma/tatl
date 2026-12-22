using SherpaOnnx;

namespace Tatl.VoiceTrial;

public interface IEmbedder
{
    /// <summary>The speaker embedding of 16 kHz mono 16-bit PCM.</summary>
    float[] Embed(ReadOnlySpan<short> pcm16k);
}

/// <summary>A sherpa-onnx speaker embedding model. It runs on the CPU and sends nothing anywhere.</summary>
public sealed class SherpaEmbedder : IEmbedder, IDisposable
{
    private readonly SpeakerEmbeddingExtractor _extractor;

    public SherpaEmbedder(string modelPath)
    {
        // The native library ends the process without a clear message on a missing file.
        if (!File.Exists(modelPath)) throw new FileNotFoundException($"No speaker model at {modelPath}.", modelPath);

        var config = new SpeakerEmbeddingExtractorConfig();
        config.Model = modelPath;
        config.NumThreads = Environment.ProcessorCount;
        _extractor = new SpeakerEmbeddingExtractor(config);
    }

    public float[] Embed(ReadOnlySpan<short> pcm16k)
    {
        var samples = new float[pcm16k.Length];
        for (var i = 0; i < samples.Length; i++) samples[i] = pcm16k[i] / 32768f;

        using var stream = _extractor.CreateStream();
        stream.AcceptWaveform(16000, samples);
        stream.InputFinished();
        if (!_extractor.IsReady(stream)) throw new InvalidOperationException($"{samples.Length} samples are too few for an embedding.");
        return _extractor.Compute(stream);
    }

    public void Dispose() => _extractor.Dispose();
}
