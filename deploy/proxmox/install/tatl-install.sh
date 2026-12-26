#!/usr/bin/env bash
# Installs Tatl in an Alpine LXC from a release tarball. Runs inside the container as root. Idempotent:
# run it again to repair the install or to change the config.
#
# Usage: tatl-install.sh [--from <tatl-<version>-<rid>.tar.gz>] [--answers <file>] [--skip-provenance]
# The first install needs --from (a local tarball with its .sha256 and, since v0.2.3, its .sigstore.json next to it).
# tatl.sh must be next to this script. It checks the checksum, the VERSION and the build provenance before any package
# is installed. A failed check stops the install. --skip-provenance skips only the provenance check (a warning prints):
# use it for a test tarball or for a release up to v0.2.2, which has no bundle.
# Without --from, a second run only applies the config (the installer is kept in /usr/local/lib/tatl/).
#
# Config, first match wins: environment variables or the answers file (KEY='value' lines, deleted after reading),
# then the values in the current env files, then a prompt (only on a terminal), then the default.
# Without TATL_HOSTNAME, TATL_NGINX_IP and both GitHub values, the install is set up in the browser: it asks none of
# them, writes Setup__Enabled='true' and ends with the link of tatl-setup. A release without the setup page
# (app/web/setup.html) asks for the values instead.
#   TATL_HOSTNAME        public host name, for example tatl.example.com. Also the only allowed Host header
#   TATL_NGINX_IP        nginx address: the only source the firewall lets in, and ForwardedHeaders:KnownProxies
#   TATL_PORT            app port (default 8080)
#   TATL_ALLOWED_USERS   comma-separated immutable ids, for example github:12345678; empty denies everyone
#   TATL_GH_CLIENT_ID, TATL_GH_CLIENT_SECRET   GitHub login
#   TATL_ONEDRIVE_CLIENT_ID   client id (GUID) of an own Microsoft app; never asked (empty: keep, else the release's id)
#   TATL_OTLP_ENDPOINT   OTLP endpoint, for example http://192.168.1.60:4318 (empty: telemetry off)
#   TATL_OTLP_HEADERS    OTLP headers, for example Authorization=Bearer ... (optional secret)
#   TATL_CLAUDE_VERSION  claude-code apk version to pin (default: the newest in the stable channel)
#
# Users and files:
#   tatl         runs tatl-web.    /etc/tatl/tatl.env    root:tatl 0640
#   tatl-worker  runs tatl-worker. /etc/tatl/worker.env  root:tatl-worker 0640
#   root         runs the migrations. /etc/tatl/migrate.env root:root 0600 (the DB owner role)
#   Both users are in the group tatl-data: the data root and /etc/tatl/dp.pfx (Data Protection) are theirs.
set -euo pipefail

WEB_ENV=/etc/tatl/tatl.env
WORKER_ENV=/etc/tatl/worker.env
MIGRATE_ENV=/etc/tatl/migrate.env
DP_PFX=/etc/tatl/dp.pfx
DATA_ROOT=/var/lib/tatl/data
WORKER_HOME=/var/lib/tatl-worker
PG_DATA=/var/lib/postgresql/18/data
CLAUDE_KEY=/etc/apk/keys/claude-code.rsa.pub
CLAUDE_KEY_SHA256=395759c1f7449ef4cdef305a42e820f3c766d6090d142634ebdb049f113168b6
CLAUDE_REPO=https://downloads.claude.ai/claude-code/apk/stable

die() { echo "error: $*" >&2; exit 1; }
log() { echo "==> $*"; }

# The value of KEY in the current env files, or nothing.
existing() {
    local file value
    for file in "$WEB_ENV" "$WORKER_ENV" "$MIGRATE_ENV"; do
        if [ -r "$file" ]; then
            value="$(sed -n "s/^$1='\(.*\)'$/\1/p" "$file")"
            if [ -n "$value" ]; then echo "${value%%$'\n'*}"; return; fi
        fi
    done
}

# ask VAR "prompt" [default] [secret]
ask() {
    local var="$1" prompt="$2" def value="${!1:-}"
    if [ -z "$value" ]; then
        def="$(existing "$var")"
        def="${def:-${3:-}}"
        if [ -t 0 ]; then
            if [ -n "${4:-}" ]; then
                read -r -s -p "$prompt${def:+ [keep current]}: " value
                echo
            else
                read -r -p "$prompt${def:+ [$def]}: " value
            fi
        fi
        value="${value:-$def}"
    fi
    case "$value" in *"'"* | *$'\n'*) die "$var must not contain a single quote or a line break" ;; esac
    printf -v "$var" '%s' "$value"
}

# The env files hold the config under the app's own key names. These map them back to the answers, so that
# a second run keeps the values that it is not given.
remember() {
    [ -n "${TATL_HOSTNAME:-}" ] || TATL_HOSTNAME="$(existing TATL_HOSTNAME)"
    [ -n "${TATL_NGINX_IP:-}" ] || TATL_NGINX_IP="$(existing ForwardedHeaders__KnownProxies__0)"
    # v0.1.0 wrote the scalar key, which the app ignores. Keep its address on update.
    [ -n "${TATL_NGINX_IP:-}" ] || TATL_NGINX_IP="$(existing ForwardedHeaders__KnownProxies)"
    [ -n "${TATL_ALLOWED_USERS:-}" ] || TATL_ALLOWED_USERS="$(existing Auth__AllowedUsers)"
    [ -n "${TATL_GH_CLIENT_ID:-}" ] || TATL_GH_CLIENT_ID="$(existing Auth__GitHub__ClientId)"
    [ -n "${TATL_GH_CLIENT_SECRET:-}" ] || TATL_GH_CLIENT_SECRET="$(existing Auth__GitHub__ClientSecret)"
    [ -n "${TATL_ONEDRIVE_CLIENT_ID:-}" ] || [ ! -r "$WEB_ENV" ] || TATL_ONEDRIVE_CLIENT_ID="$(sed -n 's/^OneDrive__ClientId=//p' "$WEB_ENV" | tail -n 1 | tr -d "\"'\r")"
    [ -n "${TATL_PORT:-}" ] || TATL_PORT="$(existing TATL_PORT)"
    [ -n "${TATL_OTLP_ENDPOINT:-}" ] || TATL_OTLP_ENDPOINT="$(existing OTEL_EXPORTER_OTLP_ENDPOINT)"
    [ -n "${TATL_OTLP_HEADERS:-}" ] || TATL_OTLP_HEADERS="$(existing OTEL_EXPORTER_OTLP_HEADERS)"
}

# The address, the proxy and GitHub. An install without all of them is set up in the browser.
configure_values() {
    ask TATL_HOSTNAME "Public host name (for example tatl.example.com)"
    ask TATL_NGINX_IP "nginx IP address (the only allowed source)"
    ask TATL_ALLOWED_USERS "Allowed users, comma-separated provider:userId (empty: nobody can log in)"
    ask TATL_GH_CLIENT_ID "GitHub client id (empty: no GitHub login)"
    if [ -n "$TATL_GH_CLIENT_ID" ]; then ask TATL_GH_CLIENT_SECRET "GitHub client secret" "" secret; fi
    TATL_GH_CLIENT_SECRET="${TATL_GH_CLIENT_SECRET:-}"
    [[ "$TATL_HOSTNAME" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "TATL_HOSTNAME must be a host name, for example tatl.example.com"
    [[ "$TATL_NGINX_IP" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die "TATL_NGINX_IP must be an IPv4 address"
    if [ -z "$TATL_GH_CLIENT_ID" ]; then echo "warning: no login provider configured, nobody can log in" >&2; fi
    if [ -z "$TATL_ALLOWED_USERS" ]; then echo "warning: the allow-list is empty, every login gets 403 until you set it" >&2; fi
}

# True when the release has the setup page: the tarball, or without one the installed release. An install that is set
# up in the browser stays so.
has_browser_setup() { # <tarball or empty>
    [ "$(existing Setup__Enabled)" != true ] || return 0
    if [ -n "$1" ]; then tar -xzf "$1" -O app/web/setup.html >/dev/null 2>&1; else [ -f /opt/tatl/current/app/web/setup.html ]; fi
}

# configure <tarball or empty>
configure() {
    remember
    BROWSER_SETUP=0
    if [ -z "${TATL_HOSTNAME:-}${TATL_NGINX_IP:-}${TATL_GH_CLIENT_ID:-}${TATL_GH_CLIENT_SECRET:-}" ] && has_browser_setup "$1"; then
        BROWSER_SETUP=1
        TATL_HOSTNAME="" TATL_NGINX_IP="" TATL_GH_CLIENT_ID="" TATL_GH_CLIENT_SECRET=""
        TATL_ALLOWED_USERS="${TATL_ALLOWED_USERS:-}"
    else
        configure_values
    fi
    ask TATL_PORT "App port" 8080
    ask TATL_OTLP_ENDPOINT "OTLP endpoint, for example http://192.168.1.60:4318 (empty = off)"
    if [ -n "$TATL_OTLP_ENDPOINT" ]; then ask TATL_OTLP_HEADERS "OTLP headers (empty = none)" "" secret; else TATL_OTLP_HEADERS=""; fi
    TATL_CLAUDE_VERSION="${TATL_CLAUDE_VERSION:-}"
    TATL_ONEDRIVE_CLIENT_ID="${TATL_ONEDRIVE_CLIENT_ID:-}"

    [[ "$TATL_PORT" =~ ^[0-9]+$ ]] || die "TATL_PORT must be a number"
    if [ -n "$TATL_OTLP_ENDPOINT" ]; then [[ "$TATL_OTLP_ENDPOINT" =~ ^https?://[^[:space:]]+$ ]] || die "TATL_OTLP_ENDPOINT must be an http:// or https:// URL"; fi
    if [ -n "$TATL_ONEDRIVE_CLIENT_ID" ]; then [[ "$TATL_ONEDRIVE_CLIENT_ID" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || die "TATL_ONEDRIVE_CLIENT_ID (or OneDrive__ClientId in $WEB_ENV) must be a GUID"; fi
}

# install_packages <tatl.sh>
install_packages() {
    log "Installing packages"
    apk update -q
    # No compilers, no SSH server. ffmpeg: the worker converts the audio with it.
    apk add -q postgresql18 postgresql18-client nftables ca-certificates tzdata curl bash logrotate openssl ffmpeg
    # The .NET runtime comes from apk, so apk upgrade patches it. tatl.sh names the package.
    bash "$1" runtime
    local ssh
    ssh="$(apk info -e openssh openssh-server dropbear 2>/dev/null || true)"
    if [ -n "$ssh" ]; then
        rc-service sshd stop >/dev/null 2>&1 || true
        rc-update del sshd default >/dev/null 2>&1 || true
        # shellcheck disable=SC2086 # one package name per word
        apk del -q $ssh
        log "Removed the SSH server (use pct enter)"
    fi
}

# Claude Code from Anthropic's signed apk repository, pinned, no self-update. The worker runs it. Sets CLAUDE_INSTALLED.
install_claude_code() {
    log "Installing Claude Code (pinned)"
    if [ ! -f "$CLAUDE_KEY" ]; then curl -fsSL -o "$CLAUDE_KEY" https://downloads.claude.ai/keys/claude-code.rsa.pub; fi
    echo "$CLAUDE_KEY_SHA256  $CLAUDE_KEY" | sha256sum -c - >/dev/null || { rm -f "$CLAUDE_KEY"; die "the Claude Code signing key has the wrong checksum"; }
    grep -q "downloads.claude.ai/claude-code/apk" /etc/apk/repositories || echo "$CLAUDE_REPO" >> /etc/apk/repositories
    apk update -q
    if ! apk info -e claude-code >/dev/null; then apk add -q "claude-code${TATL_CLAUDE_VERSION:+=$TATL_CLAUDE_VERSION}"; fi
    CLAUDE_INSTALLED="$(apk info -v 2>/dev/null | sed -n 's/^claude-code-\([0-9].*\)$/\1/p')"
    apk add -q "claude-code=$CLAUDE_INSTALLED"
    mkdir -p /etc/claude-code
    printf '{\n  "env": { "DISABLE_UPDATES": "1", "DISABLE_AUTOUPDATER": "1" }\n}\n' > /etc/claude-code/managed-settings.json
    printf 'export DISABLE_UPDATES=1\n' > /etc/profile.d/claude-code.sh
}

# One system user per service. No login shell. Only the worker has a home: Claude Code keeps its state there.
# Both are in tatl-data, the group of the data root and the Data Protection PFX.
create_users() {
    getent group tatl >/dev/null || addgroup -S tatl
    getent group tatl-worker >/dev/null || addgroup -S tatl-worker
    getent group tatl-data >/dev/null || addgroup -S tatl-data
    id tatl >/dev/null 2>&1 || adduser -S -D -H -h /var/empty -s /sbin/nologin -G tatl -g tatl tatl
    id tatl-worker >/dev/null 2>&1 || adduser -S -D -H -h "$WORKER_HOME" -s /sbin/nologin -G tatl-worker -g tatl-worker tatl-worker
    addgroup tatl tatl-data 2>/dev/null || true
    addgroup tatl-worker tatl-data 2>/dev/null || true
    mkdir -p "$WORKER_HOME"
    chown tatl-worker:tatl-worker "$WORKER_HOME"
    chmod 0700 "$WORKER_HOME"
    # setgid: files that either user writes belong to tatl-data.
    mkdir -p "$DATA_ROOT"
    chown tatl:tatl-data "$DATA_ROOT"
    chmod 2770 "$DATA_ROOT"
}

new_password() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

# Makes the Data Protection PFX when it does not exist. Never replaces one: the key ring in the database needs it.
# Sets DP_PASSWORD. The password goes to openssl in its environment, never in an argument.
setup_dp_pfx() {
    local tmp
    mkdir -p /etc/tatl
    DP_PASSWORD="$(existing DataProtection__CertificatePassword)"
    if [ ! -e "$DP_PFX" ]; then
        log "Making the Data Protection certificate"
        DP_PASSWORD="$(new_password)"
        tmp="$(mktemp -d)"
        openssl req -x509 -newkey rsa:2048 -nodes -keyout "$tmp/dp.key" -out "$tmp/dp.crt" -days 3650 -subj "/CN=tatl-data-protection" 2>/dev/null
        DP_PASSWORD="$DP_PASSWORD" openssl pkcs12 -export -inkey "$tmp/dp.key" -in "$tmp/dp.crt" -out "$tmp/dp.pfx" -passout env:DP_PASSWORD
        rm -rf "$tmp/dp.key"
        mv "$tmp/dp.pfx" "$DP_PFX"
        rm -rf "$tmp"
    fi
    [ -n "$DP_PASSWORD" ] || die "$DP_PFX exists but its password is not in the env files"
    chown root:tatl-data "$DP_PFX"
    chmod 0640 "$DP_PFX"
}

# Runs SQL as the postgres superuser (peer login). The passwords are hex, so they need no quoting.
psql_admin() { su -s /bin/sh postgres -c "psql -q -v ON_ERROR_STOP=1 $*"; }

# Creates ROLE with LOGIN when it does not exist and sets its password.
login_role() {
    if [ "$(psql_admin "-tA -c \"SELECT 1 FROM pg_roles WHERE rolname = '$1'\"")" != 1 ]; then psql_admin "-c \"CREATE ROLE $1 LOGIN\""; fi
    # On stdin, not in -c: argv is world-readable in /proc.
    printf "ALTER ROLE %s PASSWORD '%s';\n" "$1" "$2" | psql_admin
}

# Two roles: tatl owns the database and runs the migrations; tatl_app is the role of both services and
# gets only SELECT, INSERT, UPDATE and DELETE on the tables (tatl.sh grants them after every migration).
setup_postgres() {
    log "Setting up PostgreSQL (localhost only)"
    rc-update add postgresql default >/dev/null
    if [ ! -s "$PG_DATA/PG_VERSION" ]; then rc-service postgresql setup >/dev/null; fi
    sed -i -E "s/^#?listen_addresses *=.*/listen_addresses = 'localhost'/" "$PG_DATA/postgresql.conf"
    # initdb on Alpine trusts every local user. Peer for the postgres superuser, passwords for everyone else.
    cat > "$PG_DATA/pg_hba.conf" <<'PGHBA'
# Written by tatl-install.sh
local   all   postgres                 peer
local   all   all                      scram-sha-256
host    all   all   127.0.0.1/32       scram-sha-256
host    all   all   ::1/128            scram-sha-256
PGHBA
    chown postgres:postgres "$PG_DATA/pg_hba.conf"
    chmod 0600 "$PG_DATA/pg_hba.conf"
    # Both services need postgresql, so OpenRC would stop them and start them again in the background, and a restart
    # of ours at the same time fails ("Call to flock failed"). Stop them first; the end of the install starts them.
    rc-service --ifstarted tatl-web stop >/dev/null 2>&1 || true
    rc-service --ifstarted tatl-worker stop >/dev/null 2>&1 || true
    rc-service postgresql restart >/dev/null

    OWNER_PASSWORD="$(existing ConnectionStrings__Tatl_Owner | sed -n 's/.*Password=\([^;]*\).*/\1/p')"
    APP_PASSWORD="$(existing ConnectionStrings__Tatl | sed -n 's/.*Username=tatl_app;Password=\([^;]*\).*/\1/p')"
    OWNER_PASSWORD="${OWNER_PASSWORD:-$(new_password)}"
    APP_PASSWORD="${APP_PASSWORD:-$(new_password)}"
    login_role tatl "$OWNER_PASSWORD"
    login_role tatl_app "$APP_PASSWORD"
    if [ "$(psql_admin "-tA -c \"SELECT 1 FROM pg_database WHERE datname = 'tatl'\"")" != 1 ]; then
        su -s /bin/sh postgres -c "createdb -O tatl tatl"
    fi
    psql_admin "-c \"REVOKE ALL ON DATABASE tatl FROM PUBLIC\" -c \"GRANT CONNECT ON DATABASE tatl TO tatl_app\""
}

line() { if [ -n "$2" ]; then printf "%s='%s'\n" "$1" "$2"; fi; }

# The OTEL_ lines of both services. Nothing when the endpoint is empty: telemetry stays off.
otel_lines() {
    [ -n "$TATL_OTLP_ENDPOINT" ] || return 0
    line OTEL_EXPORTER_OTLP_ENDPOINT "$TATL_OTLP_ENDPOINT"
    line OTEL_EXPORTER_OTLP_PROTOCOL http/protobuf
    line OTEL_EXPORTER_OTLP_HEADERS "$TATL_OTLP_HEADERS"
}

# Writes FILE from stdin with OWNER:GROUP and MODE, through a temp file in the same folder (no partial file).
write_file() {
    local file="$1" owner="$2" mode="$3" tmp
    tmp="$(mktemp "$(dirname "$file")/.env.XXXXXX")"
    cat > "$tmp"
    chown "$owner" "$tmp"
    chmod "$mode" "$tmp"
    mv -f "$tmp" "$file"
}

write_env() {
    local connection="Host=127.0.0.1;Database=tatl;Username=tatl_app;Password=$APP_PASSWORD;Gss Encryption Mode=Disable"
    log "Writing $WEB_ENV, $WORKER_ENV and $MIGRATE_ENV"
    mkdir -p /etc/tatl
    chown root:root /etc/tatl
    chmod 0755 /etc/tatl
    {
        echo "# tatl-web config, written by tatl-install.sh. Secrets: keep this file root:tatl 0640."
        line TATL_HOSTNAME "$TATL_HOSTNAME"
        line TATL_PORT "$TATL_PORT"
        line ASPNETCORE_ENVIRONMENT Production
        line ASPNETCORE_URLS "http://0.0.0.0:$TATL_PORT"
        line DOTNET_CLI_TELEMETRY_OPTOUT 1
        line ConnectionStrings__Tatl "$connection"
        line Storage__DataRoot "$DATA_ROOT"
        line Auth__AllowedUsers "$TATL_ALLOWED_USERS"
        line Auth__GitHub__ClientId "$TATL_GH_CLIENT_ID"
        line Auth__GitHub__ClientSecret "$TATL_GH_CLIENT_SECRET"
        line OneDrive__ClientId "$TATL_ONEDRIVE_CLIENT_ID"
        if [ "$BROWSER_SETUP" = 1 ]; then
            # The address, the proxy and GitHub come from the setup in the browser and live in the database.
            line Setup__Enabled true
        else
            line ForwardedHeaders__KnownProxies__0 "$TATL_NGINX_IP"
            # nginx sends the public host name; the scripts on the LXC call 127.0.0.1.
            line AllowedHosts "$TATL_HOSTNAME;localhost;127.0.0.1"
        fi
        line Database__MigrateOnStart false
        line DataProtection__CertificatePath "$DP_PFX"
        line DataProtection__CertificatePassword "$DP_PASSWORD"
        otel_lines
    } | write_file "$WEB_ENV" root:tatl 0640
    {
        echo "# tatl-worker config, written by tatl-install.sh. Secrets: keep this file root:tatl-worker 0640."
        line DOTNET_ENVIRONMENT Production
        line DOTNET_CLI_TELEMETRY_OPTOUT 1
        line HOME "$WORKER_HOME"
        line ConnectionStrings__Tatl "$connection"
        line Storage__DataRoot "$DATA_ROOT"
        line DataProtection__CertificatePath "$DP_PFX"
        line DataProtection__CertificatePassword "$DP_PASSWORD"
        line DISABLE_UPDATES 1
        line DISABLE_AUTOUPDATER 1
        line Pipeline__Claude /usr/bin/claude
        line Pipeline__ClaudeVersion "${CLAUDE_INSTALLED%-r[0-9]*}"
        line Pipeline__Ffmpeg /usr/bin/ffmpeg
        otel_lines
    } | write_file "$WORKER_ENV" root:tatl-worker 0640
    {
        echo "# Migration bundle config, written by tatl-install.sh. The database owner role: root only."
        line ConnectionStrings__Tatl_Owner "Host=127.0.0.1;Database=tatl;Username=tatl;Password=$OWNER_PASSWORD;Gss Encryption Mode=Disable"
    } | write_file "$MIGRATE_ENV" root:root 0600
}

# Inbound: only nginx to the app port (an install that is set up in the browser: private addresses, because the address
# of the proxy is not known here; Tatl itself refuses direct visits after the setup), plus established traffic; the rest is Alpine's default ruleset (policy drop).
# Outbound: DNS and DHCP to any address, then no private, loopback, link-local or multicast address.
# Postgres stays reachable on loopback. The worker fetches only public addresses; this is the second fence.
setup_firewall() {
    local from="ip saddr $TATL_NGINX_IP" who="nginx to tatl-web"
    if [ "$BROWSER_SETUP" = 1 ]; then
        from="ip saddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 }"
        who="private addresses to tatl-web"
    fi
    log "Configuring nftables"
    mkdir -p /etc/nftables.d
    cat > /etc/nftables.d/tatl.nft <<EOF
# Written by tatl-install.sh
table inet filter {
	chain input {
		$from tcp dport $TATL_PORT accept comment "$who"
	}
	chain output {
		oifname "lo" accept comment "loopback, PostgreSQL"
		ct state { established, related } accept comment "replies, for example to nginx"
		meta l4proto { tcp, udp } th dport 53 accept comment "DNS, also to a resolver on the LAN"
		udp dport 67 accept comment "DHCP"
		meta l4proto ipv6-icmp accept comment "IPv6 neighbour discovery"
		ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.168.0.0/16, 198.18.0.0/15, 224.0.0.0/3 } reject comment "no private addresses"
		ip6 daddr { ::/127, ::ffff:0:0/96, 64:ff9b::/96, fc00::/7, fe80::/10, ff00::/8 } reject comment "no private addresses"
	}
}
EOF
    rc-update add nftables default >/dev/null
    rc-service nftables restart >/dev/null || die "nftables did not load. The container needs nf_tables support (Proxmox LXC has it)."
}

# Weekly rotation through the logrotate package's daily cron job. The services keep their log files open, so copytruncate.
setup_logrotate() {
    mkdir -p /var/log/tatl
    chown root:root /var/log/tatl
    chmod 0755 /var/log/tatl
    cat > /etc/logrotate.d/tatl <<'EOF'
# Written by tatl-install.sh
/var/log/tatl/*.log {
	weekly
	rotate 8
	compress
	delaycompress
	missingok
	notifempty
	copytruncate
	su root root
}
EOF
}

# The cron jobs run as root, so their logs belong to root. run-parts runs them at 02:00 in name order: the backup first.
setup_cron() {
    log "Scheduling the nightly backup and OS update"
    mkdir -p /var/log/tatl /etc/periodic/daily
    printf '#!/bin/sh\nexec /usr/local/bin/tatl-backup >> /var/log/tatl/backup.log 2>&1\n' > /etc/periodic/daily/tatl-backup
    printf '#!/bin/sh\nexec /usr/local/bin/tatl-os-upgrade >> /var/log/tatl/os-upgrade.log 2>&1\n' > /etc/periodic/daily/tatl-os-upgrade
    chmod 0755 /etc/periodic/daily/tatl-backup /etc/periodic/daily/tatl-os-upgrade
    rc-update add crond default >/dev/null
    rc-service crond start >/dev/null 2>&1 || true
}

main() {
    local from="" answers="" skip=0 ops
    while [ $# -gt 0 ]; do
        case "$1" in
            --from) from="${2:?}"; shift 2 ;;
            --answers) answers="${2:?}"; shift 2 ;;
            --skip-provenance) skip=1; shift ;;
            *) die "usage: tatl-install.sh [--from <tarball>] [--answers <file>] [--skip-provenance]" ;;
        esac
    done
    [ "$(id -u)" = 0 ] || die "run as root"
    [ -f /etc/alpine-release ] || die "this script is for Alpine Linux"
    if [ -n "$from" ]; then [ -f "$from" ] || die "$from does not exist"; fi
    [ -n "$from" ] || [ -L /opt/tatl/current ] || die "--from <tarball> is required for the first install"
    if [ -n "$answers" ]; then
        set -a
        # shellcheck source=/dev/null
        . "$answers"
        set +a
        rm -f "$answers"
    fi

    # The tarball is checked first: a tarball that fails a check stops the install before any change.
    # tatl.sh comes from next to this script, never from the tarball under check.
    ops="$(dirname "$(readlink -f "$0")")/tatl.sh"
    if [ -n "$from" ]; then
        [ -f "$ops" ] || die "$ops is missing: keep tatl.sh next to tatl-install.sh"
        if [ "$skip" = 1 ]; then bash "$ops" check "$from" --skip-provenance; else bash "$ops" check "$from"; fi
    fi

    configure "$from"
    install_packages "$ops"
    install_claude_code
    create_users
    setup_postgres
    setup_dp_pfx
    write_env
    bash "$ops" otel-firewall
    setup_firewall
    setup_logrotate
    setup_cron

    if [ -n "$from" ]; then
        if [ "$skip" = 1 ]; then bash "$ops" release "$from" --skip-provenance; else bash "$ops" release "$from"; fi
    fi
    rc-update add tatl-web default >/dev/null
    rc-update add tatl-worker default >/dev/null
    # A changed config takes effect only after a restart (the release step restarts on --from only).
    if [ -z "$from" ]; then bash "$ops" restart; fi

    if [ "$BROWSER_SETUP" = 1 ]; then
        log "Done. Tatl $(basename "$(readlink /opt/tatl/current)") listens on port $TATL_PORT."
        echo "    Commands: update, tatl-setup, tatl-status, tatl-rollback, tatl-backup, tatl-otel"
        # Last, so that the link is the end of the output.
        bash "$ops" setup --unless-done || die "Tatl is installed, but there is no setup link. Run tatl-setup in the container"
    else
        log "Done. Tatl $(basename "$(readlink /opt/tatl/current)") listens on port $TATL_PORT for $TATL_NGINX_IP only."
        echo "    OAuth callback URL: https://$TATL_HOSTNAME/signin-github"
        echo "    Commands: update, tatl-status, tatl-rollback, tatl-backup, tatl-otel"
    fi
}

main "$@"
