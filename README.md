# Tatl

Self-hosted meeting transcription. Share a recording from your phone, answer a few questions, get a clean transcript and a summary.

Status: early build. See [DESIGN.md](DESIGN.md) and [HANDOFF.md](HANDOFF.md).

## Run locally

Needs the .NET SDK from `global.json`, Node 20 or later, Docker and ffmpeg.

```bash
cp .env.example .env          # dev database password
docker compose up -d          # Postgres 17
dotnet build Tatl.slnx
dotnet run --project src/Tatl.Host   # http://localhost:5000/health, web/ served at /
```

## Test

```bash
dotnet test Tatl.slnx         # all tests; Postgres and ffmpeg tests need Docker and ffmpeg
npm test --prefix web
factory verify                # build + tests without Postgres/ffmpeg traits + web tests
```
