using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;
using Tatl.Adapters.Postgres;
using Tatl.Host;

var builder = WebApplication.CreateBuilder(args);

// Cookie keys must survive restarts. They go to Postgres when ConnectionStrings:Tatl is set.
// The host does not migrate the schema: apply the migrations before start.
var dataProtection = builder.Services.AddDataProtection().SetApplicationName("tatl");
if (builder.Configuration.GetConnectionString("Tatl") is { Length: > 0 } connectionString)
{
    builder.Services.AddDbContext<TatlDbContext>(options => TatlDbContext.Configure(options, connectionString));
    dataProtection.PersistKeysToDbContext<TatlDbContext>();
}

builder.AddTatlAuth();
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

app.UseAuthentication();
app.UseAuthorization();
app.MapTatlAuth();

// Every /api/* endpoint requires the Allowed policy.
var api = app.MapGroup("/api").RequireAuthorization(TatlAuth.AllowedPolicy);
api.MapGet("/me", (HttpContext context) => context.Caller());

app.Run();

public partial class Program;
