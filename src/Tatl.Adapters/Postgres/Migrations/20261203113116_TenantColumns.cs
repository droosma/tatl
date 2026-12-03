using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tatl.Adapters.Postgres.Migrations
{
    /// <inheritdoc />
    public partial class TenantColumns : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropPrimaryKey(
                name: "pk_step_records",
                table: "step_records");

            migrationBuilder.DropPrimaryKey(
                name: "pk_speech_connections",
                table: "speech_connections");

            migrationBuilder.RenameColumn(
                name: "tenant",
                table: "speech_connections",
                newName: "user_id");

            migrationBuilder.AddColumn<string>(
                name: "provider",
                table: "step_records",
                type: "text",
                nullable: false,
                defaultValue: "");

            migrationBuilder.AddColumn<string>(
                name: "user_id",
                table: "step_records",
                type: "text",
                nullable: false,
                defaultValue: "");

            migrationBuilder.AddColumn<string>(
                name: "provider",
                table: "speech_connections",
                type: "text",
                nullable: false,
                defaultValue: "");

            // Keep the rows: split "provider:userId" and take the owner of a step record from its recording.
            migrationBuilder.Sql("UPDATE speech_connections SET provider = split_part(user_id, ':', 1), user_id = substr(user_id, strpos(user_id, ':') + 1)");
            migrationBuilder.Sql("UPDATE step_records s SET provider = r.provider, user_id = r.user_id FROM recordings r WHERE r.id = s.recording_id");
            migrationBuilder.Sql("DELETE FROM step_records WHERE provider = ''");

            migrationBuilder.AddPrimaryKey(
                name: "pk_step_records",
                table: "step_records",
                columns: new[] { "provider", "user_id", "recording_id", "step" });

            migrationBuilder.AddPrimaryKey(
                name: "pk_speech_connections",
                table: "speech_connections",
                columns: new[] { "provider", "user_id" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropPrimaryKey(
                name: "pk_step_records",
                table: "step_records");

            migrationBuilder.DropPrimaryKey(
                name: "pk_speech_connections",
                table: "speech_connections");

            migrationBuilder.Sql("UPDATE speech_connections SET user_id = provider || ':' || user_id");

            migrationBuilder.DropColumn(
                name: "provider",
                table: "step_records");

            migrationBuilder.DropColumn(
                name: "user_id",
                table: "step_records");

            migrationBuilder.DropColumn(
                name: "provider",
                table: "speech_connections");

            migrationBuilder.RenameColumn(
                name: "user_id",
                table: "speech_connections",
                newName: "tenant");

            migrationBuilder.AddPrimaryKey(
                name: "pk_step_records",
                table: "step_records",
                columns: new[] { "recording_id", "step" });

            migrationBuilder.AddPrimaryKey(
                name: "pk_speech_connections",
                table: "speech_connections",
                column: "tenant");
        }
    }
}
