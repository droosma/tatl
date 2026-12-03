using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tatl.Adapters.Postgres.Migrations
{
    /// <inheritdoc />
    public partial class JobPerRecording : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateIndex(
                name: "ix_pipeline_jobs_recording_id",
                table: "pipeline_jobs",
                column: "recording_id",
                unique: true,
                filter: "status IN ('Pending', 'Leased')");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ix_pipeline_jobs_recording_id",
                table: "pipeline_jobs");
        }
    }
}
