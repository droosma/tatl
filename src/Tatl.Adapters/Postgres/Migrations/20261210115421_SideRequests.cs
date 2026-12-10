using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tatl.Adapters.Postgres.Migrations
{
    /// <inheritdoc />
    public partial class SideRequests : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "side_requests",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    provider = table.Column<string>(type: "text", nullable: false),
                    user_id = table.Column<string>(type: "text", nullable: false),
                    recording_id = table.Column<Guid>(type: "uuid", nullable: false),
                    kind = table.Column<string>(type: "text", nullable: false),
                    key = table.Column<string>(type: "text", nullable: false),
                    status = table.Column<string>(type: "text", nullable: false),
                    reason = table.Column<string>(type: "text", nullable: true),
                    attempts = table.Column<int>(type: "integer", nullable: false),
                    enqueued_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    leased_until = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_side_requests", x => x.id);
                });

            migrationBuilder.CreateIndex(
                name: "ix_side_requests_recording_id_kind_key",
                table: "side_requests",
                columns: new[] { "recording_id", "kind", "key" },
                unique: true,
                filter: "status IN ('Pending', 'Leased')");

            migrationBuilder.CreateIndex(
                name: "ix_side_requests_status_enqueued_at",
                table: "side_requests",
                columns: new[] { "status", "enqueued_at" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "side_requests");
        }
    }
}
