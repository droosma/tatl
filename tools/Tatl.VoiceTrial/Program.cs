using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.Json;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;
using Tatl.VoiceTrial;

return VoiceTrialCommand.Run(args, model => new SherpaEmbedder(model), Console.Out, Console.Error);

namespace Tatl.VoiceTrial
{
    /// <summary>Reads one tenant's named recordings and prints the trial report. It opens files read-only,
    /// writes no file and keeps the embeddings in memory only.</summary>
    public static class VoiceTrialCommand
    {
        private const string Usage = "Usage: tatl-voice-trial --tenant-dir <data root>/<provider>/<userId> --model <speaker model .onnx> [--max-recordings N]";
        private const string SpeechResponse = "speech.response.json", SpeakerNames = "speakers.json";
        private const int BytesPerMs = 32; // 16 kHz mono pcm_s16le

        private static readonly double[] Thresholds = [.. Enumerable.Range(6, 11).Select(i => i * 5 / 100.0)];

        public static int Run(string[] args, Func<string, IEmbedder> createEmbedder, TextWriter output, TextWriter error)
        {
            string? tenantDir = null, model = null;
            var max = int.MaxValue;
            for (var i = 0; i < args.Length; i += 2)
            {
                var value = i + 1 < args.Length ? args[i + 1] : null;
                if (args[i] == "--tenant-dir" && value is not null) tenantDir = value;
                else if (args[i] == "--model" && value is not null) model = value;
                else if (args[i] == "--max-recordings" && int.TryParse(value, CultureInfo.InvariantCulture, out var n) && n > 0) max = n;
                else return Fail(error, Usage);
            }

            if (tenantDir is null || model is null) return Fail(error, Usage);
            if (!Directory.Exists(tenantDir)) return Fail(error, $"No tenant directory at {tenantDir}.");

            IEmbedder embedder;
            try
            {
                embedder = createEmbedder(model);
            }
            catch (FileNotFoundException e)
            {
                return Fail(error, e.Message);
            }

            using var disposable = embedder as IDisposable;
            var samples = ReadSamples(tenantDir, embedder, max, error);
            output.Write(Trial.Format(Trial.Run(samples, Thresholds)));
            return 0;
        }

        /// <summary>One sample per named label of each recording folder that has the audio, the Speech response and the names.
        /// A folder that cannot be read is reported on <paramref name="error"/> and left out.</summary>
        public static IReadOnlyList<Sample> ReadSamples(string tenantDir, IEmbedder embedder, int maxRecordings, TextWriter error)
        {
            var samples = new List<Sample>();
            var recordings = 0;
            foreach (var folder in Directory.EnumerateDirectories(tenantDir).Order(StringComparer.Ordinal))
            {
                if (recordings == maxRecordings) break;
                var id = Path.GetFileName(folder);
                try
                {
                    var read = ReadRecording(folder, id, embedder);
                    if (read.Count == 0) continue;
                    samples.AddRange(read);
                    recordings++;
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException or InvalidOperationException or PipelineFailure)
                {
                    error.WriteLine($"Left out recording {id}: {e.Message}");
                }
            }

            return samples;
        }

        private static List<Sample> ReadRecording(string folder, string id, IEmbedder embedder)
        {
            var audio = Path.Combine(folder, ArtifactNames.Wav);
            var response = Path.Combine(folder, SpeechResponse);
            var map = Path.Combine(folder, SpeakerNames);
            if (!File.Exists(audio) || !File.Exists(response) || !File.Exists(map)) return [];

            var names = JsonSerializer.Deserialize<Dictionary<string, string?>>(File.ReadAllBytes(map)) ?? [];
            if (names.Values.All(n => n is null)) return [];

            var spans = Segments.Pick(TranscriptFormatter.ParseResponse(File.ReadAllText(response)), names);

            using var wav = new FileStream(audio, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            var (dataStart, dataLength) = AudioClips.FindData(wav);
            var samples = new List<Sample>();
            foreach (var (label, picked) in spans)
            {
                var pcm = new MemoryStream();
                foreach (var (startMs, endMs) in picked)
                {
                    var start = Math.Clamp(startMs * BytesPerMs, 0, dataLength);
                    var bytes = new byte[Math.Clamp(endMs * BytesPerMs, start, dataLength) - start];
                    wav.Position = dataStart + start;
                    wav.ReadExactly(bytes);
                    pcm.Write(bytes);
                }

                if (pcm.Length >= 2)
                    samples.Add(new Sample(id, names[label]!, embedder.Embed(MemoryMarshal.Cast<byte, short>(pcm.GetBuffer().AsSpan(0, (int)pcm.Length)))));
            }

            return samples;
        }

        private static int Fail(TextWriter error, string message)
        {
            error.WriteLine(message);
            return 1;
        }
    }
}
