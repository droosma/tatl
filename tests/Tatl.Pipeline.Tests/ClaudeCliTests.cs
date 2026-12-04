using System.Diagnostics;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

[System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
public sealed class ClaudeCliTests : IDisposable
{
    private readonly string dir = Directory.CreateTempSubdirectory("tatl-fake-").FullName;

    public void Dispose() => Directory.Delete(dir, true);

    private string Script(string body)
    {
        var path = Path.Combine(dir, Guid.NewGuid().ToString("N") + ".sh");
        File.WriteAllText(path, "#!/bin/bash\n" + body + "\n");
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return path;
    }

    private static readonly IReadOnlyDictionary<string, string> NoEnv = new Dictionary<string, string>();

    [Fact]
    public async Task Child_gets_only_the_fixed_environment_and_the_caller_map()
    {
        Environment.SetEnvironmentVariable("ANTHROPIC_API_KEY", "x");
        Environment.SetEnvironmentVariable("CLAUDE_CODE_OAUTH_TOKEN", "host");
        Environment.SetEnvironmentVariable("ConnectionStrings__Tatl", "y");
        try
        {
            var cli = new ProcessClaudeCli(Script("pwd -P; env"));
            var result = await cli.RunAsync([], "", new Dictionary<string, string> { ["CLAUDE_CODE_OAUTH_TOKEN"] = "caller" }, TimeSpan.FromSeconds(30), default);
            var lines = result.Stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries);
            var env = lines.Skip(1).Where(l => l.Contains('=')).ToDictionary(l => l[..l.IndexOf('=')], l => l[(l.IndexOf('=') + 1)..]);
            Assert.DoesNotContain("ANTHROPIC_API_KEY", env.Keys);
            Assert.DoesNotContain("ConnectionStrings__Tatl", env.Keys);
            Assert.Equal("caller", env["CLAUDE_CODE_OAUTH_TOKEN"]);
            Assert.Equal("1", env["DISABLE_UPDATES"]);
            Assert.Equal("1", env["DISABLE_AUTOUPDATER"]);
            Assert.Equal(lines[0], Path.GetFullPath(env["HOME"]).TrimEnd('/'));
            Assert.Equal(env["HOME"], env["TMPDIR"]);
            Assert.Equal(env["HOME"] + "/.claude", env["CLAUDE_CONFIG_DIR"]);
            var allowed = ProcessClaudeCli.PassedNames.Concat(["DISABLE_UPDATES", "DISABLE_AUTOUPDATER", "HOME", "CLAUDE_CONFIG_DIR", "TMPDIR", "CLAUDE_CODE_OAUTH_TOKEN", "PWD", "SHLVL", "_", "OLDPWD"]);
            Assert.Empty(env.Keys.Except(allowed));
            Assert.False(Directory.Exists(env["HOME"]));
        }
        finally
        {
            Environment.SetEnvironmentVariable("ANTHROPIC_API_KEY", null);
            Environment.SetEnvironmentVariable("CLAUDE_CODE_OAUTH_TOKEN", null);
            Environment.SetEnvironmentVariable("ConnectionStrings__Tatl", null);
        }
    }

    [Fact]
    public async Task Timeout_kills_the_process_tree_and_deletes_the_run_dir()
    {
        var marker = Path.Combine(dir, "pid");
        var cli = new ProcessClaudeCli(Script($"echo $$ > {marker}; echo $PWD >> {marker}; sleep 60"));
        await Assert.ThrowsAsync<TimeoutException>(() => cli.RunAsync([], "", NoEnv, TimeSpan.FromMilliseconds(500), default));
        var lines = File.ReadAllLines(marker);
        Assert.False(Directory.Exists("/proc/" + lines[0]));
        Assert.False(Directory.Exists(lines[1]));
    }

    [Fact]
    public void Nonzero_exit_without_error_flag_keeps_model_text_out_of_the_detail()
    {
        var r = ClaudeResult.Parse(new(2, """{"result":"SECRET MODEL ANSWER"}""", ""));
        Assert.Equal(ClaudeResultKind.Error, r.Kind);
        Assert.DoesNotContain("SECRET", r.ErrorDetail);
    }

    [Theory]
    [InlineData(401, ClaudeResultKind.AuthFailure)]
    [InlineData(403, ClaudeResultKind.AuthFailure)]
    [InlineData(429, ClaudeResultKind.QuotaLimit)]
    [InlineData(500, ClaudeResultKind.Error)]
    public void Api_status_decides_the_kind(int status, ClaudeResultKind kind)
    {
        var r = ClaudeResult.Parse(new(1, $$"""{"is_error":true,"api_error_status":{{status}},"result":"x"}""", ""));
        Assert.Equal(kind, r.Kind);
        Assert.Null(r.Text);
    }

    [Fact]
    public void Api_error_type_decides_the_kind_when_the_status_is_missing()
    {
        Assert.Equal(ClaudeResultKind.QuotaLimit, ClaudeResult.Parse(new(1, """{"is_error":true,"api_error_type":"rate_limit_error"}""", "")).Kind);
        Assert.Equal(ClaudeResultKind.AuthFailure, ClaudeResult.Parse(new(1, """{"is_error":true,"api_error_type":"authentication_error"}""", "")).Kind);
    }

    [Fact]
    public void Stdout_text_is_never_matched()
    {
        var r = ClaudeResult.Parse(new(1, "rate limit", ""));
        Assert.Equal(ClaudeResultKind.Error, r.Kind);
    }

    [Fact]
    public void Json_stdout_with_a_marker_in_stderr_is_not_reclassified()
    {
        var r = ClaudeResult.Parse(new(1, """{"is_error":true,"result":"x"}""", "Not logged in"));
        Assert.Equal(ClaudeResultKind.Error, r.Kind);
    }

    [Theory]
    [InlineData("Not logged in", ClaudeResultKind.AuthFailure)]
    [InlineData("You hit the usage limit", ClaudeResultKind.QuotaLimit)]
    [InlineData("boom", ClaudeResultKind.Error)]
    public void Stderr_markers_are_read_when_stdout_is_not_json(string stderr, ClaudeResultKind kind) =>
        Assert.Equal(kind, ClaudeResult.Parse(new(1, "plain text", stderr)).Kind);

    [Fact]
    public void Result_text_is_returned_and_max_tokens_sets_Truncated()
    {
        var r = ClaudeResult.Parse(new(0, """{"result":"L0001: x","stop_reason":"max_tokens"}""", ""));
        Assert.Equal(ClaudeResultKind.Success, r.Kind);
        Assert.Equal("L0001: x", r.Text);
        Assert.True(r.Truncated);
        Assert.False(ClaudeResult.Parse(new(0, """{"result":"y","stop_reason":"end_turn"}""", "")).Truncated);
    }

    [Fact]
    public void Error_detail_never_holds_cli_output()
    {
        var plain = ClaudeResult.Parse(new(1, "stdout-secret", "stderr-secret token-secret"));
        var json = ClaudeResult.Parse(new(1, """{"is_error":true,"api_error_status":500,"result":"stdout-secret"}""", "stderr-secret"));
        foreach (var r in new[] { plain, json })
            Assert.DoesNotContain("secret", r.ErrorDetail);
    }

    private sealed class Recorder : ILogger<ClaudeCheck>
    {
        public List<LogLevel> Levels = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) => Levels.Add(logLevel);
    }

    private sealed class Version(string? stdout) : IClaudeCli
    {
        public Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> arguments, string stdin, IReadOnlyDictionary<string, string> environment, TimeSpan timeout, CancellationToken ct) =>
            stdout is null ? throw new System.ComponentModel.Win32Exception("missing") : Task.FromResult(new ClaudeCliResult(0, stdout, ""));
    }

    [Theory]
    [InlineData("2.0.1 (Claude Code)", 1)]
    [InlineData("2.1.0 (Claude Code)", 0)]
    [InlineData(null, 1)]
    public async Task ClaudeCheck_logs_one_error_for_a_version_that_differs_or_a_missing_cli(string? stdout, int errors)
    {
        var log = new Recorder();
        var check = new ClaudeCheck(new Version(stdout), Options.Create(new PipelineOptions { ClaudeVersion = "2.1.0" }), log);
        await check.StartAsync(default);
        Assert.Equal(errors, log.Levels.Count(l => l == LogLevel.Error));
    }
}
