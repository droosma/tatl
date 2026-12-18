# Adversarial security review, 2026-12-07

Scope: `origin/main` at `81f8550` (114 commits after the `051c5c1` snapshot), the live guest 9201, and the GitHub settings of `droosma/tatl`.
Method: I read the code, ran read-only commands in the guest and on the host, and made read-only `gh api` calls. I changed nothing. I printed no secret value and opened no meeting content.
Attacker goal: read the owner's audio, transcripts, outputs, attendee names, the Azure Speech key and the Claude token.

"Confirmed" means I read the full path in the code or saw it in a live check. "Plausible" means one link depends on something I could not test (for example an exploit in ffmpeg).
Paths are relative to the repository root on `origin/main`.

## 1. Summary

| Severity | Count |
|----------|-------|
| Critical | 0 |
| High | 1 |
| Medium | 4 |
| Low | 11 |
| Info | 4 |

**Can an anonymous internet attacker read the owner's data today: no.**
Why: every `/api/*` route, the tus endpoint and the WebSocket answer 401 without a cookie (live check). The cookie needs the Data Protection key ring. The allow-list has one entry on the numeric GitHub id. The guest accepts inbound traffic only from the proxy address. I found no auth bypass, no IDOR, no path traversal and no XSS sink.

The realistic paths to the data do not go through the web app. They go through (1) the agent factory and its auto-merge and auto-deploy chain, (2) a hostile media file that the owner uploads, and (3) images that agents publish on the public repository.

## 2. Attack paths

### H1. Text in a GitHub issue reaches production and the owner's machine with no human gate

- Severity: high. Confidence: confirmed for each link, plausible for the entry.
- Steps:
  1. The attacker gets text into the body of a `type:task` issue. Today only a collaborator can open an issue, so the text must arrive through the owner: a pasted bug report, a copied web page, a plan file, or a compromised owner account.
  2. The factory worker runs that text with `claude --dangerously-skip-permissions` on the owner's machine.
  3. The shepherd merges the pull request when the `build` check is green. No review step runs.
  4. The Chief of Staff tags, pushes and deploys without asking (source: the project memory notes; I did not read session logs).
  5. The release tarball's install scripts and `efbundle` run as root in guest 9201.
- Evidence:
  - `factory.toml:44` (`--dangerously-skip-permissions`), `factory.toml:72` (`[verify.review] enabled = false`), `factory.toml:92` (`approval = "bypass_when_green"`).
  - `.factory/prompts/implement.md:24`, `.factory/prompts/fix.md:24` (`{issue.body}`).
  - Factory source on this machine: `~/vibecode/xms-factory/crates/factory-domain/src/domain/pr_lifecycle.rs:213` (`Ready` plus `BypassWhenGreen` gives `Merge`). No author check exists: `grep author_association crates/` has no hit. The label is the only gate (`crates/factory-domain/src/domain/issue.rs:172`).
  - The worker's machine holds `~/.config/gh/hosts.yml` (scopes `repo`, `workflow`), `~/.claude/.credentials.json` and the `pve-dev` SSH config (existence checked, values not read).
  - `gh api repos/droosma/tatl/branches/main/protection`: one required check (`build`), no required review, `enforce_admins` false.
- Mitigations that exist today:
  - `gh api repos/droosma/tatl/interaction-limits` returns `collaborators_only`, expiry `2027-06-05`. Strangers cannot open issues, comment or open pull requests until then.
  - `factory.toml:26` sets `unlabeled_is_task = false`.
  - The owner is the only collaborator. All 206 issues and 174 pull requests have the owner as author.
- Impact: all meeting data, both secrets, the `gh` token, and root on the Proxmox host through SSH. A host change has no undo.
- Fix:
  - Set `approval = "required"`, or turn `[verify.review]` on.
  - Run workers in a sandbox with no SSH key and with a token scoped to this repository.
  - Add an author check, or renew the interaction limit before 2027-06-05.
  - Keep one human step before a deploy.

### M1. A hostile media file gives code execution in the worker, and the worker can read every secret and send it out

- Severity: medium. Confidence: plausible (I ran no exploit; each condition after the exploit is confirmed).
- Steps:
  1. The attacker sends the owner a media file ("the recording of our call"). The owner uploads it, or shares it from the phone.
  2. ffmpeg parses it. The `mov` and `matroska` demuxers and the audio decoders are reachable.
  3. With code execution as `tatl-worker`, the attacker reads `/etc/tatl/worker.env` and `/etc/tatl/dp.pfx`. Both hold what is needed to decrypt the key ring.
  4. The attacker decrypts the Speech key and the Claude token, forges a login cookie, and reads the data root.
  5. The attacker sends the data to any public host. Outbound traffic to public addresses is open.
- Evidence:
  - `src/Tatl.Pipeline/ConvertStep.cs:80` and `:117`: the format whitelist is in place. No `-vn -sn -dn` and no `-t`.
  - Live: `/etc/tatl/dp.pfx` is `root:tatl-data 0640`. Both env files hold `DataProtection__CertificatePassword` and `ConnectionStrings__Tatl` (key names only).
  - Live: role `tatl_app` has SELECT, INSERT, UPDATE and DELETE on `data_protection_keys`, `claude_connections` and `speech_connections`.
  - Live: `nft list ruleset` shows output policy accept with rejects only for private ranges (`deploy/proxmox/install/tatl-install.sh:310-318`).
  - Live: `apk list -u | wc -l` gives 10 pending upgrades. See M2.
- What limits it: the worker has `CapEff: 0` and seccomp. The guest is unprivileged with no nesting. The worker cannot reach the Proxmox host or the LAN (live check: connects to `10.0.0.54:22` and `:8006` were blocked).
- Impact: all tenants' data and secrets.
- Fix:
  - Add `-vn -sn -dn -t <max>` and `-loglevel error -hide_banner` to both ffmpeg calls.
  - Give the worker its own database role and a second key ring for tenant secrets, so it cannot forge cookies (old L4).
  - Limit DNS to the resolver. Consider an egress allow-list for the worker (Azure Speech and Anthropic hosts) through a proxy.
  - Fix M2.

### M2. The nightly OS upgrade has never run, so ffmpeg, .NET and busybox do not get fixes

- Severity: medium. Confidence: confirmed that it never ran. The cause is an assumption.
- Steps: the attacker waits for a public ffmpeg or .NET fix, then uses M1 or a request to the web host.
- Evidence:
  - `pct exec 9201 -- grep -c "periodic/daily" /var/log/messages` gives 0. The log starts on Dec 4.
  - `/var/log/tatl` has no `os-upgrade.log` and no rotated log. `apk list -u | wc -l` gives 10.
  - `deploy/proxmox/install/tatl-install.sh:346-354` installs the jobs. The crontab runs them at 02:00.
- Cause (assumption): the guest is not up at 02:00. Uptime was 6h15m, and BusyBox crond does not run missed jobs.
- Impact: the window between a public fix and the patch has no end.
- Fix: run the jobs at service start or each hour with a "done today" stamp file. Show "last os-upgrade" and "last backup" in `tatl-status`.

### M3. Agents publish screenshots on the public repository with no check for private data

- Severity: medium. Confidence: plausible (I did not open the images).
- Steps: a worker takes a proof screenshot of a page that shows real meeting data, or a prompt-injected worker commits a secret. Auto-merge publishes it. The attacker reads the public repository or its history.
- Evidence:
  - 222 PNG and GIF files on main under `docs/proof/`, `docs/pr-proof/`, `.github/proof/`, `proof/345/` and `site/assets/`.
  - `gh api repos/droosma/tatl`, field `security_and_analysis`: secret scanning and push protection are `disabled`.
- Files the owner must check by eye: `docs/pr-proof/236/done-named-transcript.png`, `docs/proof/92/awaiting-answers.png`, `docs/pr-proof/235/speakers-*.png`, `docs/pr-proof/353/attendees-rename-merge-390-dark.png`, `docs/pr-proof/370/slide-excerpt-2-of-5.png`, and `site/assets/*.png` (live on GitHub Pages).
- Impact: meeting titles, attendee names or transcript lines become public and stay in git history.
- Fix: turn on secret scanning and push protection (free for a public repository). Check the listed images once. Tell workers in the prompt to take proof screenshots only with fixture data.

### M4. No backup of the meeting data exists

- Severity: medium (availability, not confidentiality). Confidence: confirmed.
- Evidence:
  - `pvesh get /cluster/backup --output-format json` returns `[]`. `ls /var/lib/vz/dump | grep -c 9201` gives 0.
  - `/var/backups` does not exist in the guest (the nightly job never ran, see M2).
  - `deploy/proxmox/ct/tatl.sh:193-205`: the vzdump job is optional, default no.
- Impact: a disk fault or a destructive attacker removes all audio, transcripts, the key ring and `dp.pfx`.
- Warning for the fix: the default storage `local` is a plain directory. One archive would hold the database, `dp.pfx` and its password. A person who reads that archive reads every Speech key, Claude token and cookie key.
- Fix: create the job on encrypted storage (for example PBS with client-side encryption). Keep `dp.pfx` out of the archive that holds the dump.

### L1. A full copy of the web env file is left in the guest

- Confidence: confirmed (key names only, values not read).
- Evidence: `/etc/tatl/tatl.env.bak-proxy` is `root:tatl 0640`. It has the same key names as `tatl.env`, including the GitHub client secret, the database password and the PFX password. The installer does not manage it. `/root/tatl-web.initd.bak` also exists.
- Impact: a second copy of the secrets that no rotation updates. The `tatl` user can read it.
- Fix: delete both `.bak` files.

### L2. Outbound traffic from the guest to the public internet is open, and DNS is open to any address

- Confidence: confirmed by the ruleset.
- Evidence: `deploy/proxmox/install/tatl-install.sh:313` (port 53 tcp and udp to any address, LAN included), `:316-317` (rejects only private ranges).
- Impact: the firewall protects the LAN and the host. It does not stop exfiltration (see M1).
- Fix: limit DNS to the resolver address. See M1 for the worker egress.

### L3. The guest's own nftables is the only network fence

- Confidence: confirmed for the config.
- Evidence: `grep -c firewall=1 /etc/pve/lxc/9201.conf` gives 0. `/cluster/firewall/options` is empty.
- Impact: root in the guest can flush the rules and then reach the host on 22 and 8006 and every LAN host. Root needs a privilege escalation first.
- Fix: turn on the Proxmox firewall for `net0`: in from the proxy to port 8080 only, out to the LAN only for DNS. This is a host-level change. The owner must do it.

### L4. A release has a checksum but no proof of origin (old L6, open)

- Confidence: confirmed.
- Steps: a person with the `gh` token (or a compromised worker session) replaces a release asset and its `.sha256`, or moves a tag. The installer accepts it and runs it as root in the guest.
- Evidence: `deploy/proxmox/ct/tatl.sh:76-79`, `deploy/proxmox/install/tatl.sh:51-55`. `release.yml` has no attestation step, and `release.yml:6` and `deploy/proxmox/README.md:152` still say the repository is private. `gh api repos/droosma/tatl/immutable-releases` returns `enabled: false`. `rulesets` returns `[]`.
- Fix: add `actions/attest-build-provenance`. Run `gh attestation verify` before the tarball goes to the host. Turn on immutable releases. Add a tag ruleset for `v*`.

### L5. Branch protection on `main` is thin

- Confidence: confirmed.
- Evidence: `gh api repos/droosma/tatl/branches/main/protection`: only the `build` check, `enforce_admins` false, no signatures.
- Impact: the `repo`-scope token on the worker machine can push to `main` directly.
- Fix: enforce for admins, require a pull request, add `shellcheck (deploy)` as a required check.

### L6. No storage quota per tenant, and no limit on the decoded WAV of a single file (old L2, open)

- Confidence: confirmed in the code.
- Evidence: `src/Tatl.Host/TatlUploads.cs:25`, `:39-43` (1 GiB per upload, no limit on the number). `src/Tatl.Pipeline/ConvertStep.cs:117` has no `-t` or `-fs`. Only a joined recording is checked, after ffmpeg wrote the file (`:140-141`).
- Impact: an allow-listed user (or a hostile file from M1 that decodes to many hours) fills the disk. Postgres is on the same disk.
- Fix: add `-t` to the ffmpeg arguments. Limit open uploads and total bytes per tenant in `OnBeforeCreateAsync`.

### L7. ffmpeg error output goes to the worker log and to the failure detail

- Confidence: confirmed (masked line shapes in the live log).
- Evidence: `src/Tatl.Pipeline/ConvertStep.cs:135-136` puts the last 500 characters of stderr in the exception. `src/Tatl.Core/Pipeline/Pipeline.cs:162` logs the exception. The live `worker.log` shows ffmpeg metadata lines and the full path with the numeric GitHub id.
- Impact: media metadata tags (a title or an author) land in a log file, and in the OTLP export when it is on.
- Fix: run ffmpeg with `-loglevel error -hide_banner`.

### L8. Anonymous requests have no rate limit, and `/health` runs a database query for each call

- Confidence: confirmed in the code. I ran no load test.
- Evidence: `src/Tatl.Host/Program.cs:53-58` (no auth, one query per call). No rate limiter is registered in `Program.cs`. Only the client telemetry endpoint has a limit (`src/Tatl.Host/TatlTelemetryClient.cs:16`).
- Impact: availability only. `/health` returns only `status`, `db` and `worker` (live check). An attacker learns if the worker is down.
- Fix: cache the health result for some seconds. Add a rate limit in the proxy or with `AddRateLimiter` for `/.auth/login/*` and `/health`.

### L9. A stolen login cookie works for up to 90 days and cannot be revoked alone

- Confidence: confirmed in the code.
- Evidence: `src/Tatl.Host/TatlAuth.cs:18` (90 days), `:52` (sliding). No server-side session store exists. Sign-out removes only the browser's copy.
- Impact: an attacker with a copy of the cookie (malware on the phone, a device backup) keeps access. The only cure is to remove the user from the allow-list or to rotate the key ring.
- Fix: add a per-user "sessions valid after" time stamp that `OnValidatePrincipal` checks, with a "sign out everywhere" button.

### L10. Two items remain in `claude-live.yml` (old M2, mostly fixed)

- Confidence: confirmed.
- Evidence: `.github/workflows/claude-live.yml:8` says the owner limits the environment to `main`, but the environment does not exist (404), so the first run creates it with no branch rule. `:18` runs `npm install -g` with install scripts.
- Impact: none today. The repository has no Actions secrets and the workflow has 0 runs.
- Fix: create the environment with a `main`-only rule and a required reviewer before you add the secret. Use `--ignore-scripts`.

### L11. Dependabot alerts are off and NuGet has no lock file

- Confidence: confirmed.
- Evidence: `dependabot_security_updates` is `disabled`. No `packages.lock.json` exists.
- Fix: turn on Dependabot alerts. Optionally set `RestorePackagesWithLockFile`.

### Info

- **I1. The CSP has no `form-action` and no `base-uri`.** `src/Tatl.Host/TatlEdge.cs:55`. These two do not fall back to `default-src`. I found no injection sink, so this is hardening only. Fix: add `form-action 'self'; base-uri 'none'`.
- **I2. The output type text is a process argument.** `src/Tatl.Pipeline/ClaudeCall.cs:14-16` passes the system prompt (base text plus the tenant's type instructions) on the command line. Each local user in the guest can read it in `ps`. The transcript and the token are not in the arguments (stdin and environment). Live: no secret pattern was in any `/proc/*/cmdline`.
- **I3. OTLP is off on the live host. If it is turned on:** the installer accepts an `http://` endpoint (`deploy/proxmox/install/tatl-install.sh:104`), so logs and the headers secret would cross the LAN in clear text. The export would carry recording ids, step names, SQL text without parameter values (the host logs each EF command: 10072 of 51942 lines in `web.log`), ffmpeg error text (L7), and client error messages (`src/Tatl.Host/TatlTelemetryClient.cs:58`, up to 300 characters from the browser). It would not carry transcript text, titles, attendee names or tokens: I found no log call and no span tag with them. URL query strings are redacted by default in the instrumentation version in use (1.21.0; assumption from the package's documented default, not tested live). Fix: require `https://`, and set `Microsoft.EntityFrameworkCore.Database.Command` to Warning in the host as the worker does.
- **I4. A request with no `Origin` header passes the CSRF check and the WebSocket check.** `src/Tatl.Host/TatlEdge.cs:65`, `src/Tatl.Host/TatlLive.cs:172-175`. Browsers always send `Origin` on a cross-origin POST and on a WebSocket handshake, and the cookie is `SameSite=Lax`, so I found no attack. A stricter rule (require `Origin` or `Sec-Fetch-Site: same-origin` when a cookie is present) costs little.

## 3. Status of the 2026-12-05 findings

| Id | Finding | Status on `81f8550` | Evidence |
|----|---------|---------------------|----------|
| H1 | Factory runs issue text, auto-merge | Open, entry narrowed | `factory.toml:44`, `:72`, `:92`. New: interaction limit `collaborators_only` until 2027-06-05, `unlabeled_is_task = false`. See H1. |
| M1 | ffmpeg accepts every format | Mostly fixed | `-format_whitelist` at `src/Tatl.Pipeline/ConvertStep.cs:80`, `:117`, `:155`. Not done: `-vn -sn -dn` and `-t`. See M1 and L6. |
| M2 | claude-live token scope, unpinned actions | Fixed in the file | Secret on the test step only (`claude-live.yml:19-20`), SHA pins (`:13`, `:14`, `:24`). Two leftovers: L10. |
| L1 | Foreign site fills the outbox through `/share` | Fixed | `web/sw.js:117` with `web/lib/share-origin.js:3` refuses `cross-site` and `same-site` posts. A request with no `Sec-Fetch-Site` header still passes (older browsers). |
| L2 | No quota, no WAV limit | Open | See L6. A joined recording now has a limit (`ConvertStep.cs:84-85`, `:140-141`). |
| L3 | ffmpeg inherits the worker environment | Fixed | `src/Tatl.Pipeline/ConvertStep.cs:48-49` clears it and passes `PATH` only. |
| L4 | Web and worker share certificate and database role | Open | Live: `dp.pfx` is `root:tatl-data 0640`, one role `tatl_app`. See M1. |
| L5 | `ci.yml` permissions and pins | Fixed | `.github/workflows/ci.yml:6-7`, SHA pins at `:12`, `:13`, `:16`. Repository default token is `read`. |
| L6 | No release provenance | Open | See L4. |
| L7 | Cookie has no `__Host-` prefix | Fixed | `src/Tatl.Host/TatlAuth.cs:46`. |

## 4. Checked and found safe

- **Auth:** every `/api/*` route, tus, `upload-result`, `/api/live`, label rename and delete, corrections, parts and client telemetry have the `Allowed` policy. Live: all give 401 with an empty body and no cookie.
- **Allow-list:** exact match on `github:<numeric id>` (`src/Tatl.Core/AllowList.cs:53`). Live: one entry. It is read again on each request and each second on a socket.
- **OAuth:** the library handles state. The correlation cookie is `secure; httponly`. The redirect target must be a local path (`TatlAuth.cs:146-161`; live: other values give 400). No account linking exists. The GitHub token is not stored.
- **Fake login:** compiled only in Debug, refused at start in Release. Live: the parameters have no effect.
- **Tenant isolation:** each repository query and each raw SQL statement filters on `(provider, userId)` from the cookie, also in the new label, parts and corrections code. `SetState` has no tenant filter, but each caller reads the recording with the tenant first.
- **Artifact download:** a fixed list of names (`TatlRecordings.cs:34-42`), then `DiskArtifactStore.Segment`. Attachment with `nosniff`. Live: traversal paths give 404.
- **tus:** the creator owns the upload, another tenant gets 404, concatenation is off, the file id is checked before the file system. A part upload checks the recording's tenant and state.
- **CSRF and CORS:** state-changing methods with a foreign `Origin` get 403 (live). No CORS policy is registered. The cookie is `__Host-`, `HttpOnly`, `Secure`, `SameSite=Lax`.
- **Host header and proxy headers:** live: a wrong Host gives 400, and `X-Forwarded-*` from loopback is ignored. Only the proxy address is trusted.
- **XSS:** `web/` has no `innerHTML`, `eval`, inline script or Markdown-to-HTML code. Titles, names, transcript lines and Claude output go through `textContent`. The output is downloaded or copied, never rendered.
- **Prompt injection:** the Claude CLI runs with `--tools ""` (live: the installed 2.1.332 documents `""` as "none"), no settings, no MCP, a cleared environment, a temp `HOME` and only the tenant's own token. Model output lands only in the same tenant's artifacts. Speaker names are limited to the recording's attendees.
- **Command injection:** ffmpeg and the CLI get argument lists with no shell. The model name is checked by a regex. The transcript goes on stdin.
- **SSRF:** the Speech endpoint must be `https` on an Azure Speech host with no path or port.
- **Secrets at rest:** live: the Speech key and Claude token rows are in Data Protection format. Both key ring rows are encrypted with the certificate. The API returns only the last 4 characters.
- **Secrets in files and processes:** `tatl.env` `root:tatl 0640`, `worker.env` `root:tatl-worker 0640`, `migrate.env` `root:root 0600`. The worker cannot read the GitHub client secret. No secret in any process argument. `/proc/<pid>/environ` is owner-only.
- **Logs:** 0 hits for `sk-ant-`, `Bearer `, `Ocp-Apim`, `Password=`, `CfDJ8`, `client_secret`, `access_token` and `code=` in `web.log`, `worker.log` and `/var/log/messages`. No request logging.
- **Error pages and `/health`:** 404 and 500 bodies are empty. `/health` returns three state words.
- **Guest:** unprivileged, `nesting=0`, no mount points, tag `tatl`. Listeners: `0.0.0.0:8080` and Postgres on loopback. No SSH server. Inbound policy drop, only the proxy address to 8080.
- **Reach from the guest:** connects to the Proxmox host on 22 and 8006 were blocked, as root and as `tatl-worker`.
- **Services:** `tatl-web` runs as `tatl`, `tatl-worker` as `tatl-worker`, `umask 007`. Installed scripts match `origin/main` by SHA-256. Release 0.1.17.
- **Postgres:** localhost only, scram-sha-256, `tatl_app` has no DDL and is no superuser.
- **Data root:** `2770 tatl:tatl-data`, 45 files `0660`, 3 recordings, 1 tenant, fixed artifact names.
- **Workflows:** no `pull_request_target`, no `workflow_run`, no script injection. Fork pull requests need approval and get no secrets. No Actions secrets exist. `release.yml` and `pages.yml` have minimal permissions and SHA pins.
- **Dependencies:** `npm audit` gives 0 (all npm packages are dev-only and do not ship). `dotnet list package --vulnerable --include-transitive` gives none.
- **Repository history:** no real key, token, PFX, env file or audio file. The two `sk-ant-` hits are one test placeholder.

## 5. What I could not check

- **The Nginx Proxy Manager.** It is not on this host. I did not check TLS, HSTS, its header handling, its WebSocket setting, its cache setting or its own exposure. The app relies on it to overwrite `X-Forwarded-*`.
- **The public address.** The rules forbid a probe.
- **An authenticated session.** I had no login cookie, so I did not see the `__Host-` cookie, HSTS or a second tenant's 404 live. Those rest on the code and the tests.
- **A real exploit of ffmpeg or the Claude CLI.** M1 is a chain of confirmed conditions behind an untested first step.
- **Whether the CLI obeys `--tools ""` under prompt injection.** I read the help text. I did not run a hostile transcript.
- **The content of the 222 proof images** (M3). The rules keep meeting content closed.
- **OTLP export content.** Telemetry is off on the live host. I3 rests on the code.
- **The release tarball on the host against the GitHub asset and the CI build.**
- **Disk encryption on the host.** Assumption: none (storage type `lvmthin`).
- **Advisories for the installed ffmpeg 8.0.1-r1, .NET 10.0.13 and Postgres 18.7.** Not looked up.
- **The vendored `web/vendor/tus.min.js` against the npm release.** The CDN copies differ from each other, so a hash comparison proves nothing.
- **The GitHub account security of the owner** (2FA, other tokens, OAuth apps) and the factory's "light review" path (off in the config).
