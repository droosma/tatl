using System.Net;
using System.Text.Json;

namespace Tatl.Host;

public enum AppCheck { Right, Wrong, Unreachable }

public interface IGitHubAppCheck
{
    Task<AppCheck> Check(string clientId, string clientSecret, CancellationToken ct);
}

/// <summary>
/// Trades a false code at GitHub. GitHub looks at the client id and secret first, so its refusal tells whether they are right.
/// An answer that says neither is Unreachable, never Right or Wrong.
/// </summary>
public sealed class GitHubAppCheck(HttpClient http, ILogger<GitHubAppCheck> logger) : IGitHubAppCheck
{
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(10);
    private const string Url = "https://github.com/login/oauth/access_token";

    public async Task<AppCheck> Check(string clientId, string clientSecret, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, Url)
        {
            Content = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["client_id"] = clientId,
                ["client_secret"] = clientSecret,
                ["code"] = "tatl-setup-check",
            }),
        };
        try
        {
            using var response = await http.SendAsync(request, ct);
            if (response.StatusCode == HttpStatusCode.NotFound) // GitHub does not know the client id
            {
                return AppCheck.Wrong;
            }

            using var answer = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
            var error = answer.RootElement.ValueKind == JsonValueKind.Object && answer.RootElement.TryGetProperty("error", out var value)
                ? value.ToString()
                : null;
            switch (error)
            {
                case "bad_verification_code":
                    return AppCheck.Right;
                case "incorrect_client_credentials":
                    return AppCheck.Wrong;
                default:
                    logger.LogWarning("GitHub gave an unknown answer to the check of the app: status {Status}.", (int)response.StatusCode);
                    return AppCheck.Unreachable;
            }
        }
        catch (Exception e) when (e is HttpRequestException or IOException or JsonException or InvalidOperationException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            logger.LogWarning(e, "The app cannot be checked at GitHub.");
            return AppCheck.Unreachable;
        }
    }
}
