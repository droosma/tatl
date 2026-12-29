# Tatl on Proxmox (self-hosted target)

One line pasted in the shell of a Proxmox VE host installs Tatl in a new unprivileged Alpine LXC.
The line only installs. To update Tatl, use **Update now** in the app or run `update` inside the container (see
Update and rollback):

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/droosma/tatl/main/deploy/proxmox/ct/tatl.sh)"
```

Two architectures are supported. Each release holds one file for each, and the host script picks it by `uname -m`:

| Host (`uname -m`) | Release file | Alpine of the container (`var_version`) |
|---|---|---|
| `x86_64` | `tatl-<version>-linux-musl-x64.tar.gz` | 3.23 |
| `aarch64` | `tatl-<version>-linux-musl-arm64.tar.gz` | 3.24 (Proxmox offers no 3.23 template for arm64) |

Another architecture stops at once. A release without a file for the machine, and a `--tarball` of the other
architecture, stop before anything is created.

The repository is public, so the host gets the newest release itself with `curl`: no PC, no `gh`,
no `scp`. The script checks the checksum and the build provenance of the release, then installs it
in the LXC. With a terminal it asks four questions (container id, storage, network, backup job), Enter takes
the default, a bad answer is asked again with the reason, and it shows a summary and asks `Continue? [y/N]`
before it changes anything. The rest is set up in the browser: the install ends with a link for your home
network (see Setup in the browser). An environment variable with the same name skips its question, but its value
is checked too. Without a terminal the script needs `--yes` and `var_ctid`, else it stops and names what is
missing. `--dry-run` prints every `pveam`, `pct` and `pvesh` command and runs none. Flags go
after `--`: the update line above already has it, the install line does not, so its dry-run form is:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/droosma/tatl/main/deploy/proxmox/ct/tatl.sh)" -- --dry-run
```

Without the `--`, bash assigns `--dry-run` to `$0`, the script gets no arguments and starts a real
guided install. Prefix a line with `var_ctid=9201` to name the container, or with more `var_*` and
`TATL_*` variables to skip their questions (see Defaults and overrides).

## What to have ready

- A name, for example `tatl.example.com`, that points to your proxy.
- A proxy (for example nginx, see nginx and Cloudflare) with a certificate for that name. It needs a private IPv4
  address (`10.x`, `172.16.x` to `172.31.x` or `192.168.x`): the firewall of the container lets no other address in.
- A GitHub account.
- A computer or phone on your home network, to open the link.

## Setup in the browser

At the end the script prints a link such as `http://192.168.1.50:8080/setup#key=...`. Open it on your home
network. The key works for 24 hours. With DHCP the script waits at most 60 seconds for the address of the
container. The proxy needs a stable address: give the container a fixed address or a DHCP reservation.

The page is `http`, not encrypted, and you type the GitHub client secret in it. Use it only on a home network that
you trust. It has four steps:

1. **Your address:** the public address, for example `https://tatl.example.com` (https, a name, no port and no
   path), and the IP address of your proxy. Tatl refuses the address of the computer that you use.
2. **GitHub:** open the link to make a new OAuth app, copy the home address and the callback address
   (`https://<host>/signin-github`) into it, then enter its client id and a new client secret. Tatl asks GitHub if
   they are right.
3. **Does it arrive?** The browser calls the public address, and Tatl checks that the call comes from your proxy,
   with https and with the right name. When it does not, the page says why and shows an nginx example.
4. **Sign in:** Tatl starts again to use the values, then you sign in with GitHub. That person becomes the admin.
   The link to the sign-in works once, for 10 minutes.

Then the key is dead, `/setup` is a 404, Tatl refuses direct visits and the page goes to Settings, Connections.

A closed page goes on at the right step: open the link again. After five wrong keys from one address, that address
must wait 1 minute, then 2, and so on up to 1 hour.

### A new link, or a change later

```bash
pct exec <ctid> -- /usr/local/bin/tatl-setup
```

`tatl-setup` makes a new key and prints the link. The old key stops working. On a Tatl that is set up it asks
first; without a terminal it needs `--reopen`:

```bash
pct exec <ctid> -- /usr/local/bin/tatl-setup --reopen
```

Use it to change the address, the proxy or GitHub: press **Change** at the step. Until you sign in again at the
end, the public address does not work, only visits from your home network do. The person who signs in becomes an
admin. Other people, recordings and settings stay.

`tatl-setup` refuses an install that has its values in `/etc/tatl/tatl.env` (see Change the config).

At step 1 give the IPv4 address of the proxy. Tatl listens on IPv4 only, and the firewall lets in only
`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` and the container itself (`127.0.0.0/8`). The step refuses
other addresses. It stores `::ffff:192.168.1.5` as `192.168.1.5`.

The release must have the setup in the browser. An older release (also with `--version` or `--tarball`) stops the
script before anything is created: give a newer release, or the variables below.

## Install without a browser

Give all five variables to set the values during the install:

| Variable | Meaning |
|---|---|
| `TATL_HOSTNAME` | Public host name, for example `tatl.example.com` |
| `TATL_NGINX_IP` | nginx IPv4 address. The firewall in the LXC lets only this address in, and the app trusts forwarded headers only from it |
| `TATL_GH_CLIENT_ID`, `TATL_GH_CLIENT_SECRET` | GitHub OAuth app with the callback URL `https://<host name>/signin-github` |
| `TATL_ALLOWED_USERS` | Immutable ids for a user table without people, `github:<numeric id>`, comma-separated: the first entry becomes admin. Find the numeric id at `https://api.github.com/users/<name>`. Access requests do not count. Once the table has a person with or without access, the value has no effect |

Some of them without the others stop the script, and it names what is missing. The script hands the values to the
installer in an answers file (see Questions). Such an install has no setup in the browser, keeps its values in
`/etc/tatl/tatl.env`, and its firewall lets only the nginx address in:

```bash
var_ctid=9201 TATL_HOSTNAME=tatl.example.com TATL_NGINX_IP=192.168.1.5 \
  TATL_GH_CLIENT_ID=<client id> TATL_GH_CLIENT_SECRET=<client secret> TATL_ALLOWED_USERS=github:<numeric id> \
  bash -c "$(curl -fsSL https://raw.githubusercontent.com/droosma/tatl/main/deploy/proxmox/ct/tatl.sh)" -- --yes
```

A Claude token is not needed for the install. Save it in Settings after the install. Create one on a
machine where you are logged in to Claude with `claude setup-token`; it is valid for **1 year**, so
note the expiry date.

## What the script changes on the host

- It creates one LXC, or updates a container that holds Tatl (`/opt/tatl/current`). It installs no
  package on the host and changes no host network, firewall or storage configuration.
- Nothing changes before `Continue?` on a terminal. The one exception is a temporary folder that
  the script removes.
- When the backup question is answered yes, it creates a daily vzdump job for the container
  (`pvesh`, keep 7 daily and 4 weekly). The archives hold secrets and copy the whole container
  disk, the recordings in `/var/lib/tatl/data` included: on a small storage those archives can fill
  the disk. The job needs a storage with room, which is why `var_backup_storage` has no default.
- To remove the container: `pct stop <ctid> && pct destroy <ctid>`. Remove the backup job too:
  Datacenter > Backup, or `pvesh delete /cluster/backup/<job-id>`.
- The host needs only `bash`, coreutils, `tar`, `curl`, `pct`, `pveam`, `pvesh` and `pvesm`. Both
  the download route and the offline `--tarball` route need an x86_64 or aarch64 host.

| File | Runs on | Does |
|---|---|---|
| `ct/tatl.sh` | Proxmox host | Checks the release, guides the config (questions, summary, `Continue? [y/N]`), creates the LXC (`pveam`, `pct`), runs the installer in it, offers a backup job (`pvesh`). On a terminal it first names the Tatl containers that exist and asks: cancel (the default) or install a second one. It never changes a container that exists |
| `install/tatl-install.sh` | the LXC | Checks the release, then packages, PostgreSQL, config files, firewall, first release. Idempotent |
| `install/tatl.sh` | the LXC | `tatl-setup`, `update` (`tatl-update`), `requests`, `tatl-rollback`, `tatl-backup`, `tatl-wait-quiet`, `tatl-os-upgrade`, `tatl-status` and the release checks |
| `install/tatl-web.initd`, `install/tatl-worker.initd` | the LXC | OpenRC services `tatl-web` and `tatl-worker` |
| `install/tatl-requests.initd` | the LXC | OpenRC service `tatl-requests`: runs `update` when the web host asks for it |

## Install

The host gets the newest release itself. Pipe the script from GitHub, no PC involved:

```bash
var_ctid=9201 bash -c "$(curl -fsSL https://raw.githubusercontent.com/droosma/tatl/main/deploy/proxmox/ct/tatl.sh)" --
var_ctid=9201 bash -c "$(curl -fsSL https://raw.githubusercontent.com/droosma/tatl/main/deploy/proxmox/ct/tatl.sh)" -- --dry-run   # print the commands only
var_ctid=9201 bash -c "$(curl -fsSL https://raw.githubusercontent.com/droosma/tatl/main/deploy/proxmox/ct/tatl.sh)" -- --version v0.2.3   # a specific release
```

With a terminal the script asks the questions and shows a summary before it changes anything. For an unattended
install without a terminal, give `--yes` and `var_ctid`; it ends with the setup link:

```bash
var_ctid=9201 bash -c "$(curl -fsSL https://raw.githubusercontent.com/droosma/tatl/main/deploy/proxmox/ct/tatl.sh)" -- --yes
```

The script does these steps:

1. It gets the release: it downloads the tarball, its `.sha256` and its `.sigstore.json` of the newest release (or of `--version <tag>`) into its temporary folder.
2. It checks `<tarball>.sha256` on the host. A wrong checksum stops the script before anything is created. It requires `<tarball>.sigstore.json` next to the tarball: `--skip-provenance` is the only way past it. Releases up to v0.2.2 carry no bundle: with `--skip-provenance` the download goes on without it (their install script has no check to skip, so the host runs it without the flag); an older release also installs from a local tarball with `--skip-provenance` (see Offline install and update).
3. With a terminal it asks the questions (see Questions below); an environment variable skips its question, but its value is checked too. It refuses a `var_ctid` that is in use (container or VM). Without a terminal it needs `--yes` and `var_ctid`.
4. It shows a summary and asks `Continue? [y/N]`. Before a yes, no `pveam`, `pct` or `pvesh` command changes anything. Answering `n` ends the script without a change.
5. It creates and starts the LXC, tagged `tatl`.
6. It pushes the tarball, its `.sha256` and its `.sigstore.json`, the two install scripts and the answers file. With a download the scripts come from `raw.githubusercontent.com` at the same tag, not from the tarball that they check; with `--tarball` they come out of the tarball. The container checks the tarball again.
7. It runs the installer and shows `tatl-status`.
8. It creates the vzdump job when you answered yes; the storage comes from the backup storages, without a default.

At the end the script prints the setup link. With the five variables it prints the container address, the proxy
target and the GitHub callback URL instead. When the install fails, it prints how to look inside and how to remove that one container (`pct stop <ctid> && pct destroy <ctid>`).
`--dry-run` prints every `pveam`, `pct` and `pvesh` command and runs none.

For an install from a local tarball (an offline install, no download), see Offline install and update below.

### Defaults and overrides

Set an environment variable before the command, for example `var_ram=4096 var_net=192.168.1.50/24 var_gateway=192.168.1.1 var_ctid=9201 bash ...`.

| Variable | Default | Meaning |
|---|---|---|
| `var_ctid` | the next free id when the script asks | Container id. An id in use (container or VM) is refused. Required without a terminal |
| `var_cpu` | `2` | CPU cores |
| `var_ram` | `2048` | Memory in MB |
| `var_swap` | `1024` | Swap in MB |
| `var_disk` | `32` | Root disk in GB |
| `var_version` | `3.23` on x86_64, `3.24` on aarch64 | Alpine version. If no template of the host architecture exists, the newest Alpine template of that architecture is used |
| `var_unprivileged` | `1` | Unprivileged container. Nesting is always off |
| `var_hostname` | `tatl` | Container host name |
| `var_tags` | `tatl` | Tag of the guest |
| `var_storage` | `local-lvm` when it is in the list, else the storage with the most free space | Storage for the root disk, chosen from the active storages with at least `var_disk` GiB free |
| `var_template_storage` | `local` | Storage for the template |
| `var_bridge` | `vmbr0` | Network bridge |
| `var_net` | `dhcp` | `dhcp` or a static address such as `192.168.1.50/24`. Use a static address or a DHCP reservation: nginx needs a fixed target |
| `var_gateway` | empty | Gateway for a static address; required for a static `var_net` |
| `var_backup` | `no` | `yes` or `no`: a daily vzdump job for the container |
| `var_backup_storage` | none, required for `var_backup=yes` | Storage for the vzdump job. No default, because up to 11 archives can fill the system disk |
| `var_backup_schedule` | `03:00` | Schedule of the vzdump job |

### RAM

The default is 2048 MB. The worker runs ffmpeg and Claude Code next to PostgreSQL and the web host, and a recording of a few hours fits in this size.
If the worker is killed for lack of memory (see `/var/log/tatl/worker.log`), raise it: set `var_ram` before the install,
or on a running container `pct set <ctid> -memory 4096`. The change takes effect after `pct reboot <ctid>`.

### Questions

With a terminal the script asks these four questions, in this order. Enter takes the default; a bad answer is asked
again with the reason; an environment variable with the same name skips the question, but its value is checked too.

| Variable | Question |
|---|---|
| `var_ctid` | Container id. Default: the next free id from `pvesh get /cluster/nextid`. An id in use (container or VM) is refused |
| `var_storage` | Storage for the root disk: a numbered list of the active storages with at least `var_disk` GiB free. Default: `local-lvm` when it is in the list, else the one with the most free space |
| `var_net`, `var_gateway` | `dhcp` (default) or an address such as `192.168.1.50/24`, then the gateway for a static address |
| `var_backup` | Create a daily vzdump backup job? Default no. On yes, the storage comes from a numbered list of the backup storages, without a default |

The port is 8080; `TATL_PORT` changes it.

Telemetry is not a question. `var_otel_endpoint` (or `TATL_OTLP_ENDPOINT`) still sets the endpoint, for example
`http://192.168.1.60:4318`; empty: telemetry off. `TATL_OTLP_HEADERS` sets the secret headers, for example
`Authorization=Bearer ...`. `TATL_CLAUDE_VERSION` optionally pins the `claude-code` apk version; the default is the
newest in the stable channel.

The answers go into the container in a file with mode 0600, by `pct push`. They are never a command argument. The installer reads the file and deletes it.

## Offline install (`--tarball`)

An offline install copies a release tarball to the host, so the host skips the release download. It
still needs network access: the host downloads the Alpine template with `pveam`, and the container
pulls the `apk` packages, the Claude Code apk repository and the pinned `cosign` binary. Get the
release files on a PC, then copy them to the host. The commands show the x86_64 files; for an aarch64 host take
`linux-musl-arm64` in every file name:

```bash
gh release download v0.2.3 --repo droosma/tatl --pattern 'tatl-0.2.3-linux-musl-x64.tar.gz*'
scp tatl-0.2.3-linux-musl-x64.tar.gz* root@<proxmox host>:/root/
```

You need the tarball and its `.sha256`; releases from v0.2.3 on also carry the `.sigstore.json`.
Releases up to v0.2.2 carry no `.sigstore.json`: add `--skip-provenance` to the commands below for
those (the host script then allows the missing bundle, and the container skips only its build
provenance check; an install script from before the check does not know the flag, and the host
script runs it without it). With `--tarball` the host script takes the two install scripts out of the
tarball.

The host script itself must sit on the host. Take it out of the same tarball and copy it too:

```bash
tar -xzf tatl-0.2.3-linux-musl-x64.tar.gz deploy/proxmox/ct/tatl.sh
scp deploy/proxmox/ct/tatl.sh root@<proxmox host>:/root/
```

On the host, install or print the commands only:

```bash
var_ctid=9201 bash tatl.sh --tarball /root/tatl-0.2.3-linux-musl-x64.tar.gz                  # install
var_ctid=9201 bash tatl.sh --tarball /root/tatl-0.2.3-linux-musl-x64.tar.gz --dry-run        # print the commands only
```

## What the installer does

See the header of `install/tatl-install.sh`. In short: packages (.NET runtime, PostgreSQL 18, nftables, Claude Code from Anthropic's signed apk repository),
two system users without a login shell (`tatl` for the web host, `tatl-worker` for the worker), config in `/etc/tatl/`
(`tatl.env`, `worker.env`, `migrate.env`), releases in `/opt/tatl/releases/<version>/`, and a firewall.

Direct visits are refused in one of two ways:

- **With the five variables**, the firewall lets only the nginx IP in.
- **Set up in the browser**, the installer does not know the proxy address, so the firewall lets every private IPv4
  address in, also after the setup. Tatl itself then answers only the saved proxy and the container, and gives
  every other visit an empty 403. So `http://<lxc ip>:8080` does not work any more, also not for `/health`.

## Update and rollback

There are two ways to update: **Update now** in the app, and the command `update` in the container.

### From the app

An admin of Tatl opens Settings, **Version**. The section shows the release that runs and, when there is a newer one,
its number, **What is new** and **Update now**. After one question the server runs `update`, so the steps and the
safety below are the same. The page shows how far the update is, and at the end that the new release runs, or that it
failed and why. An update that somebody starts in the container shows there too. A person who is not an admin does not
see the section, and the server refuses their request (403). The web host asks GitHub for the newest release at most
once an hour.

A Tatl from before the release with this button needs `update` in the container once to get it. On a server without
the folder `/var/lib/tatl/requests`, or without a release number, the section says that this Tatl cannot update itself
from here.

The web host has no root rights, so it only asks. It leaves the empty file `update` in `/var/lib/tatl/requests` (root,
group `tatl`, mode 0770). The service `tatl-requests` runs as root and looks there every 2 seconds. It runs `update`
without an argument and with only `PATH` and `HOME` in the environment. It reads no file in the folder and follows no
link. It removes everything that is not this empty file, and a request older than 2 minutes, with a line in
`/var/log/tatl/requests.log`. While an update runs, a request starts no second one. When an update runs
for 10 seconds and has written no state, for example on a full disk, the service removes the request: the app does not
say that the server did not start it. A stop or restart of the service
does not end an update. When a request stays for more than 2 minutes and no update runs, the app says that the server
did not start the update: look at `rc-service tatl-requests status` and the log.

### With the command `update`

In the container (console login, `pct enter <ctid>`, or `pct exec <ctid> -- update` from the host):

```bash
update
```

It asks no question. It does these steps:

1. It finds the newest release on GitHub and shows `release: <old> -> <new>`. When that release already runs, it says so and changes nothing.
2. It downloads the tarball of this machine, its `.sha256` and its `.sigstore.json` into a temporary root-only folder, and checks the checksum, the version and the build provenance.
3. It waits up to 500 s until Tatl is quiet, makes a backup (`tatl-backup`), and checks again that Tatl is quiet.
4. It runs the `release` command of the `tatl.sh` in the new release. That command switches back when the new release is not healthy.
5. It shows the release that runs. To go back, run `/usr/local/bin/tatl-rollback`.

While it runs, `update` writes how far it is to `/var/lib/tatl/update-state.json`: the state (`running`, `done` or `failed`), the step (`checking`, `waiting`, `saving` or `installing`), the two releases and, after a failure, one line that says why. It removes the state of the update before it first, so that an update that cannot write (a full disk) does not show an older result. When the new release of a failed or stopped update runs after all, for example after a restart of the container, the app says that the update is done. A state that stays `running` while its process is gone (`pid` and `start`) is an update that died. `update --from` and `tatl-rollback` write no state.

A failed step before step 4 changes nothing. When you close the terminal before step 4, the update stops. From step 4 on it goes to its end, also after Ctrl-C. The output is also in `/var/log/tatl/update.log`. Only root can run it. A second `update` in the container stops while one runs.

`update --version v1.2.3` installs that release instead of the newest one. Releases up to v0.2.2 carry no `.sigstore.json`: add `--skip-provenance` for them. A release from before the `update` command has a script that does not know it: after such a step back, use the line below to come back.

A container that has no `update` command yet needs this line once, in the container:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/droosma/tatl/main/deploy/proxmox/install/tatl.sh)" tatl-update
```

The `update` command comes with the release that the line installs, so the newest release must have it.

### The console of the container

The console of the container in Proxmox opens as root without a login, so whoever may open it in Proxmox (`VM.Console`) is root in the container. Root keeps its locked password, and the container has no SSH server.

An install and an update set this up. The OpenRC service `tatl-console` sets it again at each start of the container, because Proxmox writes `/etc/inittab` again then. A terminal that somebody uses at that moment keeps its login until the next start of the container. `tatl-rollback` leaves the setting in place. When the step fails, the install or update prints a warning and goes on.

### No snapshot from the host

The host makes no snapshot any more. `update` makes a database backup, and it switches back when the new release is not healthy. To have a snapshot too, make one on the host before the update:

```bash
pct snapshot <ctid> <name>
```

When the container is still broken after the update, `pct rollback <ctid> <name> && pct start <ctid>` goes back. A rollback removes everything recorded after the snapshot. Delete a snapshot that you do not need with `pct delsnapshot <ctid> <name>`.

### Offline update

Copy the three release files to the Proxmox host (see Offline install). Push them into the container and run `tatl-update --from`:

```bash
for f in tatl-0.2.3-linux-musl-x64.tar.gz{,.sha256,.sigstore.json}; do pct push <ctid> "/root/$f" "/root/$f"; done
pct exec <ctid> -- /usr/local/bin/tatl-update --from /root/tatl-0.2.3-linux-musl-x64.tar.gz
```

`tatl-update --from` checks the release, installs it and switches back when it is not healthy. It does not wait until Tatl is quiet and it makes no backup: run `pct exec <ctid> -- /usr/local/bin/tatl-wait-quiet` and `pct exec <ctid> -- /usr/local/bin/tatl-backup` first.

An update from a release that reads the allow-list at every start keeps every person: the first start of the new
release copies `Auth:AllowedUsers` into the user table. The first entry becomes admin, so check the order before the
update with `pct exec <ctid> -- grep Auth__AllowedUsers /etc/tatl/tatl.env`. After the update, manage people in the
app; the setting has no effect. A return to such an older release reads the setting again, so changes made in the
app do not count there.

The `release` command checks the checksum, the version and the build provenance, migrates the database, switches to the new release and waits for `/health`.
If the new release is not healthy, the container switches back to the old release and the command exits 1. Look in `/var/log/tatl/web.log` and `/var/log/tatl/worker.log`.
The container keeps the last releases in `/opt/tatl/releases/`. To go back, run `pct exec 9201 -- /usr/local/bin/tatl-rollback`. Run it again to switch forward.
A rollback does not undo migrations. The quiet check reads the database tables (the three tables and states of
`tatl-wait-quiet` in `install/tatl.sh`), so change it when those tables change.

### The host line

The host line does not update. On a terminal, when a container with the tag `tatl` holds Tatl, the script names each one with its id, name and release, says how to update it, and asks `[1] cancel, [2] install a second Tatl`. Enter cancels. A stopped container with the tag is named with the `pct start` command, because the script cannot read it. `--update <ctid>`, as in an old note, changes nothing, says how to update and exits 1. With `--yes` the script installs and does not ask.

### Release signatures

Every release tarball carries a build provenance attestation: the release workflow (`.github/workflows/release.yml`) attests the
 tarball with `actions/attest-build-provenance`, and the release holds `<tarball>.sigstore.json` next to the `<tarball>.sha256`.
Before anything in a tarball runs, the container checks it with `cosign` against that bundle: the certificate must name the
release workflow of this repository at `refs/tags/v<version>`, from the GitHub Actions issuer. A tarball that this repository's
workflow did not build does not install.

`--skip-provenance` skips only this check and prints a warning: on the host script `tatl.sh` (the
missing `.sigstore.json` is then allowed, also for a downloaded release), and on `tatl.sh check`,
`tatl.sh release`, `tatl-update` and `tatl-install.sh` in the container. An install script from before
the check does not know the flag: the host script runs it without it. Use it for a tarball you built
and checked yourself (a test tarball) or for releases up to v0.2.2, which have no bundle:

```bash
pct exec <ctid> -- /usr/local/bin/tatl-update --from /root/tatl-0.2.2-linux-musl-x64.tar.gz --skip-provenance
```

The checksum and the version checks run before this check and are never skipped.

## Change the config

On an install that was set up in the browser, change the address, the proxy and GitHub with `tatl-setup` (see Setup
in the browser). Do not give `TATL_HOSTNAME`, `TATL_NGINX_IP` or the GitHub variables to its installer.

For other values, and for an install with the five variables, run the installer again in the container with the
changed values. Values you do not give stay as they are.

```bash
pct exec <ctid> -- env TATL_NGINX_IP=192.168.1.11 bash /usr/local/lib/tatl/tatl-install.sh
```

The installer writes `/etc/tatl/tatl.env` again. It keeps `OneDrive__ClientId` (see OneDrive below). Another line that you added
by hand is then gone: add it again.

People are not part of the config: add them in the app (see After the install).

## OneDrive (Save to OneDrive)

With a client id, Settings has a OneDrive card, and a finished recording has **Save to OneDrive** for a person who
connected OneDrive there. Without a client id, neither shows. The client id is not a secret. There is no client secret.

### Register the app at Microsoft

Microsoft asks for an Azure account with a subscription and a directory (tenant) to register an app; the Default Directory
is enough.

1. In the [Microsoft Entra admin center](https://entra.microsoft.com), open **Entra ID** > **App registrations** >
   **New registration**.
2. **Name:** `Tatl`. OneDrive gives the folder of the app this name (`Apps/Tatl`) when it first makes it.
3. **Supported account types:** **Personal accounts only**. Leave the redirect URI empty. Select **Register**.
4. In **Authentication**, under **Advanced settings**, set **Allow public client flows** to **Yes** and save. The sign-in
   with a code needs it.
5. In **API permissions** > **Add a permission** > **Microsoft Graph** > **Delegated permissions**, add
   `Files.ReadWrite.AppFolder` and `offline_access`. Add no other file permission.
6. Copy the **Application (client) ID** from **Overview**.

### Where the client id goes

- **In the release.** The release workflow writes the repository variable `ONEDRIVE_CLIENT_ID` (GitHub Actions variable)
  into `app/appsettings.json`. An install of such a release needs nothing more.
- **Your own app.** Give the id to the installer in the container. It wins over the id of the release:

  ```bash
  pct exec <ctid> -- env TATL_ONEDRIVE_CLIENT_ID=<client id> bash /usr/local/lib/tatl/tatl-install.sh
  ```

  `update` and later runs of the installer keep it. `TATL_ONEDRIVE_CLIENT_ID` in the environment or the answers file of the
  installer wins over the line `OneDrive__ClientId` in `/etc/tatl/tatl.env`, which you can also add by hand. A value that is
  not a GUID stops the installer before any change. The installer does not ask for it, and the host script `ct/tatl.sh`
  does not pass it on. To go back to the id of the release, delete the line and run the installer again, without the variable.

Each person then opens Settings, Connections, and presses **Connect OneDrive**. The web host calls
`login.microsoftonline.com` and `graph.microsoft.com`. To read back a note, it also calls the download host that
Microsoft names, for example under `microsoftpersonalcontent.com`; the firewall of the container lets public addresses out.
The notes take their `source` address from the public host name.

## Telemetry (OTLP)

With an endpoint, the installer writes `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf` and, when you give headers, `OTEL_EXPORTER_OTLP_HEADERS`
to `/etc/tatl/tatl.env` and `/etc/tatl/worker.env`. The service files set `OTEL_SERVICE_NAME` (`tatl-web`, `tatl-worker`). Without an endpoint, no `OTEL_` line exists and telemetry is off.
An update (`update`) does not touch these files, so the values stay. An IPv4 endpoint gets a firewall rule (`/etc/nftables.d/tatl-otel.nft`), because the container blocks private addresses.

Change it later, without a file edit. The headers go in the environment, never in an argument; without them the current headers stay:

```bash
pct exec <ctid> -- env TATL_OTLP_HEADERS='Authorization=Bearer ...' /usr/local/bin/tatl-otel http://192.168.1.60:4318
pct exec <ctid> -- /usr/local/bin/tatl-otel off
```

The command restarts both services. The env files keep their owner and mode (`root:tatl` and `root:tatl-worker`, 0640), as for the other secrets.

## Backups

- Inside the LXC: `tatl-backup` runs every night (cron, keeps 14 of each) in `/var/backups/tatl` (0700). It writes a `pg_dump` of the database and a tar of `/etc/tatl` (the env files and `dp.pfx`). Without `dp.pfx` the stored Speech keys, Claude tokens, the GitHub client secret of a setup in the browser and sessions cannot be read.
- The data root `/var/lib/tatl/data` (audio, transcripts, outputs) is **not** in these files. It is only in the vzdump archive of the host.
- On the host: the vzdump job that `ct/tatl.sh` offers (`pvesh`, daily, keep 7 daily and 4 weekly). Or create one in Datacenter > Backup. The archives can fill a small storage: keep 7 daily and 4 weekly of the whole container disk, recordings included.
- Dumps and vzdump archives hold the cookie keys, the OAuth secret and the database passwords. Store them like secrets.
- **Export and import** in the app is a copy of the data of one person, not a backup of the server. It has no users, keys, tokens or `dp.pfx`, and no data of other people. It does not replace `tatl-backup` and the vzdump job.
- Do one restore test before real use: `pct restore <new ctid> <archive> --storage local-lvm`, start it, run `tatl-status`, then destroy it.
- Record the expiry date of the Claude token (1 year). To replace it, save the new token in Settings in the app.

## Cut from Squirrel

Tatl's scripts come from Squirrel's `deploy/`. These parts are not ported as they are in Squirrel:

| Part | Reason |
|---|---|
| Download of a GitHub release (`jq`, token-less API calls) | Not cut, ported in another form: `ct/tatl.sh` downloads the newest release (or `--version <tag>`) when no `--tarball` is given. It follows `/releases/latest` with `curl -w '%{url_effective}'`: no API call, no `jq`, no token. The checksum and the provenance bundle still gate the download. `install/tatl.sh` installs the pinned `cosign` binary (the same pin as Squirrel) in the container for the provenance check, so the cosign part is ported too. In the container the network also brings the `apk` packages and the Claude Code apk repository (key checked by SHA-256); the Alpine template is not in the container: the host downloads it with `pveam` before the container exists |
| Browser extension origins (`SQUIRREL_EXTENSION_ORIGINS`) and `build-extension.sh` | Tatl has no browser extension |
| Microsoft login settings | Tatl has GitHub login only |
| Claude token question | Each user saves their own token in Settings (per-tenant). No token is in the env files |
| `release-notes.sh`, arm64 build | Not needed for the first install |
| Worker heartbeat in the health wait | Tatl waits for `/health` and for the worker service to run |
| `squirrel-onlink6.sh` (reject worker output to on-link IPv6 prefixes) | Ported as `tatl-onlink6.sh`. The worker start runs it and rejects the worker user's traffic to every on-link IPv6 prefix. Restart `tatl-worker` after the router announces a new prefix |

## Voice trial

`tatl-voice-trial` (#502) reads one tenant's recordings that have named speakers and prints how well a voice model
recognizes those names. It opens the files read-only, writes nothing in the data folder, and keeps the embeddings in
memory only. The report holds counts and percentages, without names or recording ids. It runs on an x86_64 container.

**1. Publish** on a PC with Docker, from the root of this repository:

```bash
docker build --platform linux/amd64 -f tools/Tatl.VoiceTrial/Dockerfile --output /tmp/voice-trial .
scp /tmp/voice-trial/tatl-voice-trial root@<proxmox host>:/root/
```

The result is one self-contained file for `linux-musl-x64`. The build compiles the sherpa-onnx C API from source,
because the libraries in the NuGet package are built for glibc and do not run on Alpine. It takes a few minutes.
A PC that is not x86_64 needs Docker's amd64 emulation for this.

**2. Download the model** on the Proxmox host (about 26 MB, sherpa-onnx release `speaker-recongition-models`; the
typo is in the release name):

```bash
curl -fLo /root/wespeaker_en_voxceleb_resnet34.onnx https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34.onnx
```

**3. Copy and run** on the Proxmox host. Set the container id and your GitHub numeric id first:

```bash
CTID=<ctid>
GITHUB_ID=<numeric id>
pct exec $CTID -- mkdir -p /root/voice-trial
pct push $CTID /root/tatl-voice-trial /root/voice-trial/tatl-voice-trial --perms 0755
pct push $CTID /root/wespeaker_en_voxceleb_resnet34.onnx /root/voice-trial/wespeaker_en_voxceleb_resnet34.onnx
pct exec $CTID -- apk add --virtual .voice-trial onnxruntime
pct exec $CTID -- env DOTNET_BUNDLE_EXTRACT_BASE_DIR=/root/voice-trial/extract /root/voice-trial/tatl-voice-trial \
    --tenant-dir /var/lib/tatl/data/github/$GITHUB_ID --model /root/voice-trial/wespeaker_en_voxceleb_resnet34.onnx
```

Add `--max-recordings 5` for a short first run. The command uses all CPU cores of the container, so run it when no
recording is in progress. `/var/lib/tatl/data` is the default `Storage__DataRoot`; `/etc/tatl/tatl.env` has yours.

**4. Delete** the tool, the model and the package afterwards:

```bash
pct exec $CTID -- rm -rf /root/voice-trial
pct exec $CTID -- apk del .voice-trial
rm /root/tatl-voice-trial /root/wespeaker_en_voxceleb_resnet34.onnx
```

On the PC: `rm -rf /tmp/voice-trial`.

## nginx and Cloudflare

nginx (TLS with Let's Encrypt):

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

Cloudflare Zero Trust:

1. Tunnel > Public hostname: `tatl.example.com` → service `https://<nginx ip>:443`. Set **Origin Server Name** to the host name, so that the certificate matches.
2. Do **not** add an Access application or policy for this host name. A login in front of the PWA breaks the install and the background upload. The app does the login itself.

Check from outside: `https://<host>/health` returns 200.

## After the install

1. Open `https://<host>` and sign in with GitHub. After a setup in the browser you are signed in already.
2. In Settings, save the Speech key and the Claude token.
3. Install the PWA on the phone (browser menu, "Install app").
4. Do the smoke check of #36 (share a recording, check the upload resumes, check the recording reaches `Done`).
5. To add a person, open Users in the profile menu and enter their GitHub user name. A person who signs in without
   access can press "Ask for access"; you answer in the profile menu. No restart is needed.

## The dev host

- Secrets are in `/root/tatl-dev.env`. Source it on the host before the command: `. /root/tatl-dev.env`.
- Guest ids are 9200 to 9299. Always set `var_ctid` in this range.
- Guests carry the tag `tatl`.

## Limits of the local test

`deploy/test/test-host-script.sh` runs `ct/tatl.sh` with stub `pct`, `pveam`, `pvesh`, `pvesm`, `qm`, `id`, `uname` and `curl` (the
curl stub serves local release files and logs the URLs). The guided install runs in a pseudo terminal (`script -qec`)
with paced answers. `shellcheck -x deploy/proxmox/ct/tatl.sh` checks the rest.
The real host is not part of the test: the first install on the dev host is the acceptance check.
