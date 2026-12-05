using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tatl.Adapters.Postgres.Migrations
{
    /// <summary>Drops claude_connections.model. The step settings hold the models.</summary>
    [DbContext(typeof(TatlDbContext))]
    [Migration("20261205150000_DropClaudeConnectionModel")]
    public partial class DropClaudeConnectionModel : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder) =>
            migrationBuilder.DropColumn(name: "model", table: "claude_connections");

        protected override void Down(MigrationBuilder migrationBuilder) =>
            migrationBuilder.AddColumn<string>(name: "model", table: "claude_connections", type: "text", nullable: false, defaultValue: "haiku");
    }
}
