# Tatl

Landing page: <https://droosma.github.io/tatl/>

Tatl is free software under the [MIT license](LICENSE).

Self-hosted meeting transcription. Share a recording from your phone, answer a few questions, get a clean transcript and an output.

Pipeline: Convert, Transcribe, Correct, Output, then `AwaitingAnswers` (a pause for your answers), Finalize and `Done`. Recording states: `Uploaded`, `Queued`, `Converting`, `Transcribing`, `Correcting`, `Writing`, `AwaitingAnswers`, `Finalizing`, `Done`, `Failed`, `BlockedAuth`, `BlockedQuota`.

A finished recording can go as one note to an Obsidian inbox in your own OneDrive (**Save to OneDrive**), when `OneDrive:ClientId` is set and you connected OneDrive.

Each person can take all their own data as one zip and add it to another Tatl (**Export and import**; the keys are not in it): `GET /api/export` (and `/api/export/size`), the resumable upload `/api/import/upload`, and `/api/import` (`GET` for the progress, `DELETE` to stop). See [DESIGN.md](DESIGN.md#export-and-import).

Status: early build. See [DESIGN.md](DESIGN.md) and [HANDOFF.md](HANDOFF.md).

## Install on Proxmox

One line pasted in the shell of a Proxmox VE host creates an unprivileged Alpine LXC and installs
Tatl in it. You answer four questions there, and set up the rest in the browser.

Have this ready:

- A name, for example `tatl.example.com`, that points to your proxy.
- A proxy (for example nginx) with a certificate for that name. It needs a private IPv4 address on your network.
- A GitHub account.

The line only installs:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/droosma/tatl/main/deploy/proxmox/ct/tatl.sh)"
```

1. Answer the four questions: container id, storage, network and backup job.
2. Open the link that the install prints, on your home network. It works for 24 hours:
   `http://<lxc ip>:8080/setup#key=...`
3. Do the four steps in the browser:
   1. **Address:** the public address, and the IP address of your proxy.
   2. **GitHub:** make an OAuth app with the two addresses that the page shows, then enter its client id and secret.
   3. **Does it arrive?** Tatl checks that the public address reaches it through your proxy.
   4. **Sign in:** the person who signs in here is the admin.

Then the key is dead, Tatl refuses direct visits, and you save the Speech key and the Claude token in Settings.

To get a new link, or to change the address, the proxy or GitHub later, run `tatl-setup` in the container:
`pct exec <ctid> -- /usr/local/bin/tatl-setup`.

An example for nginx:

```nginx
server {
    listen 443 ssl;
    server_name tatl.example.com;
    ssl_certificate     /etc/letsencrypt/live/tatl.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/tatl.example.com/privkey.pem;

    client_max_body_size 8m;        # tus chunks are 5 MB
    proxy_request_buffering off;

    location / {
        proxy_pass http://<lxc ip>:8080;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
        proxy_http_version 1.1;             # live updates use a WebSocket
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        $http_connection;
    }
}
```

For an install without a browser (an answers file), give these five variables before the line. Here the
admin is named by the numeric GitHub id, from `https://api.github.com/users/<name>`:

```bash
var_ctid=9201 TATL_HOSTNAME=tatl.example.com TATL_NGINX_IP=192.168.1.5 \
  TATL_GH_CLIENT_ID=<client id> TATL_GH_CLIENT_SECRET=<client secret> TATL_ALLOWED_USERS=github:<numeric id> \
  bash -c "$(curl -fsSL https://raw.githubusercontent.com/droosma/tatl/main/deploy/proxmox/ct/tatl.sh)"
```

To update Tatl, run `update` in the shell of the container (`pct enter <ctid>`).

The setup, the overrides and the offline `--tarball` route: [deploy/proxmox/README.md](deploy/proxmox/README.md).

## Run locally

Needs the .NET SDK from `global.json`, Docker and ffmpeg. The worker also needs the Claude Code CLI (`claude`) on its `PATH`, at the version in `PipelineOptions.ClaudeVersion` (`Pipeline:ClaudeVersion`, now `2.1.336`). The Correct, Output and Finalize steps fail with `claude-missing` without it. Node 20 or later is needed only for the web tests.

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
The user id must be an active user. At the first start, `Auth:AllowedUsers` fills the user table: the first entry becomes admin. Add more people on the Users page, not in the setting.

A person who signs in without access presses "Ask for access". An admin answers in the profile menu or on the Users page.

An admin manages the users with `GET /api/users`, `POST /api/users` with `{"login": "<GitHub user name>"}` and `PATCH /api/users/{provider}/{userId}` with `{"role": "user"|"admin"}` or `{"status": "active"|"blocked"}`. The page `/users.html` does this, and the clear below, for an admin. The profile menu of an admin links to it, and it shows the open access requests with the buttons Add and Do not add. The host looks up the numeric id at `api.github.com` without a token, so GitHub limits the number of lookups per hour (`503 github-unavailable`). The last active admin stays (`409 last-admin`).

`DELETE /api/users/{provider}/{userId}/data` deletes all data of a blocked person: recordings and their files, unfinished uploads, output types, step settings, the connections, waiting jobs, and then the person. A person who is not blocked gives `409 not-blocked`. This cannot be undone. When it stops halfway, the person stays in the list as blocked: run it again. It does not remove the data from backups.

### Run behind an HTTPS tunnel

A tunnel gives the phone an `https://` address and forwards to `http://localhost:5023`.
The tunnel client runs on the same machine, so the default `ForwardedHeaders:KnownProxies` (loopback) is right.
The host then sees the `https` scheme and builds an `https://` GitHub `redirect_uri`.

```
devtunnel host -p 5023 --allow-anonymous      # or: tailscale funnel 5023
```

Register this callback URL in the GitHub OAuth app: `https://<tunnel host>/signin-github`.
The fake login answers only direct loopback calls without `X-Forwarded-*` headers, so it does not work through the tunnel. Use GitHub login there.
The host rejects a `POST`, `PUT`, `PATCH` or `DELETE` whose `Origin` differs from its own scheme and host.

Config keys:

| Key | Used by | Notes |
|-----|---------|-------|
| `ConnectionStrings:Tatl` | host, worker | Required for the worker. The host runs without it only in Development, with no database. |
| `Storage:DataRoot` | host, worker | Required, absolute path. Both processes fail at start when it is missing or relative. |
| `Auth:AllowedUsers` | host | Comma-separated `provider:id` list, for example `github:123`. It only fills a user table without people (access requests do not count): the first entry becomes admin, the others user. After that, changes have no effect. |
| `Auth:GitHub:ClientId`, `Auth:GitHub:ClientSecret` | host | GitHub sign-in. Not needed with the fake login. |
| `Setup:Enabled` | host | `true` opens the setup in the browser until it is done. The installer writes it for an install without the five variables. It has no effect when `Auth:GitHub:ClientId` comes from the environment. The public host name, the proxy and GitHub are then in the database, and a value of the environment wins. See [DESIGN.md](DESIGN.md#setup-in-the-browser). |
| `Auth:FakeLogin:Enabled` | host | Development and Debug build only. |
| `ForwardedHeaders:KnownProxies` | host | Proxy IPs whose `X-Forwarded-For` and `X-Forwarded-Proto` are trusted. Default: loopback. The fake login refuses to start when a non-loopback address is listed. |
| `Database:MigrateOnStart` | host | Default `true` in Development, `false` elsewhere. |
| `Web:Dir` | host | Set to `../../web` in `appsettings.Development.json`. |
| `Import:DiskReserveBytes` | host | Free disk space that an import leaves. Default: 1 GiB. |
| `OneDrive:ClientId` | host | Client id of the app at Microsoft, not a secret. Empty: no OneDrive card and no **Save to OneDrive**. See [deploy/proxmox/README.md](deploy/proxmox/README.md#onedrive-save-to-onedrive). |
| `AllowedHosts` | host | Its first host name without `*` is the address in the `source` property of a saved note. With `*` only (the default), a save gives `409 no-address`. |

### Website

The website (`site/`, published by the merge) has its pictures in `site/assets`. All of them come from the real app with invented data. One command makes them again:

```bash
node web/scripts/site-shots.mjs
```

It needs what the browser tests need (Docker, the .NET SDK, Chromium of Playwright) and takes about two minutes. Set `FONTCONFIG_FILE` to a fontconfig file with Palatino and Segoe UI for the look of a normal PC. CI does not run it. `npm test --prefix web` checks the pages, the pictures and their sizes.

### Web design

The pages use the night fairy design: `docs/design/one-light/` is the reference (`docs/design/redesign/` and `docs/design/mockup.html` are older). Colors, type and spacing are tokens in `web/app.css` only, with the values of `docs/design/one-light/`. Edit that file, then run `python3 docs/design/build.py` to refresh the docs copies.

## Settings page

Each user opens Settings after sign-in. It shows one section at a time (on a phone, a list of the sections first). The section Connections has these cards:

- **Azure Speech:** the endpoint and the key.
- **Claude Code:** the token from `claude setup-token`, and the model (default `haiku`). Tatl stores the token encrypted per user and never shows it again, only its last 4 characters and an expiry estimate. Delete removes it. When you save a token, Tatl queues your blocked recordings again.
- **OneDrive** (only with `OneDrive:ClientId`): connect a personal Microsoft account with a code, and set the folder of the inbox. Tatl can use only its own folder.

Tatl runs a user's jobs only with that user's own token.

The API can test a saved connection: `POST /api/settings/speech/test` and `POST /api/settings/claude/test` give 202, or 409 when nothing is saved. The worker sends 2 seconds of silence to Speech, or a one-word question to Claude. The GET calls show the result in `test`: `pending`, `running`, `passed` or `failed` with a reason code. Saving or deleting the connection removes the result. Tatl runs no scheduled tests. On the Settings page the Azure Speech and Claude cards have a Test button, and they run the test after you save a changed endpoint, key or token.

### Data Protection certificate

The Data Protection key ring (cookie keys and Speech key encryption) is encrypted with a PFX certificate.
Host and worker must use the same PFX. Outside Development, startup fails when the certificate is missing or unreadable.
In Development without a certificate, the key ring stays unprotected and one warning is logged.

| Key | Meaning |
|---|---|
| `DataProtection:CertificatePath` | Path to the PFX file. |
| `DataProtection:CertificatePassword` | PFX password. Use an env var (`DataProtection__CertificatePassword`) or user secrets. Never a file in the repository. |

Make a self-signed PFX and restrict it to the service user:

```bash
openssl req -x509 -newkey rsa:2048 -nodes -keyout tatl-dp.key -out tatl-dp.crt -days 3650 -subj "/CN=tatl-data-protection"
openssl pkcs12 -export -inkey tatl-dp.key -in tatl-dp.crt -out /etc/tatl/dp.pfx -passout env:DP_PASSWORD
shred -u tatl-dp.key tatl-dp.crt
chown tatl:tatl /etc/tatl/dp.pfx && chmod 600 /etc/tatl/dp.pfx
```

Back up the PFX. Without it the stored Speech keys and sessions cannot be read.

### Failure reasons

A failed recording shows one of these reasons on the recording page, with a Retry button.

| Reason | Meaning and action |
|---|---|
| `speech-not-configured` | No Azure Speech connection. Open Settings. |
| `speech-auth` | Azure rejected the key. Check the key and endpoint in Settings. |
| `speech-unavailable` | Azure Speech is not available or timed out. Retry later. |
| `speech-truncated` | The transcript ends before the audio. Accept it, or transcribe again (calls Azure again). |
| `speech-empty` | Azure found no speech. Check the audio and locales. |
| `ffmpeg-missing` | The server has no ffmpeg. Install it. |
| `ffmpeg-failed` | ffmpeg could not convert the file. The file may be damaged. |
| `original-missing` | The uploaded file is gone. Upload again. |
| `audio-too-long` | The joined parts are over 5 hours or 500 MB. Upload fewer or shorter parts. |
| `claude-not-configured` | No Claude token. Open Settings. |
| `claude-auth` | Claude rejected the token, or it expired. Save a new token in Settings. |
| `claude-quota` | The Claude usage limit is reached. Tatl tries again in about an hour. |
| `claude-missing` | The server has no Claude Code CLI. Install it. |
| `claude-unavailable` | Claude did not answer in time. Retry later. |
| `claude-failed` | Claude could not finish the step. The server log has details. |
| `internal` | Unexpected error, or three expired leases. The server log has details. |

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
factory verify                # no merge commits + build + tests without Postgres/ffmpeg traits + web tests + browser tests of the changed files
```

### Live Claude tests

The tests with trait `Backend=Claude` call the real Claude Code CLI. They skip unless `TATL_LIVE_CLAUDE=1`. `factory verify` and `ci.yml` exclude them.

Owner setup, one time:

1. Create the GitHub environment `claude-live`. Set the deployment branch rule to `main` only.
2. Add the secret `CLAUDE_CODE_OAUTH_TOKEN` to that environment.
3. Run the workflow `claude-live` on `main`. It uploads `changes.json` from the correction test.

Run locally:

```bash
mkdir -p ~/.config/tatl && install -m 600 /dev/null ~/.config/tatl/claude.env
echo 'CLAUDE_CODE_OAUTH_TOKEN=<token>' >> ~/.config/tatl/claude.env
TATL_LIVE_CLAUDE=1 dotnet test --filter Backend=Claude
```

The token comes from `CLAUDE_CODE_OAUTH_TOKEN` first, then from that file. The tests fail with a clear message when there is no token. The installed CLI must match `PipelineOptions.ClaudeVersion`.
