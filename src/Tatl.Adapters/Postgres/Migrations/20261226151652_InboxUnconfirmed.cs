using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tatl.Adapters.Postgres.Migrations
{
    /// <inheritdoc />
    public partial class InboxUnconfirmed : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "sent_folder",
                table: "inbox_notes",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "sent_name",
                table: "inbox_notes",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "sent_outcome",
                table: "inbox_notes",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "sent_sha256",
                table: "inbox_notes",
                type: "text",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "sent_folder",
                table: "inbox_notes");

            migrationBuilder.DropColumn(
                name: "sent_name",
                table: "inbox_notes");

            migrationBuilder.DropColumn(
                name: "sent_outcome",
                table: "inbox_notes");

            migrationBuilder.DropColumn(
                name: "sent_sha256",
                table: "inbox_notes");
        }
    }
}
