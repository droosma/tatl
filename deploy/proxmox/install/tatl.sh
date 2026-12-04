#!/usr/bin/env bash
# Tatl operations inside the LXC. Installed as /usr/local/lib/tatl/tatl.sh. tatl-install.sh uses it.
# Run it as: tatl.sh <check|runtime|release|update|restart|status> [args], or through the link tatl-status.
#
#   tatl.sh check <tarball>     checks <tarball>.sha256, then VERSION against the file name (nothing is installed)
#   tatl.sh runtime             installs the .NET runtime of this release
#   tatl.sh release <tarball>   checks the tarball, installs the release, migrates, switches and restarts
#   tatl.sh update --from <tarball>   the same as release, for the host's --update (link: tatl-update)
#   tatl.sh restart             restarts both services and waits until they are healthy
#   tatl.sh status              release, services, /health, newest backup, the OAuth callback URL
# There is no download code: the host pushes the tarball and its .sha256 into the LXC.
set -euo pipefail

ROOT=/opt/tatl
ENV_FILE=/etc/tatl/tatl.env
MIGRATE_ENV=/etc/tatl/migrate.env
BACKUP_DIR=/var/backups/tatl
LIB_DIR=/usr/local/lib/tatl
COMMANDS="status update"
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
    for script in tatl.sh tatl-install.sh; do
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

# /health is 200 on loopback and the worker is started.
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

cmd_release() {
    local tarball="$1" new
    load_env
    check_tarball "$tarball"
    new="$RELEASE_VERSION"
    WORK="$(mktemp -d)"
    trap 'rm -rf "$WORK"' EXIT
    log "Installing release $new"
    tar -xzf "$tarball" -C "$WORK"
    mkdir -p "$ROOT/releases"
    rm -rf "${ROOT:?}/releases/$new"
    mv "$WORK" "$ROOT/releases/$new"
    chown -R root:root "$ROOT/releases/$new"
    chmod -R u=rwX,go=rX "$ROOT/releases/$new"
    chmod 0755 "$ROOT/releases/$new/efbundle"
    install_tools "$ROOT/releases/$new"
    ensure_runtime
    log "Applying database migrations"
    migrate "$new"
    grant_app_role
    switch_to "$new"
    restart_services
    wait_healthy || die "release $new is not healthy. Logs: /var/log/tatl/web.log, /var/log/tatl/worker.log"
    log "Tatl $new is running and healthy"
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
        release) cmd_release "${1:?usage: tatl.sh release <tarball>}" ;;
        update) [ "${1:-}" = --from ] || die "usage: tatl-update --from <tarball>"; cmd_release "${2:?usage: tatl-update --from <tarball>}" ;;
        restart) cmd_restart ;;
        status) cmd_status ;;
        *) die "usage: tatl.sh <check|runtime|release|update|restart|status> [args]" ;;
    esac
}
main "$@"
