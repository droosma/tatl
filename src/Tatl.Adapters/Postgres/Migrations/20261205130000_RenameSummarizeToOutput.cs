using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tatl.Adapters.Postgres.Migrations
{
    /// <summary>Data-only migration: rewrites the stored Summarizing state and summarize step to Writing and output.</summary>
    [DbContext(typeof(TatlDbContext))]
    [Migration("20261205130000_RenameSummarizeToOutput")]
    public partial class RenameSummarizeToOutput : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("UPDATE recordings SET state = 'Writing' WHERE state = 'Summarizing';");
            migrationBuilder.Sql("UPDATE step_records SET step = 'output' WHERE step = 'summarize';");
            migrationBuilder.Sql("UPDATE step_records SET artifact_name = 'output.draft.md' WHERE step = 'output' AND artifact_name = 'summary.draft.md';");
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("UPDATE step_records SET artifact_name = 'summary.draft.md' WHERE step = 'output' AND artifact_name = 'output.draft.md';");
            migrationBuilder.Sql("UPDATE step_records SET step = 'summarize' WHERE step = 'output';");
            migrationBuilder.Sql("UPDATE recordings SET state = 'Summarizing' WHERE state = 'Writing';");
        }
    }
}
