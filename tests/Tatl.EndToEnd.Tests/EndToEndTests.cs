using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Tatl.Core;

namespace Tatl.EndToEnd.Tests;

[Trait("Backend", "Postgres")]
public class EndToEndTests(TatlStack stack) : IClassFixture<TatlStack>
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(30);
    private const string GoodKey = "good-speech-key-0001";

    [Fact]
    public async Task A_connection_test_runs_in_the_worker_and_the_settings_show_the_result()
    {
        await stack.SetSpeechKey(GoodKey, accepted: true);
        Assert.Equal(HttpStatusCode.Accepted, (await stack.Host.PostAsync("/api/settings/speech/test", null)).StatusCode);

        var deadline = DateTime.UtcNow + Timeout;
        JsonElement test;
        do
        {
            await Task.Delay(200);
            test = (await stack.Host.GetFromJsonAsync<JsonElement>("/api/settings/speech")).GetProperty("test");
        }
        while (test.GetProperty("status").GetString() is "pending" or "running" && DateTime.UtcNow < deadline);

        Assert.Equal("passed", test.GetProperty("status").GetString());
    }

    [Fact]
    public async Task Upload_reaches_Done_and_the_download_is_the_transcript_and_Done_refuses_a_retry()
    {
        await stack.SetSpeechKey(GoodKey, accepted: true);
        var before = stack.Speech.Calls;
        var id = await stack.Upload("Standup 261202_090000.m4a", RandomNumberGenerator.GetBytes(4000));
        await stack.WaitForState(id, RecordingState.AwaitingDetails, Timeout);
        Assert.Equal(0, stack.Speech.Calls - before);
        await stack.Confirm(id, Timeout);

        await stack.WaitForState(id, RecordingState.Done, Timeout);
        var download = await stack.Host.GetStringAsync($"/api/recordings/{id}/artifacts/transcript.raw.txt");
        Assert.Equal(FakeSpeechHandler.Transcript, download);
        Assert.Equal(1, stack.Speech.Calls - before);

        // A Done recording with a current transcript has nothing to retry.
        Assert.Equal(HttpStatusCode.Conflict, (await stack.Host.PostAsync($"/api/recordings/{id}/retry", null)).StatusCode);
        Assert.Equal(1, stack.Speech.Calls - before);
    }

    [Fact]
    public async Task Speech_401_fails_with_speech_auth_and_Retry_with_a_fixed_key_reaches_Done_without_a_second_convert()
    {
        await stack.SetSpeechKey("wrong-speech-key-0002", accepted: false);
        var speechBefore = stack.Speech.Calls;
        var convertsBefore = stack.Convert.Converts;
        var id = await stack.Upload("call.m4a", RandomNumberGenerator.GetBytes(4000));
        await stack.Confirm(id, Timeout);

        await stack.WaitForState(id, RecordingState.Failed, Timeout);
        Assert.Equal("speech-auth", (await stack.Get(id)).GetProperty("failureReason").GetString());

        await stack.SetSpeechKey(GoodKey, accepted: true);
        Assert.Equal(HttpStatusCode.Accepted, (await stack.Host.PostAsync($"/api/recordings/{id}/retry", null)).StatusCode);
        await stack.WaitForState(id, RecordingState.Done, Timeout);

        Assert.Equal(1, stack.Convert.Converts - convertsBefore);
        Assert.Equal(2, stack.Speech.Calls - speechBefore);
    }
}
