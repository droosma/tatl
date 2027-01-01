using System.Runtime.CompilerServices;

namespace Tatl.Host.Tests;

/// <summary>Storage:DataRoot is required. Tests that do not set it get this absolute temp directory.</summary>
static class DefaultDataRoot
{
    [ModuleInitializer]
    internal static void Init()
    {
        var root = Directory.CreateTempSubdirectory("tatl-test-default-").FullName;
        Environment.SetEnvironmentVariable("Storage__DataRoot", root);
        AppDomain.CurrentDomain.ProcessExit += (_, _) => Remove(root);
    }

    internal static void Remove(string root)
    {
        try { Directory.Delete(root, true); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }
}
