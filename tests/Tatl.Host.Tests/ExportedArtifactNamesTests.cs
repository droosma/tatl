using System.Reflection;
using System.Text.RegularExpressions;
using Tatl.Adapters;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Host.Tests;

public class ExportedArtifactNamesTests
{
    [Fact]
    public void Every_artifact_constant_is_included_or_left_out_on_purpose()
    {
        Assembly[] solution = [typeof(Recording).Assembly, typeof(ConvertStep).Assembly, typeof(DiskArtifactStore).Assembly,
            typeof(Program).Assembly];
        var names = solution.SelectMany(a => a.GetTypes()).Where(t => t != typeof(ExportFormat))
            .SelectMany(t => t.GetFields(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.DeclaredOnly))
            .Where(f => f.IsLiteral && f.FieldType == typeof(string))
            .Select(f => (Field: $"{f.DeclaringType!.Name}.{f.Name}", f.Name, Value: (string)f.GetRawConstantValue()!))
            .Where(f => f.Name.EndsWith("Artifact", StringComparison.Ordinal) || Regex.IsMatch(f.Value, @"\A[a-z0-9_.-]+\.(md|txt|json|jsonl|wav|html|source|key|yaml|csv|srt|vtt|bin)\z"))
            .ToList();
        string[] leftOutPrefixes = [ClipKeys.CorrectionsPrefix, ClipKeys.SpeakersPrefix, ClipKeys.TranscriptPrefix, TypeTry.Prefix];

        Assert.Contains(names, n => n.Value == FinalizeStep.OutputArtifact);
        Assert.Empty(names.Where(n => ExportFormat.Includes(n.Value) == leftOutPrefixes.Any(n.Value.StartsWith))
            .Select(n => $"{n.Field} = {n.Value}: add it to ExportFormat.Includes or leave it out here on purpose"));
        Assert.All(ClipKeys.Purposes, p => Assert.False(ExportFormat.Includes(ClipKeys.Artifact(p, 1))));
    }
}
