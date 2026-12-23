using Microsoft.EntityFrameworkCore;
using Tatl.Adapters.Postgres;

namespace Tatl.Adapters.Tests;

public class UserDataCoverageTests
{
    [Fact]
    public void Every_table_with_a_tenant_is_cleared()
    {
        var builder = new DbContextOptionsBuilder<TatlDbContext>();
        TatlDbContext.Configure(builder, "Host=localhost;Database=unused"); // the model needs no connection
        using var db = new TatlDbContext(builder.Options);

        var withTenant = db.Model.GetEntityTypes()
            .Where(t => t.GetProperties().Select(p => p.GetColumnName()).Intersect(["provider", "user_id"]).Count() == 2)
            .Select(t => t.ClrType.Name);

        // The user row is not in the list: the cleaner removes it last, through the user store.
        Assert.Equal(withTenant.Order(), PostgresUserData.Covered.Append(typeof(UserRow)).Select(t => t.Name).Order());
    }
}
