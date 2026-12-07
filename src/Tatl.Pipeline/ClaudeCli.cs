using System.ComponentModel;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Tatl.Pipeline;

public sealed record ClaudeCliResult(int ExitCode, string Stdout, string Stderr);

public interface IClaudeCli
{
    Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> arguments, string stdin,
        IReadOnlyDictionary<string, string> environment, TimeSpan timeout, CancellationToken ct);
}

public enum ClaudeResultKind { Success, AuthFailure, QuotaLimit, Error }

/// <summary>Usage fields of the CLI JSON: usage.input_tokens, usage.output_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens and total_cost_usd.</summary>
public sealed record ClaudeUsage(long Input, long Output, long Cache, double? CostUsd);

public sealed record ClaudeResult(ClaudeResultKind Kind, string? Text, bool Truncated, string? ErrorDetail, ClaudeUsage? Usage = null)
{
    private static readonly string[] AuthMarkers = ["not logged in", "please run /login", "invalid api key", "authentication_error", "oauth token has expired"];
    private static readonly string[] QuotaMarkers = ["rate limit", "usage limit", "quota", "limit reached", "too many requests"];

    public static ClaudeResult Parse(ClaudeCliResult output)
    {
        if (TryJson(output.Stdout, out var doc))
        {
            using var _ = doc;
            var json = doc.RootElement;
            var status = json.TryGetProperty("api_error_status", out var s) && s.ValueKind == JsonValueKind.Number ? s.GetInt32() : 0;
            var type = Str(json, "api_error_type");
            var text = Str(json, "result");
            var isError = (json.TryGetProperty("is_error", out var e) && e.ValueKind == JsonValueKind.True) || status != 0 || type != null;
            var detail = $"api status {status}, exit code {output.ExitCode}";
            if (status is 401 or 403 || type is "authentication_error" or "permission_error") return Fail(ClaudeResultKind.AuthFailure, detail);
            if (status == 429 || type == "rate_limit_error") return Fail(ClaudeResultKind.QuotaLimit, detail);
            if (isError || output.ExitCode != 0) return Fail(ClaudeResultKind.Error, detail);
            // shortcut: stop_reason == "max_tokens" is an assumption; task corr.live checks it against the real CLI.
            return new ClaudeResult(ClaudeResultKind.Success, text, Str(json, "stop_reason") == "max_tokens", null, UsageOf(json));
        }
        // Stdout may hold transcript text, so only stderr is read for markers.
        var err = output.Stderr.ToLowerInvariant();
        var kind = AuthMarkers.Any(err.Contains) ? ClaudeResultKind.AuthFailure
            : QuotaMarkers.Any(err.Contains) ? ClaudeResultKind.QuotaLimit : ClaudeResultKind.Error;
        return Fail(kind, $"exit code {output.ExitCode}, stdout is not JSON");
    }

    private static ClaudeUsage? UsageOf(JsonElement json)
    {
        var cost = json.TryGetProperty("total_cost_usd", out var c) && c.ValueKind == JsonValueKind.Number ? c.GetDouble() : (double?)null;
        if (!json.TryGetProperty("usage", out var u) || u.ValueKind != JsonValueKind.Object) return cost is null ? null : new ClaudeUsage(0, 0, 0, cost);
        long N(string name) => u.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetInt64() : 0;
        return new ClaudeUsage(N("input_tokens"), N("output_tokens"), N("cache_creation_input_tokens") + N("cache_read_input_tokens"), cost);
    }

    // The detail never holds CLI output: stdout can echo the transcript and stderr can echo the token.
    private static ClaudeResult Fail(ClaudeResultKind kind, string detail) => new(kind, null, false, detail);

    private static string? Str(JsonElement json, string name) =>
        json.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static bool TryJson(string text, out JsonDocument doc)
    {
        try
        {
            doc = JsonDocument.Parse(text);
            if (doc.RootElement.ValueKind == JsonValueKind.Object) return true;
            doc.Dispose();
        }
        catch (JsonException) { }
        doc = null!;
        return false;
    }
}

/// <summary>Runs the Claude Code CLI with a fixed environment. It never passes worker secrets or a host login.</summary>
public sealed class ProcessClaudeCli(string path) : IClaudeCli
{
    internal static readonly string[] PassedNames = ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ"];

    public async Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> arguments, string stdin,
        IReadOnlyDictionary<string, string> environment, TimeSpan timeout, CancellationToken ct)
    {
        var dir = Directory.CreateTempSubdirectory("tatl-claude-").FullName;
        try
        {
            var info = new ProcessStartInfo(path)
            {
                WorkingDirectory = dir,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardInputEncoding = new UTF8Encoding(false),
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            foreach (var a in arguments) info.ArgumentList.Add(a);
            info.Environment.Clear();
            foreach (var name in PassedNames)
                if (Environment.GetEnvironmentVariable(name) is { } v) info.Environment[name] = v;
            info.Environment["DISABLE_UPDATES"] = "1";
            info.Environment["DISABLE_AUTOUPDATER"] = "1";
            info.Environment["HOME"] = dir;
            info.Environment["CLAUDE_CONFIG_DIR"] = Path.Combine(dir, ".claude");
            info.Environment["TMPDIR"] = dir;
            foreach (var (k, v) in environment) info.Environment[k] = v;

            using var process = Process.Start(info) ?? throw new InvalidOperationException($"Cannot start {path}.");
            // One timeout covers the whole call: writing stdin, reading output and waiting for exit.
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(timeout);
            try
            {
                var stdout = process.StandardOutput.ReadToEndAsync(cts.Token);
                var stderr = process.StandardError.ReadToEndAsync(cts.Token);
                try
                {
                    await process.StandardInput.WriteAsync(stdin.AsMemory(), cts.Token);
                    process.StandardInput.Close();
                }
                catch (IOException) { } // The CLI exited before it read all input.
                await process.WaitForExitAsync(cts.Token);
                return new ClaudeCliResult(process.ExitCode, await stdout, await stderr);
            }
            catch (OperationCanceledException)
            {
                try { process.Kill(true); } catch (InvalidOperationException) { }
                try { await process.WaitForExitAsync(CancellationToken.None); } catch (InvalidOperationException) { }
                if (ct.IsCancellationRequested) throw;
                throw new TimeoutException($"The Claude CLI did not finish within {timeout}.");
            }
        }
        finally
        {
            try { Directory.Delete(dir, true); } catch (IOException) { }
        }
    }
}

/// <summary>Logs an error at startup when the Claude CLI is missing or has another version than the pin. The worker keeps running.</summary>
public sealed class ClaudeCheck(IClaudeCli cli, IOptions<PipelineOptions> options, ILogger<ClaudeCheck> logger) : IHostedService
{
    public async Task StartAsync(CancellationToken ct)
    {
        var pin = options.Value.ClaudeVersion;
        try
        {
            var result = await cli.RunAsync(["--version"], "", new Dictionary<string, string>(), TimeSpan.FromSeconds(10), ct);
            var version = result.Stdout.Trim();
            if (result.ExitCode != 0)
                logger.LogError("The Claude CLI exited with code {Code} on --version. Claude steps will fail.", result.ExitCode);
            else if (pin.Length > 0 && !version.StartsWith(pin, StringComparison.Ordinal))
                logger.LogError("The Claude CLI version is '{Version}' but Pipeline:ClaudeVersion pins '{Pin}'.", version, pin);
        }
        catch (Exception e) when (e is Win32Exception or TimeoutException or InvalidOperationException)
        {
            logger.LogError("The Claude CLI was not found at '{Claude}'. Install it or set Pipeline:Claude. Claude steps will fail. {Error}", options.Value.Claude, e.Message);
        }
    }

    public Task StopAsync(CancellationToken ct) => Task.CompletedTask;
}
