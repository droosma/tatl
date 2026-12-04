using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tatl.Adapters.Postgres.Migrations
{
    /// <inheritdoc />
    public partial class RecordingType : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "type_id",
                table: "recordings",
                type: "uuid",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "type_id",
                table: "recordings");
        }
    }
}
