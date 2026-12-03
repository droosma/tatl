using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;

namespace Tatl.Host.Tests;

public class ReleaseGuardTests
{
    // CI runs this test in a Release build, where the fake login must stop the host at startup.
    [Fact]
    public void Fake_login_in_a_Release_build_throws_at_startup()
    {
        if (TatlAuth.FakeLoginBuilt) return; // a Debug build has the fake login by design
        using var host = new WebApplicationFactory<Program>().WithWebHostBuilder(b => b
            .UseEnvironment("Development").UseSetting("Auth:FakeLogin:Enabled", "true"));
        Assert.Contains("Debug build", Assert.ThrowsAny<Exception>(() => host.CreateClient()).ToString());
    }
}
