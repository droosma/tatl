using System.Text;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>Claude writes output.html from output.md, only when the owner asks. A PipelineBlocked propagates, so the worker fails the request with its code.</summary>
public sealed class HtmlOutputHandler(ClaudeCall claude, IClaudeConnectionStore tokens, IStepSettingsStore settings, IArtifactStore artifacts) : ISideRequestHandler
{
    public const string Request = "Write the HTML page for the Markdown document on stdin. Follow the system prompt.";
    private static readonly TimeSpan Timeout = TimeSpan.FromMinutes(4); // under the 5 minute lease of SideRequestWorker

    public string Kind => HtmlOutput.Kind;

    public async Task Handle(SideRequest request, Recording recording, CancellationToken ct)
    {
        var tenant = recording.Tenant;
        await using var input = await artifacts.OpenRead(tenant, recording.Id, FinalizeStep.OutputArtifact, ct)
            ?? await artifacts.OpenRead(tenant, recording.Id, FinalizeStep.LegacyOutputArtifact, ct)
            ?? throw new PipelineFailure(FailureCode.ClaudeFailed, "No output.md to make a page from.");
        using var buffer = new MemoryStream();
        await input.CopyToAsync(buffer, ct);
        var md = buffer.ToArray();
        if (request.Key != HtmlOutput.SourceHash(md)) return; // stale: the owner changed output.md after the request

        var token = await tokens.Get(tenant, ct) is null ? null : await tokens.UnprotectToken(tenant, ct);
        if (token is null) throw new PipelineBlocked(FailureCode.ClaudeNotConfigured, "No Claude connection or token.");
        var model = (await settings.Get(tenant, PipelineSteps.Output, ct)).Model;

        var reply = await claude.Ask("output-html", OutputPrompts.Html, Request, model, Encoding.UTF8.GetString(md), token, Timeout, ct);
        if (reply.Truncated) throw new PipelineFailure(FailureCode.ClaudeFailed, "The HTML reply was cut off.");
        var html = HtmlOutput.Prepare(reply.Text);

        await artifacts.Write(tenant, recording.Id, HtmlOutput.Artifact, new MemoryStream(new UTF8Encoding(false).GetBytes(html)), ct);
        await artifacts.Write(tenant, recording.Id, HtmlOutput.SourceArtifact, new MemoryStream(Encoding.ASCII.GetBytes(request.Key)), ct);
    }
}
