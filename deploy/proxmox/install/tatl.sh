#!/usr/bin/env bash
# Tatl operations inside the LXC. Installed as /usr/local/lib/tatl/tatl.sh. tatl-install.sh uses it.
# Run it as: tatl.sh <check|runtime|release|update|restart|status> [args], or through the link tatl-status.
#
#   tatl.sh check <tarball>     checks <tarball>.sha256, then VERSION against the file name (nothing is installed)
#   tatl.sh runtime             installs the .NET runtime of this release
#   tatl.sh release <tarball>   the same as update --from (tatl-install.sh uses it)
#   tatl.sh update --from <tarball>   (tatl-update) checks, installs, migrates, switches, restarts, waits up to 90 s for
#                               /health. When it is not healthy: switches back to the previous release and exits 1.
#   tatl.sh rollback            (tatl-rollback) switches to the previous release; run it again to switch forward
#   tatl.sh backup              (tatl-backup) pg_dump and a tar of /etc/tatl in /var/backups/tatl, keeps 14 of each
#   tatl.sh os-upgrade          (tatl-os-upgrade) apk upgrade, restarts the services when a package changed
#   tatl.sh tools <release-dir> installs the scripts and services of a release folder
#   tatl.sh otel <endpoint|off>  (tatl-otel) sets or clears the OTLP endpoint in both env files, then restarts. The headers
#                               come from TATL_OTLP_HEADERS (never an argument); without it the current headers stay.
#   tatl.sh otel-firewall       writes the nftables rule that lets the services reach a private OTLP endpoint (no reload)
#   tatl.sh restart             restarts both services and waits until they are healthy
#   tatl.sh status              release, services, /health, newest backup, the OAuth callback URL
# There is no download code: the host pushes the tarball and its .sha256 into the LXC.
set -euo pipefail

ROOT=/opt/tatl
ENV_FILE=/etc/tatl/tatl.env
WORKER_ENV_FILE=/etc/tatl/worker.env
OTEL_FIREWALL=/etc/nftables.d/tatl-otel.nft
MIGRATE_ENV=/etc/tatl/migrate.env
BACKUP_DIR=/var/backups/tatl
DATA_ROOT=/var/lib/tatl/data # the same path as in tatl-install.sh
LIB_DIR=/usr/local/lib/tatl
KEEP_RELEASES=3
KEEP_BACKUPS="${TATL_KEEP_BACKUPS:-14}"
COMMANDS="update rollback status backup os-upgrade otel"
SERVICES="tatl-web tatl-worker"
# The ASP.NET Core runtime of this release, from the Alpine stable repositories. The only place that names it.
RUNTIME_PACKAGE=aspnetcore10-runtime

die() { echo "error: $*" >&2; exit 1; }
log() { echo "==> $*"; }

load_env() {
    [ -r "$ENV_FILE" ] || die "$ENV_FILE is missing. Run tatl-install.sh first."
    set -a
    # shellcheck source=/dev/null
    . "$ENV_FILE"
    set +a
}

current_version() { if [ -L "$ROOT/current" ]; then basename "$(readlink "$ROOT/current")"; fi; }

# Checks <tarball>.sha256. A tarball without one is refused.
verify_checksum() {
    local tarball="$1"
    [ -f "$tarball.sha256" ] || die "$tarball.sha256 is missing: the checksum cannot be checked"
    (cd "$(dirname "$tarball")" && sha256sum -c "$(basename "$tarball").sha256" >/dev/null) || die "checksum mismatch for $tarball"
}

# The checksum, then VERSION against the file name tatl-<version>-<rid>.tar.gz. Sets RELEASE_VERSION.
# Only reads VERSION: nothing in the tarball runs before the checks.
check_tarball() {
    local tarball="$1" name
    [ -f "$tarball" ] || die "$tarball does not exist"
    verify_checksum "$tarball"
    RELEASE_VERSION="$(tar -xzf "$tarball" -O VERSION 2>/dev/null)" || die "$tarball has no VERSION file"
    case "$RELEASE_VERSION" in "" | *[!A-Za-z0-9._+-]*) die "the tarball has an invalid VERSION '$RELEASE_VERSION'" ;; esac
    name="$(basename "$tarball")"
    case "$name" in
        "tatl-$RELEASE_VERSION-"*.tar.gz) ;;
        *) die "$name does not match its VERSION $RELEASE_VERSION" ;;
    esac
}

ensure_runtime() {
    apk update -q
    apk add -q "$RUNTIME_PACKAGE"
}

# Copies this script, the installer and the OpenRC services from a release folder (a new inode, so a running copy is not changed).
install_tools() {
    local release="$1" cmd script service
    mkdir -p "$LIB_DIR"
    for script in tatl.sh tatl-install.sh tatl-onlink6.sh; do
        cp "$release/deploy/proxmox/install/$script" "$LIB_DIR/.$script.new"
        chmod 0755 "$LIB_DIR/.$script.new"
        mv -f "$LIB_DIR/.$script.new" "$LIB_DIR/$script"
    done
    for service in $SERVICES; do
        cp "$release/deploy/proxmox/install/$service.initd" "/etc/init.d/.$service.new"
        chmod 0755 "/etc/init.d/.$service.new"
        mv -f "/etc/init.d/.$service.new" "/etc/init.d/$service"
    done
    for cmd in $COMMANDS; do ln -sfn "$LIB_DIR/tatl.sh" "/usr/local/bin/tatl-$cmd"; done
}

switch_to() { ln -sfn "releases/$1" "$ROOT/current"; }

restart_services() {
    local service
    for service in $SERVICES; do rc-service "$service" restart >/dev/null; done
}

# /health is 200 on loopback and the worker is started. /health gives the worker 5 minutes of start grace (Health:StartGraceMinutes), so a first heartbeat may come later than this loop ends.
wait_healthy() {
    for _ in $(seq 1 45); do
        if curl -fs -o /dev/null "http://127.0.0.1:${TATL_PORT:-8080}/health" && rc-service tatl-worker status >/dev/null 2>&1; then return 0; fi
        sleep 2
    done
    curl -sS "http://127.0.0.1:${TATL_PORT:-8080}/health" >&2 || true
    return 1
}

# The migration bundle runs as the database owner role. Its connection string is in a root-only file.
migrate() {
    local release="$1" connection
    [ -r "$MIGRATE_ENV" ] || die "$MIGRATE_ENV is missing. Run tatl-install.sh first."
    connection="$(sed -n "s/^ConnectionStrings__Tatl_Owner='\(.*\)'$/\1/p" "$MIGRATE_ENV")"
    [ -n "$connection" ] || die "$MIGRATE_ENV has no ConnectionStrings__Tatl_Owner"
    # In the environment, not argv: any user can read /proc/<pid>/cmdline. The design-time factory reads this variable.
    ConnectionStrings__Tatl="$connection" "$ROOT/releases/$release/efbundle"
}

# The services' role tatl_app gets data access only: no DDL, and the migration history is read-only.
# Runs after every migration, so new tables are covered.
grant_app_role() {
    su -s /bin/sh postgres -c "psql -q -v ON_ERROR_STOP=1 -d tatl" <<'SQL'
GRANT USAGE ON SCHEMA public TO tatl_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO tatl_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO tatl_app;
REVOKE INSERT, UPDATE, DELETE ON "__EFMigrationsHistory" FROM tatl_app;
SQL
}

# Keeps the current release, the previous one and the newest KEEP_RELEASES folders.
prune_releases() {
    local keep_current keep_previous dir
    keep_current="$(current_version)"
    keep_previous="$(cat "$ROOT/previous" 2>/dev/null || true)"
    # shellcheck disable=SC2012 # ls -t sorts by time; the names are versions
    for dir in $(ls -1t "$ROOT/releases" | tail -n +$((KEEP_RELEASES + 1))); do
        if [ "$dir" != "$keep_current" ] && [ "$dir" != "$keep_previous" ]; then rm -rf "${ROOT:?}/releases/$dir"; fi
    done
}

# A failed restart must not end the script (set -e): wait_healthy decides, and cmd_update switches back.
restart_quiet() { restart_services || echo "warning: a service did not restart" >&2; }

# Installs a release. The first install uses it too (no old release: a failed start is an error without a switch back).
# The checks run before anything changes. The old release keeps working on the new schema (expand/contract), so a switch back is safe.
cmd_update() {
    local from="" new old
    while [ $# -gt 0 ]; do
        case "$1" in
            --from) from="${2:?--from needs a path}"; shift 2 ;;
            *) die "usage: tatl-update --from <tarball>" ;;
        esac
    done
    [ -n "$from" ] || die "usage: tatl-update --from <tarball>"
    load_env
    check_tarball "$from"
    new="$RELEASE_VERSION"
    old="$(current_version)"
    if [ "$new" = "$old" ]; then
        log "Tatl $new is already the current release"
        return 0
    fi
    WORK="$(mktemp -d)"
    trap 'rm -rf "$WORK"' EXIT
    log "Installing release $new"
    tar -xzf "$from" -C "$WORK"
    mkdir -p "$ROOT/releases"
    rm -rf "${ROOT:?}/releases/$new"
    mv "$WORK" "$ROOT/releases/$new"
    chown -R root:root "$ROOT/releases/$new"
    chmod -R u=rwX,go=rX "$ROOT/releases/$new"
    chmod 0755 "$ROOT/releases/$new/efbundle"
    install_tools "$ROOT/releases/$new"
    # The tool list and the runtime of the new release, from the new release's own script (the old script may not know them).
    bash "$LIB_DIR/tatl.sh" tools "$ROOT/releases/$new"
    bash "$LIB_DIR/tatl.sh" runtime
    log "Applying database migrations"
    migrate "$new"
    grant_app_role
    switch_to "$new"
    # The web service created these before it had umask 007: let the worker write into them.
    find "$DATA_ROOT" -type d -exec chmod g+rwx {} +
    find "$DATA_ROOT" -type f -exec chmod g+rw {} +
    restart_quiet
    if wait_healthy; then
        if [ -n "$old" ]; then echo "$old" > "$ROOT/previous"; fi
        prune_releases
        log "Tatl $new is running and healthy"
        return 0
    fi
    if [ -n "$old" ]; then
        echo "error: release $new is not healthy, switching back to $old" >&2
        switch_to "$old"
        restart_quiet
        wait_healthy || echo "error: release $old is not healthy either" >&2
    fi
    die "update to $new failed. Logs: /var/log/tatl/web.log, /var/log/tatl/worker.log"
}

cmd_rollback() {
    local old target
    load_env
    old="$(current_version)"
    target="$(cat "$ROOT/previous" 2>/dev/null || true)"
    if [ -z "$target" ] || [ ! -d "$ROOT/releases/$target" ]; then die "no previous release to roll back to"; fi
    log "Rolling back from $old to $target"
    switch_to "$target"
    echo "$old" > "$ROOT/previous"
    restart_quiet
    wait_healthy || die "release $target is not healthy. Logs: /var/log/tatl/web.log, /var/log/tatl/worker.log"
    log "Tatl $target is running and healthy (run tatl-rollback again to return to $old)"
}

# Nightly backup. Both files hold secrets: folder 0700, files 0600. The dump is owned by postgres (the restore runs as postgres).
# The archive of /etc/tatl (env files and dp.pfx) is root only: without the PFX the stored Speech keys, Claude tokens
# and sessions cannot be read. The data root is not copied here: the vzdump job of the host covers it.
cmd_backup() {
    local stamp dump etc
    stamp="$(date -u +%Y%m%dT%H%M%SZ)"
    dump="$BACKUP_DIR/tatl-$stamp.dump"
    etc="$BACKUP_DIR/etc-$stamp.tar.gz"
    # The parent folder must stay 0755, so postgres can reach its own folder.
    mkdir -p "$(dirname "$BACKUP_DIR")"
    umask 077
    mkdir -p "$BACKUP_DIR"
    chown postgres:postgres "$BACKUP_DIR"
    chmod 0700 "$BACKUP_DIR"
    su -s /bin/sh postgres -c "pg_dump --format=custom --file='$dump.tmp' tatl"
    chmod 0600 "$dump.tmp"
    mv "$dump.tmp" "$dump"
    tar -czf "$etc.tmp" -C /etc tatl
    chmod 0600 "$etc.tmp"
    mv "$etc.tmp" "$etc"
    # shellcheck disable=SC2012 # the names are generated and sort by time
    ls -1r "$BACKUP_DIR"/tatl-*.dump | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f
    # shellcheck disable=SC2012
    ls -1r "$BACKUP_DIR"/etc-*.tar.gz | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f
    log "Backup $dump and $etc"
}

# Both services need postgresql, so OpenRC stops them when postgresql restarts and starts them again in the background.
# A restart_services at the same time then fails. So: stop them first, then restart postgresql. The caller starts them after it.
restart_postgresql_alone() {
    local service
    for service in $SERVICES; do rc-service --ifstarted "$service" stop >/dev/null; done
    rc-service postgresql restart
}

# Nightly OS update. Alpine has no stable auto-update tool and apk restarts nothing, so restart the services here.
# claude-code stays on its pinned version (claude-code=<version> in /etc/apk/world).
cmd_os_upgrade() {
    local before after
    load_env
    before="$(apk info -v | sort | md5sum)"
    ensure_runtime
    apk upgrade -q
    after="$(apk info -v | sort | md5sum)"
    if [ "$before" = "$after" ]; then
        log "No package changed"
        return 0
    fi
    log "Packages changed: restarting postgresql, tatl-web and tatl-worker"
    restart_postgresql_alone
    restart_quiet
    wait_healthy || die "Tatl is not healthy after the OS update. Logs: /var/log/tatl/web.log, /var/log/tatl/worker.log"
}

# Replaces the OTEL_EXPORTER_OTLP_ lines of FILE. cat > keeps the owner and the mode of the file.
rewrite_otel() {
    local file="$1" endpoint="$2" headers="$3" tmp
    tmp="$(umask 077 && mktemp "$(dirname "$file")/.otel.XXXXXX")"
    grep -v '^OTEL_EXPORTER_OTLP_' "$file" > "$tmp" || true
    if [ -n "$endpoint" ]; then
        printf "OTEL_EXPORTER_OTLP_ENDPOINT='%s'\nOTEL_EXPORTER_OTLP_PROTOCOL='http/protobuf'\n" "$endpoint" >> "$tmp"
        if [ -n "$headers" ]; then printf "OTEL_EXPORTER_OTLP_HEADERS='%s'\n" "$headers" >> "$tmp"; fi
    fi
    cat "$tmp" > "$file"
    rm -f "$tmp"
}

# The outbound firewall rejects private addresses. An OTLP endpoint on the LAN (an IPv4 literal) gets an accept rule.
# shortcut: only IPv4 literals, a host name on a private address stays blocked. Upgrade when someone needs it.
cmd_otel_firewall() {
    local endpoint rest host port
    endpoint="$(sed -n "s/^OTEL_EXPORTER_OTLP_ENDPOINT='\(.*\)'\$/\1/p" "$ENV_FILE" 2>/dev/null || true)"
    rm -f "$OTEL_FIREWALL"
    [ -n "$endpoint" ] || return 0
    rest="${endpoint#*://}"; rest="${rest%%/*}"
    host="${rest%%:*}"
    case "$rest" in *:*) port="${rest##*:}" ;; *) if [ "${endpoint%%://*}" = https ]; then port=443; else port=80; fi ;; esac
    [[ "$host" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] && [[ "$port" =~ ^[0-9]+$ ]] || return 0
    mkdir -p /etc/nftables.d
    # Loaded before tatl.nft (name order), so the accept comes before its reject.
    printf '# Written by tatl.sh otel\ntable inet filter {\n\tchain output {\n\t\tip daddr %s tcp dport %s accept comment "OTLP endpoint"\n\t}\n}\n' "$host" "$port" > "$OTEL_FIREWALL"
}

cmd_otel() {
    local endpoint="${1:-}" headers="${TATL_OTLP_HEADERS:-}"
    [ -n "$endpoint" ] || die "usage: tatl-otel <endpoint|off>, for example tatl-otel http://192.168.1.60:4318 (headers: TATL_OTLP_HEADERS in the environment)"
    load_env
    if [ "$endpoint" = off ]; then
        endpoint=""
    else
        [[ "$endpoint" =~ ^https?://[^[:space:]\']+$ ]] || die "the endpoint must be an http:// or https:// URL without a single quote"
        # Keep the current headers unless new ones are given.
        if [ -z "$headers" ]; then headers="${OTEL_EXPORTER_OTLP_HEADERS:-}"; fi
        case "$headers" in *"'"* | *$'\n'*) die "the headers must not contain a single quote or a line break" ;; esac
    fi
    rewrite_otel "$ENV_FILE" "$endpoint" "$headers"
    rewrite_otel "$WORKER_ENV_FILE" "$endpoint" "$headers"
    cmd_otel_firewall
    rc-service nftables restart >/dev/null
    cmd_restart
    if [ -n "$endpoint" ]; then log "Telemetry goes to $endpoint"; else log "Telemetry is off"; fi
}

cmd_restart() {
    load_env
    restart_services
    wait_healthy || die "tatl-web or tatl-worker is not healthy. Logs: /var/log/tatl/web.log, /var/log/tatl/worker.log"
}

cmd_status() {
    local service
    load_env
    echo "release:  $(current_version)"
    for service in $SERVICES postgresql; do rc-service "$service" status || true; done
    echo "health:   $(curl -sS "http://127.0.0.1:${TATL_PORT:-8080}/health" || echo unreachable)"
    # shellcheck disable=SC2012 # ls -t sorts by time
    echo "backup:   $(ls -1t "$BACKUP_DIR" 2>/dev/null | head -n 1)"
    echo "OAuth callback: https://${TATL_HOSTNAME:-<host>}/signin-github"
}

main() {
    local cmd
    cmd="$(basename "$0")"
    case "$cmd" in
        tatl-*) cmd="${cmd#tatl-}" ;;
        *) cmd="${1:-}"; shift || true ;;
    esac
    case "$cmd" in
        check) check_tarball "${1:?usage: tatl.sh check <tarball>}"; log "Release $RELEASE_VERSION passed the checks" ;;
        runtime) ensure_runtime ;;
        release) cmd_update --from "${1:?usage: tatl.sh release <tarball>}" ;;
        update) cmd_update "$@" ;;
        tools) install_tools "${1:?usage: tatl.sh tools <release-dir>}" ;;
        rollback) cmd_rollback ;;
        backup) cmd_backup ;;
        os-upgrade) cmd_os_upgrade ;;
        restart) cmd_restart ;;
        otel) cmd_otel "$@" ;;
        otel-firewall) cmd_otel_firewall ;;
        status) cmd_status ;;
        *) die "usage: tatl.sh <check|runtime|release|update|tools|rollback|backup|os-upgrade|otel|otel-firewall|restart|status> [args]" ;;
    esac
}
main "$@"
