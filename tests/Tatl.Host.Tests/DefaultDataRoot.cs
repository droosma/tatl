using System.Runtime.CompilerServices;

namespace Tatl.Host.Tests;

/// <summary>Storage:DataRoot is required. Tests that do not set it get this absolute temp directory.</summary>
static class DefaultDataRoot
{
    [ModuleInitializer]
    internal static void Init() =>
        Environment.SetEnvironmentVariable("Storage__DataRoot", Path.Combine(Path.GetTempPath(), "tatl-test-default"));
}
