using System.Net;
using System.Net.Sockets;
using Microsoft.Extensions.Configuration;
using Tatl.Core;

namespace Tatl.Host.Tests;

public sealed class SetupKeyCommandTests
{
    private const string Enabled = "Setup:Enabled", Database = "ConnectionStrings:Tatl";

    internal static async Task<(int Exit, string Output, string Errors)> Run(string[] args, TimeSpan? limit, params (string Name, string? Value)[] values)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(values.ToDictionary(v => v.Name, v => v.Value)).Build();
        using var output = new StringWriter();
        using var errors = new StringWriter();
        var exit = await SetupKeyCommand.Run(args, config, output, errors, limit);
        return (exit, output.ToString().Trim(), errors.ToString().Trim());
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData("true", "Iv1.client")]
    public async Task An_install_with_its_values_in_the_environment_gets_no_key(string? enabled, string? clientId)
    {
        var result = await Run(["setup-key"], null, (Enabled, enabled), (ServerSettingNames.GitHubClientId, clientId), (Database, "Host=127.0.0.1"));

        Assert.Equal((SetupKeyCommand.Failed, ""), (result.Exit, result.Output));
        Assert.Contains("settings in the environment", result.Errors);
    }

    [Fact]
    public async Task An_unknown_argument_is_refused()
    {
        var result = await Run(["setup-key", "--force"], null, (Enabled, "true"));

        Assert.Equal((SetupKeyCommand.Failed, "", "usage: setup-key [--reopen]"), result);
    }

    [Fact]
    public async Task Without_a_database_setting_it_says_so()
    {
        var result = await Run(["setup-key"], null, (Enabled, "true"));

        Assert.Equal((SetupKeyCommand.Failed, "", "ConnectionStrings:Tatl is not set."), result);
    }

    [Fact]
    public async Task A_database_that_refuses_gives_the_reason_without_the_password()
    {
        var result = await Run(["setup-key"], null, (Enabled, "true"), (Database, "Host=127.0.0.1;Port=1;Username=tatl;Password=hunter2"));

        Assert.Equal((SetupKeyCommand.Failed, ""), (result.Exit, result.Output));
        Assert.StartsWith("Tatl cannot reach its database:", result.Errors);
        Assert.DoesNotContain("hunter2", result.Errors);
    }

    [Fact]
    public async Task A_database_that_never_answers_ends_in_a_time_out()
    {
        using var silent = new TcpListener(IPAddress.Loopback, 0);
        silent.Start();
        var port = ((IPEndPoint)silent.LocalEndpoint).Port;

        var result = await Run(["setup-key"], TimeSpan.FromSeconds(1), (Enabled, "true"), (Database, $"Host=127.0.0.1;Port={port};Username=tatl;Password=x;SSL Mode=Disable;Gss Encryption Mode=Disable"));

        Assert.Equal((SetupKeyCommand.Failed, ""), (result.Exit, result.Output));
        Assert.StartsWith("Tatl cannot reach its database:", result.Errors);
    }
}

[Trait("Backend", "Postgres")]
public sealed class SetupKeyDatabaseTests(SetupPostgres postgres, Xunit.Abstractions.ITestOutputHelper output)
    : SetupHostTest(postgres, output), IClassFixture<SetupPostgres>
{
    private Task<(int Exit, string Output, string Errors)> Command(params string[] args) =>
        SetupKeyCommandTests.Run(["setup-key", .. args], null, ("Setup:Enabled", "true"), ("ConnectionStrings:Tatl", connection));

    private Task<SetupKeyResult> Check(string key) => Settings((s, _) => s.CheckKey(key, default));

    [Fact]
    public async Task Each_run_before_the_end_gives_a_new_key_and_ends_the_old_one()
    {
        var first = await Command();
        var second = await Command();

        Assert.Equal((SetupKeyCommand.Made, SetupKeyCommand.Made), (first.Exit, second.Exit));
        Assert.Matches("^([A-HJ-NP-Z2-9]{4}-){3}[A-HJ-NP-Z2-9]{4}$", second.Output);
        Assert.Equal(SetupKeyResult.Wrong, await Check(first.Output));
        Assert.Equal(SetupKeyResult.Ok, await Check(second.Output));
    }

    [Fact]
    public async Task A_setup_that_is_done_stays_done_without_reopen()
    {
        await Settings((s, _) => s.CompleteSetup(default));

        var refused = await Command();

        Assert.Equal((SetupKeyCommand.IsDone, "", ""), refused);
        Assert.True(await Settings(async (s, _) => (await s.Setup(default)).Done));

        var reopened = await Command("--reopen");

        Assert.Equal(SetupKeyCommand.Made, reopened.Exit);
        Assert.False(await Settings(async (s, _) => (await s.Setup(default)).Done));
        Assert.Equal(SetupKeyResult.Ok, await Check(reopened.Output));
    }
}
