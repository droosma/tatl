using System.ComponentModel;
using System.Diagnostics;
using Microsoft.Extensions.Logging;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>One Claude CLI call, shared by the Claude steps. It maps the CLI outcome to the step failure codes.</summary>
public sealed class ClaudeCall(IClaudeCli cli, ILogger<ClaudeCall> logger)
{
    public static IReadOnlyList<string> Arguments(string systemPrompt, string request, string model) =>
    [
        "-p", request,
        "--output-format", "json",
        "--system-prompt", systemPrompt,
        "--tools", "",
        "--permission-mode", "dontAsk",
        "--permission-prompts", "none",
        "--setting-sources", "",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--model", model,
    ];

    // The CLI sets temperature=0.0. The Claude CLI has no flag for it, so the model default applies.
    public async Task<ModelReply> Ask(string step, string systemPrompt, string request, string model, string stdin, string token, TimeSpan timeout, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(token)) throw new PipelineBlocked(FailureCode.ClaudeNotConfigured, "No Claude token.");
        ClaudeResult result;
        ClaudeUsage? usage = null;
        var started = Stopwatch.GetTimestamp();
        var kind = ClaudeResultKind.Error; // a timeout or a missing CLI counts as an error
        try
        {
            var environment = new Dictionary<string, string> { ["CLAUDE_CODE_OAUTH_TOKEN"] = token };
            result = ClaudeResult.Parse(await cli.RunAsync(Arguments(systemPrompt, request, model), stdin, environment, timeout, ct));
            kind = result.Kind;
            usage = result.Usage;
        }
        catch (TimeoutException e) { throw new PipelineFailure(FailureCode.ClaudeUnavailable, e.Message, e); }
        catch (Win32Exception e) { throw new PipelineFailure(FailureCode.ClaudeMissing, e.Message, e); }
        finally { PipelineMetrics.Claude(step, model, kind.ToString(), Stopwatch.GetElapsedTime(started), usage?.Input ?? 0, usage?.Output ?? 0, usage?.Cache ?? 0, usage?.CostUsd); }

        if (result.Kind != ClaudeResultKind.Success) logger.LogError("Claude call failed: {Kind} {Detail}", result.Kind, result.ErrorDetail);
        return result.Kind switch
        {
            ClaudeResultKind.Success => new ModelReply(result.Text ?? "", result.Truncated),
            ClaudeResultKind.AuthFailure => throw new PipelineBlocked(FailureCode.ClaudeAuth, result.ErrorDetail ?? "Claude rejected the token."),
            ClaudeResultKind.QuotaLimit => throw new PipelineBlocked(FailureCode.ClaudeQuota, result.ErrorDetail ?? "Claude usage limit."),
            _ => throw new PipelineFailure(FailureCode.ClaudeFailed, result.ErrorDetail ?? "Claude call failed."),
        };
    }
}
