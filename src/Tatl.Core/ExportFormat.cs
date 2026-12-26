using System.Globalization;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Tatl.Core.Pipeline;

namespace Tatl.Core;

public sealed record ExportManifest(int Format, string TatlVersion, DateTimeOffset ExportedAt, int Recordings, int Types);

public sealed record ExportedType(Guid Id, string Name, string Instructions, string? StatusLine, DateTimeOffset UpdatedAt);

public sealed record ExportedTypes(int Format, IReadOnlyList<ExportedType> Types);

public sealed record ExportedStepSettings(int Format, IReadOnlyList<StepSetting> Steps);

public sealed record ExportedSpeech(int Format, string? Endpoint);

public sealed record ExportedRecording(int Format, Guid Id, string Title, DateTimeOffset UploadedAt, DateTimeOffset? RecordedAt,
    IReadOnlyList<string> Attendees, IReadOnlyList<string> Tags, string Locales, RecordingState State, string? FailureReason, double? FailureDetail,
    bool DetailsConfirmed, Guid? TypeId, DateTimeOffset? ProcessedAt, string FileName, string ContentType, long SizeBytes,
    IReadOnlyList<RecordingPart> Parts, IReadOnlyList<ExportedStep> Steps, IReadOnlyList<Guid> JoinedFrom, IReadOnlyList<ExportedFile> Files);

public sealed record ExportedStep(string Step, string Fingerprint, string ArtifactName, DateTimeOffset CompletedAt);

public sealed record ExportedFile(string Name, long Size, string Sha256);

public enum ExportProblem { NewerFormat, Damaged }

public sealed class ExportFormatException(ExportProblem problem, string message, Exception? inner = null) : Exception(message, inner)
{
    public ExportProblem Problem { get; } = problem;
}

public static partial class ExportFormat
{
    public const int Current = 1;
    public const string ManifestEntry = "tatl-export.json";
    public const string TypesEntry = "settings/types.json";
    public const string StepsEntry = "settings/steps.json";
    public const string SpeechEntry = "settings/speech.json";
    public const string ItemsFolder = "items/";
    public const string RecordingEntry = "recording.json";

    private const int MaxTitleInFolder = 60;

    /// <summary>The pipeline steps whose records go with a recording.</summary>
    public static readonly IReadOnlyList<string> Steps =
        ["convert", "transcribe", PipelineSteps.Correct, PipelineSteps.Speakers, PipelineSteps.Output, PipelineSteps.Finalize];

    private static readonly HashSet<string> Names = new(StringComparer.Ordinal)
    {
        ArtifactNames.Wav, JoinManifest.Name,
        "speech.response.json", "transcript.raw.txt", "transcript.corrected.txt", "transcript.corrections.json",
        "transcript.edits.json", "transcript.named.txt", "correct.state.json",
        "speakers.json", "speakers.proposal.json", "speakers.ask.json", "speakers.join.json",
        "type.md", "output.state.json", "output.draft.md", "answers.json", "output.md", "output.edited.json",
        "output.html", "output.html.source",
        "summary.draft.md", "summary.md",
    };

    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true,
        NewLine = "\n",
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        RespectNullableAnnotations = true,
        RespectRequiredConstructorParameters = true,
        Converters = { new JsonStringEnumConverter(namingPolicy: null, allowIntegerValues: false), new NoNullItems() },
    };

    [GeneratedRegex(@"\Aoriginal(\.([2-9]|[1-9][0-9]+))?(\.[a-z0-9]{1,9})?\z")]
    private static partial Regex OriginalOrPart();

    public static bool Includes(string name) => Names.Contains(name) || OriginalOrPart().IsMatch(name);

    public static string FolderOf(Recording r)
    {
        var date = (r.RecordedAt ?? r.UploadedAt).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        return $"{date} {TitleInFolder(r.Title)} ({r.Id.ToString("N")[..8]})";
    }

    public static byte[] Write<T>(T value) => JsonSerializer.SerializeToUtf8Bytes(value, Json);

    public static T Read<T>(Stream json)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("format", out var format)
                || format.ValueKind != JsonValueKind.Number || !format.TryGetInt32(out var number) || number < 1)
            {
                throw new ExportFormatException(ExportProblem.Damaged, "The file has no format number.");
            }

            if (number > Current)
            {
                throw new ExportFormatException(ExportProblem.NewerFormat, $"The file has format {number}. This Tatl reads format {Current}.");
            }

            return root.Deserialize<T>(Json)!;
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException)
        {
            throw new ExportFormatException(ExportProblem.Damaged, "The file is damaged.", e);
        }
    }

    private static string TitleInFolder(string title)
    {
        var clean = new StringBuilder();
        foreach (var rune in title.EnumerateRunes())
        {
            var next = Rune.IsWhiteSpace(rune) || Rune.IsControl(rune) ? " "
                : rune.IsAscii && "<>:\"/\\|?*".Contains((char)rune.Value) ? "-"
                : rune.ToString();
            if (next is " " or "." && clean.Length > 0 && clean[^1] == next[0]) continue;
            clean.Append(next);
        }

        var text = clean.ToString().Trim(' ', '.');
        var elements = StringInfo.GetTextElementEnumerator(text);
        var end = 0;
        while (elements.MoveNext() && elements.ElementIndex + elements.GetTextElement().Length <= MaxTitleInFolder)
        {
            end = elements.ElementIndex + elements.GetTextElement().Length;
        }

        text = text[..end].TrimEnd(' ', '.');
        return text.Length == 0 ? "Recording" : text;
    }

    private sealed class NoNullItems : JsonConverterFactory
    {
        public override bool CanConvert(Type type) => type.IsGenericType && type.GetGenericTypeDefinition() == typeof(IReadOnlyList<>);

        public override JsonConverter CreateConverter(Type type, JsonSerializerOptions options) =>
            (JsonConverter)Activator.CreateInstance(typeof(ListOf<>).MakeGenericType(type.GetGenericArguments()))!;

        private sealed class ListOf<TItem> : JsonConverter<IReadOnlyList<TItem>>
        {
            public override IReadOnlyList<TItem> Read(ref Utf8JsonReader reader, Type type, JsonSerializerOptions options)
            {
                var list = JsonSerializer.Deserialize<List<TItem>>(ref reader, options)!;
                return list.Any(item => item is null) ? throw new JsonException("A list has an empty item.") : list;
            }

            public override void Write(Utf8JsonWriter writer, IReadOnlyList<TItem> value, JsonSerializerOptions options)
            {
                writer.WriteStartArray();
                foreach (var item in value) JsonSerializer.Serialize(writer, item, options);
                writer.WriteEndArray();
            }
        }
    }
}
