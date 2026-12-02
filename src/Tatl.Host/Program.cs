using Microsoft.Extensions.FileProviders;

var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();

app.MapGet("/health", () => Results.Ok(new { status = "ok" }));

// Static files come from web/ (override with Web:Dir); missing dir serves nothing.
var webDir = Path.GetFullPath(app.Configuration["Web:Dir"] ?? "web", app.Environment.ContentRootPath);
if (Directory.Exists(webDir))
{
    var files = new PhysicalFileProvider(webDir);
    app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = files });
    app.UseStaticFiles(new StaticFileOptions { FileProvider = files });
}

app.Run();

public partial class Program;
