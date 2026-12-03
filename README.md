# Tatl

Self-hosted meeting transcription. Share a recording from your phone, answer a few questions, get a clean transcript and a summary.

Status: early build. See [DESIGN.md](DESIGN.md) and [HANDOFF.md](HANDOFF.md).

## Run locally

Needs the .NET SDK from `global.json`, Docker and ffmpeg. Node 20 or later is needed only for the web tests.

```bash
cp .env.example .env            # dev database password (POSTGRES_PASSWORD)
docker compose up -d            # Postgres 17 on 127.0.0.1:5432 only
dotnet tool restore             # dotnet-ef, pinned in .config/dotnet-tools.json

export ASPNETCORE_ENVIRONMENT=Development
export ConnectionStrings__Tatl="Host=localhost;Port=5432;Database=tatl;Username=tatl;Password=tatl-dev"
export Storage__DataRoot="$PWD/data"       # absolute path, same value for host and worker
export Auth__FakeLogin__Enabled=true       # Development and Debug build only
export Auth__AllowedUsers="github:1"

dotnet run --project src/Tatl.Host         # http://localhost:5023 (launchSettings.json), serves web/ at /
dotnet run --project src/Tatl.Worker       # in a second terminal, same environment variables
```

Sign in with the fake login: open `http://localhost:5023/.auth/login/github?userId=1&userDetails=me&post_login_redirect_uri=/`.
The user id must be in `Auth:AllowedUsers`.

Config keys:

| Key | Used by | Notes |
|-----|---------|-------|
| `ConnectionStrings:Tatl` | host, worker | Required for the worker. The host runs without it, with no database. |
| `Storage:DataRoot` | host, worker | Required, absolute path. Both processes fail at start when it is missing or relative. |
| `Auth:AllowedUsers` | host | Comma-separated `provider:id` list, for example `github:123`. |
| `Auth:GitHub:ClientId`, `Auth:GitHub:ClientSecret` | host | GitHub sign-in. Not needed with the fake login. |
| `Auth:FakeLogin:Enabled` | host | Development and Debug build only. |
| `Database:MigrateOnStart` | host | Default `true` in Development, `false` elsewhere. |
| `Web:Dir` | host | Set to `../../web` in `appsettings.Development.json`. |

### Migrations

In Development the host applies the migrations at start (`Database:MigrateOnStart`). Run the host once before the worker.
In production, set `Database:MigrateOnStart=false` and run the pinned tool before start:

```bash
dotnet tool restore
ConnectionStrings__Tatl="Host=...;Database=tatl;Username=...;Password=..." dotnet ef database update --project src/Tatl.Adapters
```

## Test

```bash
dotnet test Tatl.slnx         # all tests; Postgres and ffmpeg tests need Docker and ffmpeg
npm test --prefix web
factory verify                # build + tests without Postgres/ffmpeg traits + web tests
```
