using System.Net;
using System.Text;
using System.Text.Json;

namespace Tatl.TestSupport;

/// <summary>
/// The sign-in with a device code and the app folder of one personal account, as Microsoft answered on 2026-12-26 and 2026-12-27.
/// It refuses each address of another host.
/// </summary>
public sealed class FakeMicrosoft(TimeProvider? time = null) : HttpMessageHandler
{
    public sealed record Call(HttpMethod Method, Uri Address, string Body, string? Bearer, string? IfMatch);

    public sealed record File(string Id, string Name, string ETag, byte[] Content, string Folder = "");

    private readonly TimeProvider time = time ?? TimeProvider.System;
    private readonly Dictionary<string, DateTimeOffset> accessTokens = [];
    private readonly HashSet<string> refreshTokens = [];
    private int numbers;

    public List<Call> Calls { get; } = [];

    /// <summary>The files in the folder of Tatl.</summary>
    public List<File> Files { get; } = [];

    /// <summary>The folders in the folder of Tatl, each as a path from it. A write into a folder that is not here is refused.</summary>
    public HashSet<string> Folders { get; } = new(StringComparer.OrdinalIgnoreCase);

    private readonly Dictionary<string, string> folderIds = new(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> movedOut = [];

    /// <summary>The place of the folder of Tatl from the top of the OneDrive.</summary>
    public string AppFolder { get; set; } = "Apps/Tatl";

    public void DeleteFolder(string path)
    {
        Folders.RemoveWhere(f => Inside(f, path));
        Files.RemoveAll(f => Inside(f.Folder, path));
        foreach (var gone in folderIds.Keys.Where(f => Inside(f, path)).ToList()) folderIds.Remove(gone);
    }

    /// <summary>Another app moves or renames a folder inside the folder of Tatl. The folder and what is in it keep their ids.</summary>
    public void MoveFolder(string from, string to)
    {
        string Moved(string folder) => Inside(folder, from) ? to + folder[from.Length..] : folder;
        var above = to.Split('/');
        for (var level = 1; level < above.Length; level++) Folders.Add(string.Join('/', above[..level]));
        var folders = Folders.Select(Moved).ToList();
        Folders.Clear();
        Folders.UnionWith(folders);
        for (var i = 0; i < Files.Count; i++) Files[i] = Files[i] with { Folder = Moved(Files[i].Folder) };
        foreach (var (path, id) in folderIds.Where(p => Inside(p.Key, from)).ToList())
        {
            folderIds.Remove(path);
            folderIds[Moved(path)] = id;
        }
    }

    /// <summary>Another app moves a folder out of the folder of Tatl. Its id then answers 403.</summary>
    public void MoveFolderOut(string path)
    {
        movedOut.UnionWith(folderIds.Where(p => Inside(p.Key, path)).Select(p => p.Value));
        DeleteFolder(path);
    }

    private static bool Inside(string folder, string path) =>
        folder.Equals(path, StringComparison.OrdinalIgnoreCase) || folder.StartsWith(path + "/", StringComparison.OrdinalIgnoreCase);

    /// <summary>Every token and code that this Microsoft gave out.</summary>
    public List<string> Secrets { get; } = [];

    /// <summary>The error of the next answers to the device code. Null: the person has said yes.</summary>
    public string? SignInError { get; set; }

    public string Scope { get; set; } = "Files.ReadWrite.AppFolder";

    public string? DisplayName { get; set; } = "Piet Jansen";

    /// <summary>Answers a request in place of this Microsoft. Null: the normal answer.</summary>
    public Func<Call, HttpResponseMessage?>? Instead { get; set; }

    /// <summary>This Microsoft does what the request asks, and then this answers in place of it: an answer that is lost. Null: the normal answer.</summary>
    public Func<Call, HttpResponseMessage?>? Lost { get; set; }

    /// <summary>Gives a refresh token without a sign-in, for a connection that exists.</summary>
    public string NewRefreshToken()
    {
        var token = Secret("refresh");
        refreshTokens.Add(token);
        return token;
    }

    public bool Knows(string refreshToken) => refreshTokens.Contains(refreshToken);

    public void EndSignIns()
    {
        refreshTokens.Clear();
        accessTokens.Clear();
    }

    public void EndAccessTokens() => accessTokens.Clear();

    public File Add(string name, string text, string folder = "")
    {
        var file = new File($"item-{++numbers}", name, $"\"etag-{numbers}\"", Encoding.UTF8.GetBytes(text), folder);
        Files.Add(file);
        return file;
    }

    /// <summary>Another app changes the text of a file.</summary>
    public void Edit(string id, string text) =>
        Change(id, f => f with { Content = Encoding.UTF8.GetBytes(text), ETag = $"\"etag-{++numbers}\"" });

    /// <summary>Another app moves a file out of the folder of Tatl.</summary>
    public void Move(string id) => Files.RemoveAll(f => f.Id == id);

    public static HttpResponseMessage Json(HttpStatusCode status, object body) =>
        new(status) { Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json") };

    public static HttpResponseMessage Error(HttpStatusCode status, string code) => Json(status, new { error = new { code, message = code } });

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var body = request.Content is null ? "" : await request.Content.ReadAsStringAsync(cancellationToken);
        var call = new Call(request.Method, request.RequestUri!, body, request.Headers.Authorization?.Parameter,
            request.Headers.TryGetValues("If-Match", out var tags) ? tags.Single() : null);
        lock (Calls)
        {
            Calls.Add(call);
            if (Instead?.Invoke(call) is { } instead) return instead;
            var answer = Answer(call);
            return Lost?.Invoke(call) ?? answer;
        }
    }

    private HttpResponseMessage Answer(Call call) => call.Address.Host switch
    {
        "login.microsoftonline.com" when call.Method == HttpMethod.Post => Login(call),
        "graph.microsoft.com" => Graph(call),
        DownloadHost when call.Method == HttpMethod.Get => Download(call),
        var host => throw new InvalidOperationException($"A request to {host}."),
    };

    /// <summary>The host that gives the text of a file. Its address is the only permission that it asks for.</summary>
    public const string DownloadHost = "content.microsoftpersonalcontent.com";

    private readonly Dictionary<string, string> downloads = [];

    private HttpResponseMessage Download(Call call)
    {
        if (call.Bearer is not null) throw new InvalidOperationException("A token to the download host.");
        return downloads.TryGetValue(call.Address.Query, out var id) && Files.FirstOrDefault(f => f.Id == id) is { } file
            ? new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(file.Content) }
            : new HttpResponseMessage(HttpStatusCode.NotFound);
    }

    private HttpResponseMessage Login(Call call)
    {
        var form = call.Body.Split('&').Select(p => p.Split('=', 2))
            .ToDictionary(p => Uri.UnescapeDataString(p[0]), p => Uri.UnescapeDataString(p[1].Replace('+', ' ')));
        if (call.Address.AbsolutePath == "/consumers/oauth2/v2.0/devicecode")
        {
            return Json(HttpStatusCode.OK, new
            {
                device_code = Secret("device"), user_code = "ABCD1234", verification_uri = "https://www.microsoft.com/link",
                expires_in = 900, interval = 5,
            });
        }

        if (form["grant_type"] == "refresh_token")
        {
            return refreshTokens.Contains(form["refresh_token"]) ? Tokens() : Refuse("invalid_grant");
        }

        return SignInError is { } error ? Refuse(error) : Tokens();

        static HttpResponseMessage Refuse(string error) => Json(HttpStatusCode.BadRequest, new { error, error_description = error });
    }

    private HttpResponseMessage Tokens()
    {
        var access = Secret("access");
        accessTokens[access] = time.GetUtcNow().AddSeconds(3599);
        return Json(HttpStatusCode.OK, new { token_type = "Bearer", scope = Scope, expires_in = 3599, access_token = access, refresh_token = NewRefreshToken() });
    }

    private HttpResponseMessage Graph(Call call)
    {
        if (call.Bearer is null || !accessTokens.TryGetValue(call.Bearer, out var until) || until <= time.GetUtcNow())
        {
            return Error(HttpStatusCode.Unauthorized, "InvalidAuthenticationToken");
        }

        var path = call.Address.AbsolutePath;
        const string approot = "/v1.0/me/drive/special/approot";
        const string byName = approot + ":/";
        const string byId = "/v1.0/me/drive/items/";
        if (call.Method == HttpMethod.Get && path == approot) return Folder("");

        if (call.Method == HttpMethod.Get && path.StartsWith(byId))
        {
            var rest = path[byId.Length..];
            if (rest.EndsWith("/content"))
            {
                var wantedId = Uri.UnescapeDataString(rest[..^"/content".Length]);
                if (Files.All(f => f.Id != wantedId)) return Error(HttpStatusCode.NotFound, "itemNotFound");
                var key = $"?tempauth={Secret("download")}";
                var address = new Uri($"https://{DownloadHost}/personal/download{key}");
                downloads[address.Query] = wantedId;
                var redirect = new HttpResponseMessage(HttpStatusCode.Found);
                redirect.Headers.Location = address;
                return redirect;
            }

            if (rest.IndexOf(":/", StringComparison.Ordinal) is >= 0 and var colon)
            {
                return FolderOf(Uri.UnescapeDataString(rest[..colon])) is { } parent
                    ? Named(Full(parent, Uri.UnescapeDataString(rest[(colon + 2)..])))
                    : Error(HttpStatusCode.NotFound, "itemNotFound");
            }

            var id = Uri.UnescapeDataString(rest);
            if (movedOut.Contains(id)) return Error(HttpStatusCode.Forbidden, "accessDenied");
            if (Files.FirstOrDefault(f => f.Id == id) is { } item) return Item(HttpStatusCode.OK, item);
            return FolderOf(id) is { } known ? Folder(known) : Error(HttpStatusCode.NotFound, "itemNotFound");
        }

        if (call.Method == HttpMethod.Get && path.StartsWith(byName))
        {
            return Named(Uri.UnescapeDataString(path[byName.Length..]));
        }

        if (call.Method == HttpMethod.Post && path == approot + "/children") return Error(HttpStatusCode.BadRequest, "invalidRequest");
        if (call.Method == HttpMethod.Post && path.StartsWith(byId) && path.EndsWith("/children"))
        {
            var parentId = Uri.UnescapeDataString(path[byId.Length..^"/children".Length]);
            if (movedOut.Contains(parentId)) return Error(HttpStatusCode.Forbidden, "accessDenied");
            if (Files.Any(f => f.Id == parentId)) return Error(HttpStatusCode.BadRequest, "invalidRequest");
            return FolderOf(parentId) is { } into ? MakeFolder(into, call.Body) : Error(HttpStatusCode.NotFound, "itemNotFound");
        }

        if (call.Method == HttpMethod.Put && path.EndsWith(":/content") && (path.StartsWith(byName) || path.StartsWith(byId)))
        {
            string folder, name;
            if (path.StartsWith(byName))
            {
                var target = Uri.UnescapeDataString(path[byName.Length..^":/content".Length]);
                var slash = target.LastIndexOf('/');
                folder = slash < 0 ? "" : target[..slash];
                name = target[(slash + 1)..];
            }
            else
            {
                var parts = path[byId.Length..^":/content".Length].Split(":/");
                if (FolderOf(Uri.UnescapeDataString(parts[0])) is not { } known) return Error(HttpStatusCode.NotFound, "itemNotFound");
                (folder, name) = (known, Uri.UnescapeDataString(parts[1]));
            }

            if (folder.Length > 0 && !Folders.Contains(folder)) return Error(HttpStatusCode.NotFound, "itemNotFound");
            bool Taken(string n) => Files.Any(f => f.Name == n && f.Folder.Equals(folder, StringComparison.OrdinalIgnoreCase));
            if (Taken(name))
            {
                if (!call.Address.Query.Contains("conflictBehavior=rename")) return Error(HttpStatusCode.Conflict, "nameAlreadyExists");
                var stem = Path.GetFileNameWithoutExtension(name);
                name = Enumerable.Range(1, 100).Select(i => $"{stem} {i}{Path.GetExtension(name)}").First(n => !Taken(n));
            }

            return Item(HttpStatusCode.Created, Add(name, call.Body, folder));
        }

        if (call.Method == HttpMethod.Put && path.StartsWith(byId) && path.EndsWith("/content"))
        {
            var id = Uri.UnescapeDataString(path[byId.Length..^"/content".Length]);
            if (Files.FirstOrDefault(f => f.Id == id) is not { } file) return Error(HttpStatusCode.NotFound, "itemNotFound");
            if (call.IfMatch is not null && call.IfMatch != file.ETag) return Error(HttpStatusCode.PreconditionFailed, "notAllowed");
            Edit(id, call.Body);
            return Item(HttpStatusCode.OK, Files.Single(f => f.Id == id));
        }

        return Error(HttpStatusCode.NotFound, "itemNotFound");
    }

    private HttpResponseMessage Named(string wanted)
    {
        if (Folders.TryGetValue(wanted, out var folder)) return Folder(folder);
        return Files.FirstOrDefault(f => Full(f).Equals(wanted, StringComparison.OrdinalIgnoreCase)) is { } file
            ? Item(HttpStatusCode.OK, file)
            : Error(HttpStatusCode.NotFound, "itemNotFound");
    }

    private static HttpResponseMessage Item(HttpStatusCode status, File f) => Json(status, new { id = f.Id, name = f.Name, eTag = f.ETag });

    private static string Full(File f) => Full(f.Folder, f.Name);

    private static string Full(string folder, string name) => folder.Length == 0 ? name : $"{folder}/{name}";

    private string? FolderOf(string id) => folderIds.FirstOrDefault(p => p.Value == id).Key is { } path && (path.Length == 0 || Folders.Contains(path)) ? path : null;

    private string FolderId(string path) =>
        folderIds.TryGetValue(path, out var id) ? id : folderIds[path] = $"folder!{++numbers}";

    private HttpResponseMessage Folder(string path, HttpStatusCode status = HttpStatusCode.OK)
    {
        var place = path.Length == 0 ? AppFolder : $"{AppFolder}/{path}";
        var slash = place.LastIndexOf('/');
        var above = slash < 0 ? "" : "/" + string.Join('/', place[..slash].Split('/').Select(Uri.EscapeDataString));
        return Json(status, new
        {
            id = FolderId(path),
            name = place[(slash + 1)..],
            folder = new { },
            parentReference = new { path = "/drive/root:" + above },
            createdBy = new { user = new { displayName = DisplayName } },
        });
    }

    private HttpResponseMessage MakeFolder(string parent, string body)
    {
        var name = JsonDocument.Parse(body).RootElement.GetProperty("name").GetString()!;
        var path = Full(parent, name);
        if (Folders.Contains(path) || Files.Any(f => Full(f).Equals(path, StringComparison.OrdinalIgnoreCase)))
        {
            return Error(HttpStatusCode.Conflict, "nameAlreadyExists");
        }

        Folders.Add(path);
        return Folder(path, HttpStatusCode.Created);
    }

    private void Change(string id, Func<File, File> change)
    {
        var index = Files.FindIndex(f => f.Id == id);
        Files[index] = change(Files[index]);
    }

    // The same shape as a token of a personal account: it has characters that a form or an address changes.
    private string Secret(string kind)
    {
        var secret = $"M.C5_{kind}!{Guid.NewGuid():N}";
        Secrets.Add(secret);
        return secret;
    }
}
