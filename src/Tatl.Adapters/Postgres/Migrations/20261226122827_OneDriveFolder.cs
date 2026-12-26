using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tatl.Adapters.Postgres.Migrations
{
    /// <inheritdoc />
    public partial class OneDriveFolder : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "folder",
                table: "onedrive_connections",
                type: "text",
                nullable: false,
                defaultValue: "");

            migrationBuilder.AddColumn<string>(
                name: "folder_id",
                table: "onedrive_connections",
                type: "text",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "folder",
                table: "onedrive_connections");

            migrationBuilder.DropColumn(
                name: "folder_id",
                table: "onedrive_connections");
        }
    }
}
