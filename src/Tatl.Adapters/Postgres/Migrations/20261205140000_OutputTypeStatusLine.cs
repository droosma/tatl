using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tatl.Adapters.Postgres.Migrations
{
    /// <summary>Adds the optional status line of an output type. Existing Meeting types get "Summarizing".</summary>
    [DbContext(typeof(TatlDbContext))]
    [Migration("20261205140000_OutputTypeStatusLine")]
    public partial class OutputTypeStatusLine : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(name: "status_line", table: "output_types", type: "text", nullable: true);
            migrationBuilder.Sql("UPDATE output_types SET status_line = 'Summarizing' WHERE name = 'Meeting' AND status_line IS NULL;");
        }

        protected override void Down(MigrationBuilder migrationBuilder) =>
            migrationBuilder.DropColumn(name: "status_line", table: "output_types");
    }
}
