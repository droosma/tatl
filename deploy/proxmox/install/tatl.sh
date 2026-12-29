#!/usr/bin/env bash
# Tatl operations inside the LXC. Installed as /usr/local/lib/tatl/tatl.sh. tatl-install.sh uses it.
# Run it as: tatl.sh <check|runtime|release|update|restart|status> [args], or through a link such as update or tatl-status.
#
#   tatl.sh check <tarball> [--skip-provenance]   checks <tarball>.sha256, VERSION and the architecture against the file name, then the build
#                               provenance in <tarball>.sigstore.json (nothing is installed)
#   tatl.sh runtime             installs the .NET runtime of this release
#   tatl.sh release <tarball> [--skip-provenance]   the same as update --from (tatl-install.sh uses it)
#   tatl.sh update [--version <vX.Y.Z>] [--skip-provenance]   (update, tatl-update) installs the newest release from GitHub:
#                               download into a root-only temporary folder, the checks below, a quiet wait, a backup, then
#                               the release command of the tatl.sh in the checked tarball. Output also goes to
#                               /var/log/tatl/update.log. A closed terminal stops it before the release step; from that step
#                               on it goes to its end, also after Ctrl-C. TATL_RELEASE_URL replaces https://github.com/<repo>/releases.
#   tatl.sh update --from <tarball> [--skip-provenance]   checks, installs, migrates, switches, restarts, waits up to 90 s for
#                               /health. When it is not healthy: switches back to the previous release and exits 1.
#   tatl.sh rollback            (tatl-rollback) switches to the previous release; run it again to switch forward
#   tatl.sh backup              (tatl-backup) pg_dump and a tar of /etc/tatl in /var/backups/tatl, keeps 14 of each
#   tatl.sh wait-quiet [seconds] (tatl-wait-quiet) waits until no recording, pipeline job or side request runs, with a
#                               progress line; exit 0 when quiet, 1 with the list of the recordings that are not Done,
#                               2 when the query itself failed (for example the database is down).
#                               Default 500 seconds, 0: one check. update runs it before and after the backup.
#   tatl.sh os-upgrade          (tatl-os-upgrade) apk upgrade, restarts the services when a package changed
#   tatl.sh tools <release-dir> installs the scripts and services of a release folder
#   tatl.sh requests            (the service tatl-requests) runs update when the web host leaves the empty file
#                               /var/lib/tatl/requests/update. It runs until it is stopped.
#   tatl.sh otel <endpoint|off>  (tatl-otel) sets or clears the OTLP endpoint in both env files, then restarts. The headers
#                               come from TATL_OTLP_HEADERS (never an argument); without it the current headers stay.
#   tatl.sh otel-firewall       writes the nftables rule that lets the services reach a private OTLP endpoint (no reload)
#   tatl.sh restart             restarts both services and waits until they are healthy
#   tatl.sh status              release, services, /health, newest backup, the OAuth callback URL (after the host name
#                               is saved, for an install that is set up in the browser)
#   tatl.sh setup [--reopen]    (tatl-setup) only for an install that is set up in the browser: makes a new key, valid for
#                               24 hours, and prints the link. A setup that is done is opened again only after a question,
#                               or with --reopen. --unless-done (the installer) leaves it closed without a question.
# A release comes from GitHub (update) or as a file with its .sha256 and its .sigstore.json next to it.
# A container without the update command runs this file once from GitHub, with tatl-update as $0 (README.md).
# Every release is checked before anything in it runs:
#   1. checksum:   <tarball>.sha256 must be there and match.
#   2. version:    VERSION in the tarball must match the file name tatl-<version>-<rid>.tar.gz, and <rid> must be
#                  the one of this machine (uname -m).
#   3. provenance: cosign checks <tarball>.sigstore.json, the GitHub build provenance attestation (verify_provenance).
# --skip-provenance skips step 3 only and prints a warning. Use it only for a tarball that you checked yourself
# (a test tarball) or for releases up to v0.2.2, which have no bundle.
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
TATL_REPO="${TATL_REPO:-droosma/tatl}"
TATL_RELEASE_URL="${TATL_RELEASE_URL:-https://github.com/$TATL_REPO/releases}"
UPDATE_WAIT="${TATL_UPDATE_WAIT:-500}"
UPDATE_LOG=/var/log/tatl/update.log
UPDATE_LOCK=/run/tatl-update.lock
UPDATE_STATE=/var/lib/tatl/update-state.json
UPDATE_ERROR=""
REQUESTS=/var/lib/tatl/requests
REQUEST_MAX_AGE=120 # the web host gives up after 2 minutes too
COMMANDS="update rollback status backup wait-quiet os-upgrade otel setup"
SERVICES="tatl-web tatl-worker"
# The ASP.NET Core runtime of this release, from the Alpine stable repositories. The only place that names it.
RUNTIME_PACKAGE=aspnetcore10-runtime
OIDC_ISSUER=https://token.actions.githubusercontent.com
# Always the full path: the PATH of 'pct exec' has no /usr/local/bin.
COSIGN=/usr/local/bin/cosign
# cosign 2.6.6 (https://github.com/sigstore/cosign/releases/tag/v2.6.6, cosign_checksums.txt): the same pin as Squirrel.
COSIGN_URL=https://github.com/sigstore/cosign/releases/download/v2.6.6
COSIGN_SHA256_AMD64=5fa3aa8eb78b8bdb29f129ee080a7581b411fa2240e270174f8b0ce18ef78905
COSIGN_SHA256_ARM64=542d347f063b024a68bdf6f84927f5093b9684c843021a04b0ecdf2fef9e39d7

die() {
    echo "error: $*" >&2 || true
    if [ -n "$UPDATE_ERROR" ]; then { printf '%s' "$*" > "$UPDATE_ERROR"; } 2>/dev/null || true; fi
    exit 1
}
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

machine_rid() {
    case "$(uname -m)" in
        x86_64) echo linux-musl-x64 ;;
        aarch64) echo linux-musl-arm64 ;;
        *) die "no Tatl release for $(uname -m)" ;;
    esac
}

# The checksum, then VERSION and the runtime id of this machine against the file name tatl-<version>-<rid>.tar.gz,
# then the build provenance. Sets RELEASE_VERSION.
# <skip> is 0 or 1: 1 skips only the provenance check, with a warning. Only reads VERSION: nothing in the tarball runs
# before the checks.
check_tarball() {
    local tarball="$1" skip="$2" name rid
    [ -f "$tarball" ] || die "$tarball does not exist"
    verify_checksum "$tarball"
    RELEASE_VERSION="$(tar -xzf "$tarball" -O VERSION 2>/dev/null)" || die "$tarball has no VERSION file"
    case "$RELEASE_VERSION" in "" | *[!A-Za-z0-9._+-]*) die "the tarball has an invalid VERSION '$RELEASE_VERSION'" ;; esac
    name="$(basename "$tarball")"
    case "$name" in
        "tatl-$RELEASE_VERSION-"*.tar.gz) ;;
        *) die "$name does not match its VERSION $RELEASE_VERSION" ;;
    esac
    rid="$(machine_rid)"
    [ "$name" = "tatl-$RELEASE_VERSION-$rid.tar.gz" ] \
        || die "$name is not the release for this machine: $(uname -m) needs tatl-$RELEASE_VERSION-$rid.tar.gz"
    if [ "$skip" = 1 ]; then
        echo "warning: --skip-provenance: the build provenance of $name is not checked" >&2
    else
        verify_provenance "$tarball" "$RELEASE_VERSION"
    fi
}

# Downloads <url> and installs it as <dest> (root, 0755) only when its SHA-256 is <sha>. Fails closed. Does nothing when <dest> already matches.
install_pinned() {
    local url="$1" sha="$2" dest="$3" tmp have
    if [ -x "$dest" ] && [ "$(sha256sum "$dest" | cut -d ' ' -f 1)" = "$sha" ]; then return 0; fi
    tmp="$(mktemp)"
    if ! curl -fsSL --retry 3 --max-time 300 -o "$tmp" "$url"; then rm -f "$tmp"; die "download of $url failed"; fi
    have="$(sha256sum "$tmp" | cut -d ' ' -f 1)"
    if [ "$have" != "$sha" ]; then rm -f "$tmp"; die "SHA-256 of $url is $have, expected $sha"; fi
    install -o root -g root -m 0755 "$tmp" "$dest"
    rm -f "$tmp"
}

# cosign: the pin of this machine (uname -m) decides the asset.
ensure_cosign() {
    case "$(uname -m)" in
        x86_64) install_pinned "$COSIGN_URL/cosign-linux-amd64" "$COSIGN_SHA256_AMD64" "$COSIGN" ;;
        aarch64) install_pinned "$COSIGN_URL/cosign-linux-arm64" "$COSIGN_SHA256_ARM64" "$COSIGN" ;;
        *) die "no cosign binary for $(uname -m)" ;;
    esac
}

# Installs the download and check tools when they are missing (the first check runs this before the cosign download).
need_tools() {
    local missing=""
    command -v curl >/dev/null || missing="$missing curl"
    [ -f /etc/ssl/certs/ca-certificates.crt ] || missing="$missing ca-certificates"
    if [ -n "$missing" ]; then
        log "Installing$missing"
        apk update -q
        # shellcheck disable=SC2086 # one package name per word
        apk add -q $missing
    fi
    ensure_cosign
}

# The build provenance check. cosign verifies the Sigstore bundle against the Sigstore public-good trust root
# (from its TUF repository): the certificate chain (Fulcio), the transparency log entry (Rekor), the signature over the
# in-toto statement, the SHA-256 of the tarball in the statement's subjects, the SLSA provenance v1 predicate type, and
# the certificate identity: this repository's release workflow at the tag of this version, from the GitHub Actions issuer.
# --new-bundle-format: the legacy JSON bundle path of cosign before 2.6.5 had an identity bypass (GHSA-fx35-mq7g-6g98).
verify_provenance() {
    local tarball="$1" version="$2" bundle="$1.sigstore.json" identity out
    identity="https://github.com/droosma/tatl/.github/workflows/release.yml@refs/tags/v$version"
    [ -f "$bundle" ] || die "$bundle is missing: the build provenance cannot be checked"
    need_tools
    log "Checking the build provenance of $(basename "$tarball")"
    if ! out="$(HOME="${HOME:-/root}" "$COSIGN" verify-blob-attestation --new-bundle-format --bundle "$bundle" --type slsaprovenance1 \
        --certificate-oidc-issuer "$OIDC_ISSUER" --certificate-identity "$identity" "$tarball" 2>&1)"; then
        printf '%s\n' "$out" | tail -n 5 >&2
        die "$tarball has no valid build provenance from $identity"
    fi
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
    # In /usr/bin: the PATH of 'pct enter' and 'pct exec' has no /usr/local/bin.
    ln -sfn "$LIB_DIR/tatl.sh" /usr/bin/update
    ln -sfn "$LIB_DIR/tatl.sh" /usr/bin/tatl-setup
}

setup_console() {
    local source="$1/deploy/proxmox/install"
    { mkdir -p "$LIB_DIR" \
        && install -m 0755 "$source/console-login" "$LIB_DIR/console-login" \
        && install -m 0755 "$source/tatl-console.initd" /etc/init.d/tatl-console \
        && rc-update add tatl-console default >/dev/null \
        && rc-service tatl-console restart; } \
        || echo "warning: the console of the container still asks for a login. Everything else goes on" >&2
}

# The folder of the web host for its requests, and the service that acts on them.
setup_requests() {
    local source="$1/deploy/proxmox/install"
    { mkdir -p "$REQUESTS" \
        && chown root:tatl "$REQUESTS" \
        && chmod 0770 "$REQUESTS" \
        && install -m 0755 "$source/tatl-requests.initd" /etc/init.d/tatl-requests \
        && rc-update add tatl-requests default >/dev/null \
        && rc-service tatl-requests restart; } \
        || echo "warning: an update cannot be started from the app. Everything else goes on" >&2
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
install_release() {
    local from="$1" skip="$2" new old
    load_env
    check_tarball "$from" "$skip"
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

# The tag of the newest release: follows the redirect of /releases/latest. No API call, no jq.
latest_tag() {
    local answer code url
    answer="$(curl -sSL --max-time 60 -o /dev/null -w '%{http_code} %{url_effective}' "$TATL_RELEASE_URL/latest")" \
        || die "cannot reach $TATL_RELEASE_URL. Nothing changed. Check the network of the container, then run update again"
    code="${answer%% *}"
    url="${answer#* }"
    [ "$code" = 200 ] \
        || die "$TATL_RELEASE_URL/latest answered HTTP $code. Nothing changed. Run update again later"
    case "$url" in
        */releases/tag/*) echo "${url##*/releases/tag/}" ;;
        *) die "no newest release at $TATL_RELEASE_URL/latest (it leads to $url). Nothing changed. Run update again later" ;;
    esac
}

check_tag() {
    [[ "$1" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "'$1' is not a release tag vMAJOR.MINOR.PATCH. Nothing changed"
}

# The tarball of this machine, its .sha256 and its .sigstore.json of <tag>, into <dir>. <skip> 1: a release without
# the .sigstore.json is accepted.
fetch_release() {
    local tag="$1" dir="$2" skip="$3" rid name suffix code url
    rid="$(machine_rid)"
    name="tatl-${tag#v}-$rid.tar.gz"
    log "Downloading release $tag"
    for suffix in "" .sha256 .sigstore.json; do
        url="$TATL_RELEASE_URL/download/$tag/$name$suffix"
        if code="$(curl -fsSL --retry 1 --connect-timeout 30 --speed-limit 1 --speed-time 60 --max-time 600 \
            -w '%{http_code}' -o "$dir/$name$suffix" "$url")"; then
            continue
        fi
        if [ "$code/$suffix/$skip" = 404/.sigstore.json/1 ]; then continue; fi
        case "$code" in
            404) die "the release $tag has no $name$suffix, the file for this machine ($(uname -m)). Nothing changed. Run update again later, or pick another release with update --version <tag>" ;;
            000 | 2*) die "the download of $url failed. Nothing changed. Check the network of the container, then run update again" ;;
            *) die "the download of $url failed with HTTP $code. Nothing changed. Run update again later" ;;
        esac
    done
}

# Standard output and error go to the terminal and to the log. tee ignores Ctrl-C and the signals of a closed terminal and
# goes on with the log when nobody reads the terminal, so no command of the update dies on its output.
# File descriptor 3 stays the terminal.
open_update_log() {
    mkdir -p "$(dirname "$UPDATE_LOG")"
    (umask 077 && : >> "$UPDATE_LOG")
    exec 3>&1
    exec > >(trap '' HUP INT TERM PIPE; exec tee -a -i "$UPDATE_LOG" 9>&-) 2>&1
    TEE_PID=$!
}

json_text() {
    local text="$1"
    text="${text//\\/\\\\}"
    text="${text//\"/\\\"}"
    text="${text//$'\t'/\\t}"
    text="${text//$'\n'/ }"
    printf '%s' "$text" | tr -d '\000-\037\177'
}

json_value() { if [ -n "$1" ]; then printf '"%s"' "$(json_text "$1")"; else printf null; fi; }

write_update_state() {
    local tmp="" stat
    if stat="$(cat "/proc/$$/stat")" \
        && stat="$(echo "${stat##*) }" | cut -d ' ' -f 20)" \
        && tmp="$(mktemp "$UPDATE_STATE.XXXXXX")" \
        && printf '{"state":"%s","step":%s,"from":%s,"to":%s,"message":%s,"at":"%s","pid":%s,"start":%s}\n' \
            "$1" "$(json_value "$2")" "$(json_value "$UPDATE_FROM")" "$(json_value "$UPDATE_TO")" "$(json_value "${3:-}")" \
            "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$$" "$stat" > "$tmp" \
        && chown root:root "$tmp" && chmod 0644 "$tmp" && mv -f "$tmp" "$UPDATE_STATE"; then
        return 0
    fi
    if [ -n "$tmp" ]; then rm -f "$tmp" || true; fi
    echo "warning: the state of the update could not be written to $UPDATE_STATE. The update goes on" >&2 || true
}

# A path or a quote cannot take a capital: such a line gets words in front.
sentence() {
    case "${1%% *}" in
        */* | [!A-Za-z]*) printf 'The update failed: %s' "$1" ;;
        *) printf '%s' "${1^}" ;;
    esac
}

# Removes the download, then waits until tee has written the last lines.
end_update() {
    local status=$? message
    if [ "$status" = 0 ] && [ "$UPDATE_DONE" = 1 ]; then
        write_update_state "done" ""
    else
        message="$(cat "$UPDATE_ERROR" 2>/dev/null || true)"
        write_update_state failed "" "$(sentence "${message:-the update stopped before its end. Log: $UPDATE_LOG}")"
    fi
    rm -rf "${DOWNLOAD:-}"
    rm -f "$UPDATE_ERROR"
    if [ -n "${TEE_PID:-}" ]; then
        exec >&3 2>&3
        wait "$TEE_PID" || true
    fi
}

update_hung_up() { die "the terminal closed: the update stops, nothing changed"; }

# update without a file: <tag or empty for the newest> <skip>.
update_from_github() {
    local tag="$1" skip="$2" old new tarball status=0 notice output reason flags=()
    [ "$(id -u)" = 0 ] || die "only root can update Tatl: run update as root, for example with 'pct enter <ctid>'"
    [ -L "$ROOT/current" ] || die "Tatl is not installed here: $ROOT/current is missing"
    exec 9>"$UPDATE_LOCK"
    flock -n 9 || die "another update runs already. Wait until it ends"
    UPDATE_FROM="$(current_version)"
    UPDATE_TO=""
    UPDATE_DONE=0
    UPDATE_ERROR="$UPDATE_LOCK.error"
    rm -f "$UPDATE_ERROR"
    trap end_update EXIT
    trap update_hung_up HUP
    # An older result must not stay when this update cannot write its own.
    rm -f "$UPDATE_STATE" 2>/dev/null || true
    write_update_state running checking
    open_update_log
    echo "--- update $(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$UPDATE_LOG"
    if [ -z "$tag" ]; then tag="$(latest_tag)"; fi
    check_tag "$tag"
    old="$UPDATE_FROM"
    new="${tag#v}"
    UPDATE_TO="$new"
    if [ "$new" = "$old" ]; then
        log "Tatl $old is already the current release. Nothing changed"
        UPDATE_DONE=1
        return 0
    fi
    echo "release: $old -> $new"
    DOWNLOAD="$(mktemp -d)"
    fetch_release "$tag" "$DOWNLOAD" "$skip"
    tarball="$DOWNLOAD/tatl-$new-$(machine_rid).tar.gz"
    check_tarball "$tarball" "$skip"
    tar -xzf "$tarball" -O deploy/proxmox/install/tatl.sh > "$DOWNLOAD/tatl.sh" 2>/dev/null \
        || die "the release $new has no deploy/proxmox/install/tatl.sh. Nothing changed"
    write_update_state running waiting
    log "Waiting until Tatl is quiet (up to $UPDATE_WAIT s)"
    cmd_wait_quiet "$UPDATE_WAIT" || die "Tatl is not quiet: nothing changed. Run update again later"
    write_update_state running saving
    log "Backing up"
    # Not in a condition: there bash ignores set -e, and a failed pg_dump would pass.
    set +e
    (set -e; cmd_backup)
    status=$?
    set -e
    [ "$status" = 0 ] || die "the backup failed: nothing changed"
    cmd_wait_quiet 0 || die "work started during the backup: nothing changed. Run update again later"

    notice="==> Installing Tatl $new. From here on the update goes to its end, also when this terminal closes."
    # Ignored signals stay ignored in the release command, so its switch back runs too.
    trap '' HUP INT TERM
    sleep 0.2 # tee writes the lines before this one first
    (trap '' PIPE; echo "$notice" >&3) 2>/dev/null || die "nobody reads the output: the update stops, nothing changed"
    echo "$notice" >> "$UPDATE_LOG"
    if [ "$skip" = 1 ]; then flags=(--skip-provenance); fi
    write_update_state running installing
    # Without the lock and the terminal: the services that it restarts must not keep them.
    # In its own session: openrc-run and psql set their own SIGINT handlers, so Ctrl-C must not reach them.
    output="$DOWNLOAD/release.out"
    setsid bash "$DOWNLOAD/tatl.sh" release "$tarball" "${flags[@]}" 2>&1 3>&- 9>&- \
        | (trap '' PIPE; exec tee -i "$output" 3>&- 9>&-) || status=${PIPESTATUS[0]}
    if [ "$status" != 0 ]; then
        # The release command is the one of the new release: only its exit status, the current release and its error lines count.
        notice="The log is $UPDATE_LOG on the server."
        if grep -q '^error: release .* is not healthy either$' "$output"; then
            die "Tatl $new did not start well. I went back to $old, but it did not start well either. $notice"
        fi
        if grep -q '^error: release .* is not healthy, switching back to ' "$output" && [ "$(current_version)" = "$old" ]; then
            die "Tatl $new did not start well, so I went back to $old. $notice"
        fi
        reason="$(sed -n 's/^error: //p' "$output" | tail -n 1)"
        reason="${reason:-the update to $new failed}"
        die "${reason%.}. $notice"
    fi
    UPDATE_DONE=1
    log "Tatl $(current_version) runs. Go back to $old with: /usr/local/bin/tatl-rollback"
}

cmd_update() {
    local from="" tag="" skip=0 usage="usage: update [--version <vX.Y.Z> | --from <tarball>] [--skip-provenance]"
    while [ $# -gt 0 ]; do
        case "$1" in
            --from) from="${2:?--from needs a path}"; shift 2 ;;
            --version) tag="${2:?--version needs a tag}"; shift 2 ;;
            --skip-provenance) skip=1; shift ;;
            *) die "$usage" ;;
        esac
    done
    if [ -z "$from" ]; then
        update_from_github "$tag" "$skip"
        return
    fi
    [ -z "$tag" ] || die "$usage"
    install_release "$from" "$skip"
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

# The number of recordings, pipeline jobs and side requests that still run. update runs this check
# before the migration, on the old schema. Change the query when those tables or states change.
quiet_busy_count() {
    su -s /bin/sh postgres -c "psql -d tatl -Atc \"select (select count(*) from recordings where state in ('Uploaded','Queued','Converting','Transcribing','Correcting','Writing','Finalizing')) + (select count(*) from pipeline_jobs where status in ('Pending','Leased')) + (select count(*) from side_requests where status in ('Pending','Leased','Running'))\""
}

# The recordings that are not Done, one per line.
quiet_pending_recordings() {
    su -s /bin/sh postgres -c "psql -d tatl -Atc \"select title || ' [' || state || ']' from recordings where state <> 'Done'\""
}

# wait-quiet [seconds]: waits until Tatl is quiet, with a progress line every 10 s. 0 seconds: one check.
# Exit 0 when quiet; exit 1 with the list of the recordings that are not Done; exit 2 when the query itself
# failed and no valid count was read before the wait ended (a failed query is not a busy count).
cmd_wait_quiet() {
    local seconds="${1:-500}" busy waited step query_failed=0
    case "$seconds" in '' | *[!0-9]*) die "usage: tatl.sh wait-quiet [seconds]" ;; esac
    waited=0
    while true; do
        if busy="$(quiet_busy_count)"; then
            query_failed=0
            if [ "$busy" = 0 ]; then
                log "Tatl is quiet: no recording, pipeline job or side request runs"
                return 0
            fi
        else
            # A failed query (psql error, PostgreSQL down, renamed table) is not a busy count: keep
            # waiting for a valid one until the wait ends.
            query_failed=1
            busy=""
        fi
        if [ "$waited" -ge "$seconds" ]; then break; fi
        if [ "$query_failed" = 1 ]; then
            log "The quiet query failed: ${waited}s of ${seconds}s"
        else
            log "Still busy (${busy:-unknown}): ${waited}s of ${seconds}s"
        fi
        step=$((seconds - waited))
        if [ "$step" -gt 10 ]; then step=10; fi
        sleep "$step"
        waited=$((waited + step))
    done
    if [ "$query_failed" = 1 ]; then
        echo "error: the quiet check failed: the busy count could not be read after $seconds s" >&2
        return 2
    fi
    echo "Not quiet after $seconds s: Recordings that are not Done:" >&2
    quiet_pending_recordings >&2 || true
    return 1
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

# The web host writes into the folder: nothing in it is read or followed, only the name, the kind and the time count.
drop_request() {
    if [ -d "$1" ] && [ ! -L "$1" ]; then
        # As tatl: root must not walk a tree that the web host can change meanwhile.
        su -s /bin/sh tatl -c "chmod -R u+rwx -- \"\$1\"; rm -rf -- \"\$1\"" sh "$1" || true
    else
        rm -f -- "$1" || true
    fi
}

# True when the update with process id <pid> has written a state. <before> is the state from before its start.
update_reported() {
    local now
    now="$(cat "$UPDATE_STATE" 2>/dev/null)" || return 1
    [ "$now" != "$2" ] && [[ "$now" == *"\"pid\":$1,"* ]]
}

# True when the update with process id <pid> has the lock open. One that did not get the lock ends at once.
holds_lock() { [ "$(readlink "/proc/$1/fd/9" 2>/dev/null)" = "$UPDATE_LOCK" ]; }

# run_request update: starts it in its own session, so that it survives a stop of this service. The request file goes
# away when the first state is there, when the command has ended, or when the update runs for 10 s without a state
# (a full disk): the web host does not say that such an update did not start.
run_request() {
    local before pid ticks=0
    before="$(cat "$UPDATE_STATE" 2>/dev/null || true)"
    # A shell without job control ignores SIGINT and SIGQUIT in the background: the update must not inherit that.
    (
        trap - INT QUIT
        cd /
        exec env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root setsid "/usr/bin/$1"
    ) </dev/null &
    pid=$!
    until update_reported "$pid" "$before" || ! kill -0 "$pid" 2>/dev/null; do
        sleep 0.2
        ticks=$((ticks + 1))
        if [ "$ticks" -ge 50 ] && holds_lock "$pid"; then
            log "The update runs and has written no state: removing the request"
            break
        fi
    done
    drop_request "$REQUESTS/$1"
}

handle_requests() {
    local entry info
    for entry in "$REQUESTS"/*; do
        info="$(stat -c '%Y %F' "$entry" 2>/dev/null)" || continue
        if [ "${entry##*/}" != update ] || [ "${info#* }" != "regular empty file" ]; then
            printf '==> Removing %q: it is not a request\n' "${entry##*/}"
            drop_request "$entry"
        elif [ $(($(date +%s) - ${info%% *})) -gt "$REQUEST_MAX_AGE" ]; then
            log "Removing an update request that is too old"
            drop_request "$entry"
        else
            log "$(date -u +%Y-%m-%dT%H:%M:%SZ) the web host asks for an update"
            run_request update
        fi
    done
}

cmd_requests() {
    shopt -s nullglob dotglob
    while true; do
        handle_requests
        sleep 2
    done
}

# The first IPv4 address of the container, or nothing.
container_address() {
    ip -4 -o addr show scope global 2>/dev/null | sed -n 's/.* inet \([0-9.]*\)\/.*/\1/p' | head -n 1
}

# The app makes the key and prints only the key: it is never in an argument. It runs as the user of the web service,
# with the config of the web service in its environment. Exit 2: the setup is done and --reopen is not given.
new_setup_key() {
    (cd "$ROOT/current/app" && timeout 60 su -s /bin/sh tatl -c "exec dotnet Tatl.Host.dll setup-key $*")
}

cmd_setup() {
    local usage="usage: tatl-setup [--reopen]" reopen=0 unless_done=0 address key status=0 answer arg
    local opens="This Tatl is set up. A new setup opens it again: until the setup is done, the public address does not work, only visits from your home network do. The person who signs in at the end becomes an admin. Recordings and settings stay."
    for arg in "$@"; do
        case "$arg" in
            --reopen) reopen=1 ;;
            --unless-done) unless_done=1 ;;
            *) die "$usage" ;;
        esac
    done
    [ "$(id -u)" = 0 ] || die "only root can run tatl-setup: run it as root, for example with 'pct enter <ctid>'"
    load_env
    if [ "${Setup__Enabled:-}" != true ] || [ -n "${Auth__GitHub__ClientId:-}" ]; then
        die "this Tatl has its settings in $ENV_FILE, so there is no setup in the browser. Change the values there, then run: bash $LIB_DIR/tatl.sh restart"
    fi
    address="$(container_address)"
    [ -n "$address" ] || die "this container has no IPv4 address, so there is no link to print. Nothing changed. Run tatl-setup again when it has one"
    if [ "$reopen" = 1 ]; then key="$(new_setup_key --reopen)" || status=$?; else key="$(new_setup_key)" || status=$?; fi
    if [ "$status" = 2 ]; then
        if [ "$unless_done" = 1 ]; then
            echo "    The setup is done. To open it again: tatl-setup"
            return 0
        fi
        if [ ! -t 0 ]; then die "$opens Nothing changed. To do this without a terminal: tatl-setup --reopen"; fi
        echo "$opens"
        read -r -p "Open the setup again? [y/N]: " answer || answer=""
        case "$answer" in
            y | Y | yes) ;;
            *)
                echo "Nothing changed"
                return 0
                ;;
        esac
        status=0
        key="$(new_setup_key --reopen)" || status=$?
    fi
    if [ "$status" != 0 ] || [ -z "$key" ]; then die "no setup key was made. Check '/usr/local/bin/tatl-status', then run tatl-setup again"; fi
    echo
    echo "Open this on your home network to finish (the key works for 24 hours):"
    echo
    echo "    http://$address:${TATL_PORT:-8080}/setup#key=$key"
    echo
}

cmd_status() {
    local service
    load_env
    echo "release:  $(current_version)"
    for service in $SERVICES postgresql; do rc-service "$service" status || true; done
    echo "health:   $(curl -sS "http://127.0.0.1:${TATL_PORT:-8080}/health" || echo unreachable)"
    # shellcheck disable=SC2012 # ls -t sorts by time
    echo "backup:   $(ls -1t "$BACKUP_DIR" 2>/dev/null | head -n 1)"
    echo "OAuth callback: $(callback_url)"
}

# The host name of an install that is set up in the browser is in the database.
callback_url() {
    local host="${TATL_HOSTNAME:-}"
    if [ -z "$host" ] && [ "${Setup__Enabled:-}" = true ]; then
        host="$(su -s /bin/sh postgres -c "psql -d tatl -Atc \"select value from server_settings where name = 'AllowedHosts'\"")" \
            || { echo "unknown: the database does not answer"; return; }
    fi
    if [ -n "$host" ]; then echo "https://$host/signin-github"; else echo "not known yet: finish the setup in the browser (tatl-setup)"; fi
}

main() {
    local cmd arg
    cmd="$(basename "$0")"
    case "$cmd" in
        tatl-*) cmd="${cmd#tatl-}" ;;
        update) ;;
        *) cmd="${1:-}"; shift || true ;;
    esac
    case "$cmd" in
        check)
            local tarball skip
            tarball="${1:?usage: tatl.sh check <tarball> [--skip-provenance]}"
            shift
            skip=0
            for arg in "$@"; do
                case "$arg" in --skip-provenance) skip=1 ;; *) die "usage: tatl.sh check <tarball> [--skip-provenance]" ;; esac
            done
            check_tarball "$tarball" "$skip"
            log "Release $RELEASE_VERSION passed the checks"
            ;;
        runtime) ensure_runtime ;;
        release)
            local tarball
            tarball="${1:?usage: tatl.sh release <tarball> [--skip-provenance]}"
            shift
            cmd_update --from "$tarball" "$@"
            ;;
        update) cmd_update "$@" ;;
        tools)
            install_tools "${1:?usage: tatl.sh tools <release-dir>}"
            setup_console "$1"
            setup_requests "$1"
            ;;
        requests) cmd_requests ;;
        rollback) cmd_rollback ;;
        backup) cmd_backup ;;
        wait-quiet) cmd_wait_quiet "$@" ;;
        os-upgrade) cmd_os_upgrade ;;
        restart) cmd_restart ;;
        otel) cmd_otel "$@" ;;
        otel-firewall) cmd_otel_firewall ;;
        status) cmd_status ;;
        setup) cmd_setup "$@" ;;
        *) die "usage: tatl.sh <check|runtime|release|update|tools|requests|rollback|backup|wait-quiet|os-upgrade|otel|otel-firewall|restart|status|setup> [args] (--skip-provenance only on check, release and update)" ;;
    esac
}
main "$@"
