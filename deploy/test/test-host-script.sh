#!/usr/bin/env bash
# Tests deploy/proxmox/ct/tatl.sh with stub pct, pveam, pvesh, pvesm, qm, id, uname and curl on the PATH.
# The guided install runs in a pseudo terminal (script -qec): every answer waits for its question in the
# output, so a line arrives only while its read is active and a secret typed with read -s stays hidden.
# No Proxmox, no Docker.
set -euo pipefail
cd "$(dirname "$0")/../.."
repo="$PWD"
script="$repo/deploy/proxmox/ct/tatl.sh"
fail() { echo "FAIL: $*" >&2; exit 1; }

T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir "$T/bin" "$T/rel"
export LOG="$T/calls.log" CURL_LOG="$T/curl.log" STUB_ROOT="$T/rel/site" STUB_RAW="$T/rel/raw"
for cmd in pct pveam pvesh; do
    cat > "$T/bin/$cmd" <<'S'
#!/usr/bin/env bash
echo "$(basename "$0") $*" >> "$LOG"
case "$(basename "$0") $1" in
    "pct list")
        # STUB_PCT_LIST replaces the whole list: the header and the rows, one line each. The default has
        # the header and the row of a real 'pct list': the Lock column is there and empty for most rows.
        if [ -n "${STUB_PCT_LIST:-}" ]; then printf '%b\n' "$STUB_PCT_LIST"; else
            printf 'VMID       Status     Lock         Name\n'
            printf '  9100       running          other\n'
        fi ;;
    "pct config")
        # STUB_TAGS: lines "<ctid> <tags>" (comma or semicolon separated, the form 'pct config' prints),
        # the tags of those containers.
        if [ -n "${STUB_TAGS:-}" ]; then
            while read -r id tags; do
                [ "$id" = "$2" ] && printf 'vmid: %s\nhostname: stub\ntags: %s\n' "$id" "$tags"
            done <<< "$STUB_TAGS"
        fi ;;
    "pveam list")
        # A real 'pveam list' prints a NAME SIZE header and one volume per line. STUB_PVEAM_LIST replaces
        # the whole list (header and rows, one line each); a header-only value offers no local template.
        if [ -n "${STUB_PVEAM_LIST:-}" ]; then printf '%b\n' "$STUB_PVEAM_LIST"; else
            printf 'NAME                                                        SIZE\n'
            printf 'local:vztmpl/alpine-3.23-default_20260101_amd64.tar.xz      4.4MB (4640768 bytes)\n'
        fi ;;
    "pveam available")
        # A real 'pveam available' prints a section, a name and an architecture column; the name holds
        # the architecture too. STUB_PVEAM_AVAILABLE replaces the whole list (header and rows, one line
        # each). The default is the real list of the Alpine 3.23 and 3.24 lines: arm64 has 3.24 only.
        if [ -n "${STUB_PVEAM_AVAILABLE:-}" ]; then printf '%b\n' "$STUB_PVEAM_AVAILABLE"; else
            printf 'section        name                                                        arch\n'
            printf 'system          alpine-3.23-default_20261105_amd64.tar.xz                    amd64\n'
            printf 'system          alpine-3.24-default_20261105_amd64.tar.xz                    amd64\n'
            printf 'system          alpine-3.24-default_20261105_arm64.tar.xz                    arm64\n'
        fi ;;
    "pvesh get") if [ "$2" = /cluster/nextid ]; then echo "${STUB_NEXTID:-9202}"; fi ;;
    "pct create")
        if [ -n "${STUB_CREATE_FAIL:-}" ]; then
            echo "pct create: unable to create the container (stub)" >&2; exit 1
        fi ;;
    "pct start")
        if [ -n "${STUB_START_FAIL:-}" ]; then
            echo "pct start: startup for container failed (stub)" >&2; exit 1
        fi ;;
    "pct exec")
        # Real pct exec opens a pseudo terminal when a standard stream is a terminal: a script in the container
        # then asks questions there, or the command dies with SIGHUP (129) when standard input has ended.
        # Fail like that and record it: run_tty fails on any record.
        if [ -t 0 ] || [ -t 1 ] || [ -t 2 ]; then echo "$*" >> "$LOG.tty"; exit 129; fi
        # Real pct exec has PATH=/sbin:/bin:/usr/sbin:/usr/bin: a bare tatl-* command is not found (exit 127).
        if printf '%s\n' "$*" | grep -Eq '(^|[ ;"'"'"'])tatl-(status|update|rollback|backup)( |$)'; then
            echo "pct exec: bare command, not in PATH=/sbin:/bin:/usr/sbin:/usr/bin: $*" >&2; exit 127
        fi
        # The installer of a browser install ends with the link of tatl-setup. The key is a false one.
        # STUB_NO_INSTALL_LINK: it has no link to print. STUB_INSTALL_FAIL: it fails before the end.
        # STUB_ADDRESS: the address of the container, "none" for a DHCP server that gives none.
        # STUB_SETUP_FAIL and STUB_SETUP_EMPTY: tatl-setup fails or prints no link.
        link="    http://${STUB_ADDRESS:-192.168.1.77}:8080/setup#key=FALSE-KEY-0000"
        case "$*" in
            *tatl-install.sh*)
                if [ -n "${STUB_INSTALL_FAIL:-}" ]; then echo "error: apk failed (stub)" >&2; exit 1; fi
                if grep -q "^TATL_HOSTNAME=''" "$LOG.answers"; then
                    if [ -n "${STUB_NO_INSTALL_LINK:-}" ] || [ "${STUB_ADDRESS:-}" = none ]; then
                        echo "error: Tatl is installed, but there is no setup link. Run tatl-setup in the container" >&2
                        exit 1
                    fi
                    printf 'Open this on your home network to finish (the key works for 24 hours):\n\n%s\n\n' "$link"
                fi ;;
            *" -- ip -4 -o addr show"*)
                [ "${STUB_ADDRESS:-}" = none ] \
                    || printf '2: eth0    inet %s/24 brd 192.168.1.255 scope global eth0\n' "${STUB_ADDRESS:-192.168.1.77}" ;;
            *" -- /usr/local/bin/tatl-setup")
                if [ -n "${STUB_SETUP_FAIL:-}" ]; then echo "error: no setup key was made (stub)" >&2; exit 1; fi
                [ -n "${STUB_SETUP_EMPTY:-}" ] || printf '%s\n' "$link" ;;
            *"test -L /opt/tatl/current"*)
                # The real pct exec forwards its standard input into the container: read it here, so a
                # caller in a while-read loop without </dev/null loses the rows that are left. Not on a
                # terminal: there is no end of input to reach there.
                [ -t 0 ] || cat >/dev/null 2>&1 || true
                # STUB_TATL_CTS: the ids of the containers that hold Tatl.
                case " ${STUB_TATL_CTS:-} " in *" $2 "*) exit 0 ;; *) exit 1 ;; esac ;;
            *"cat /opt/tatl/current/VERSION"*)
                if [ -n "${STUB_VERSION_FAIL:-}" ]; then exit 1; fi
                printf '%s\n' "${STUB_CURRENT_VERSION:-0.1.0}" ;;
        esac ;;
    "pct push") case "$4" in *"/answers") cp "$3" "$LOG.answers" ;; esac ;;
esac
exit 0
S
done
# Stub qm: the id 9300 belongs to a VM, so a container id equal to it is in use. The list has the header
# and the row of a real 'qm list'.
cat > "$T/bin/qm" <<'S'
#!/usr/bin/env bash
echo "qm $*" >> "$LOG"
if [ "$1" = list ]; then
    printf 'VMID NAME STATUS MEM(MiB) BOOTDISK(GiB) PID\n'
    printf ' 9300 vm-one running     512      0.50 12345\n'
fi
exit 0
S
# Stub pvesm: sizes in KiB, the unit the real 'pvesm status' prints. The normal case prints the exact
# header and row format of a PVE 9.3.1 host, whose column names hold a space ('Available (KiB)'); the
# short header ('Free', no unit in the name) stays in the STUB_PVESM_SMALL case, so both header forms
# are tested. STUB_PVESM_SMALL makes every rootdir storage smaller than var_disk (32 GiB): 5 and 10 GiB.
cat > "$T/bin/pvesm" <<'S'
#!/usr/bin/env bash
echo "pvesm $*" >> "$LOG"
case "$*" in
    *rootdir*)
        if [ -n "${STUB_PVESM_SMALL:-}" ]; then
            printf 'Name Type Status Total Used Free Use%%\n'
            printf 'local dir active 10485760 5242880 5242880 50%%\n'
            printf 'local-lvm lvmthin active 20971520 10485760 10485760 50%%\n'
        else
            printf 'Name             Type     Status     Total (KiB)      Used (KiB) Available (KiB)        %%\n'
            printf 'local-lvm     lvmthin     active       354275328       129948190       224327137   36.68%%\n'
        fi ;;
    *backup*)
        # STUB_PVESM_NOBACKUP prints the header without a row: no storage has backup content.
        if [ -n "${STUB_PVESM_NOBACKUP:-}" ]; then
            printf 'Name             Type     Status     Total (KiB)      Used (KiB) Available (KiB)        %%\n'
        else
            printf 'Name             Type     Status     Total (KiB)      Used (KiB) Available (KiB)        %%\n'
            printf 'backup-nas     nfs     active       1073741824       107374183       966367641   10.00%%\n'
        fi ;;
esac
exit 0
S
printf '#!/bin/sh\necho 0\n' > "$T/bin/id"
# Stub uname: STUB_ARCH decides the architecture, x86_64 by default.
cat > "$T/bin/uname" <<'S'
#!/usr/bin/env bash
printf '%s\n' "${STUB_ARCH:-x86_64}"
S
# Stub curl: serves the local fixture files and logs every URL to $CURL_LOG.
cat > "$T/bin/curl" <<'S'
#!/usr/bin/env bash
echo "curl $*" >> "$CURL_LOG"
out="" url="" format=""
while [ $# -gt 0 ]; do
    case "$1" in
        -o) out="$2"; shift 2 ;;
        -w) format="$2"; shift 2 ;;
        --retry | --max-time) shift 2 ;;
        -*) shift ;;
        *) url="$1"; shift ;;
    esac
done
serve() {  # serve <src> <out>: a missing fixture file is a 404
    # STUB_FAIL_FILE: the download of that file fails with STUB_FAIL_CODE (000: no answer from the server).
    local code=200
    [ -f "$1" ] || code=404
    [ "${1##*/}" != "${STUB_FAIL_FILE:-}" ] || code="$STUB_FAIL_CODE"
    [ "$format" != '%{http_code}' ] || printf '%s' "$code"
    if [ "$code" != 200 ]; then echo "curl: (22) The requested URL returned error: $code" >&2; exit 22; fi
    [ "$2" = /dev/null ] || cp "$1" "$2"
}
case "$url" in
    */releases/latest)
        printf 'https://github.com/droosma/tatl/releases/tag/%s\n' "${STUB_LATEST_TAG:-v0.2.0}" ;;
    */releases/download/*)
        rest="${url#https://github.com/droosma/tatl/releases/download/}"
        serve "$STUB_ROOT/${rest%%/*}/${url##*/}" "$out" ;;
    https://raw.githubusercontent.com/droosma/tatl/*)
        rest="${url#https://raw.githubusercontent.com/droosma/tatl/}"
        serve "$STUB_RAW/${rest%%/*}/deploy/proxmox/install/${url##*/}" "$out" ;;
    *) echo "curl stub: unknown URL: $url" >&2; exit 22 ;;
esac
S
chmod +x "$T/bin/"*
export PATH="$T/bin:$PATH"

# A release tarball that holds the install scripts, with a checksum and a provenance bundle. Like a real
# release it has a VERSION file at the root.
mkdir -p "$T/rel/stage/deploy/proxmox/install" "$T/rel/stage/app/web"
echo '<!doctype html>' > "$T/rel/stage/app/web/setup.html"
cp deploy/proxmox/install/tatl-install.sh deploy/proxmox/install/tatl.sh "$T/rel/stage/deploy/proxmox/install/"
echo 0.1.0 > "$T/rel/stage/VERSION"
tgz="$T/rel/tatl-0.1.0-linux-musl-x64.tar.gz"
tar -C "$T/rel/stage" -czf "$tgz" VERSION app/web/setup.html deploy
(cd "$T/rel" && sha256sum "$(basename "$tgz")" > "$(basename "$tgz").sha256")
echo '{"stub":true}' > "$tgz.sigstore.json"

# Releases for the download mode: STUB_ROOT holds the three release files per tag, STUB_RAW the install scripts.
make_release() {
    local v="$1" dir stage
    dir="$STUB_ROOT/v$v"; stage="$T/rel/stage-$v"
    rm -rf "$stage"
    mkdir -p "$dir" "$stage/deploy/proxmox/install" "$stage/app/web" "$STUB_RAW/v$v/deploy/proxmox/install"
    cp "$T/rel/stage/app/web/setup.html" "$stage/app/web/"
    cp deploy/proxmox/install/tatl-install.sh deploy/proxmox/install/tatl.sh "$stage/deploy/proxmox/install/"
    echo "$v" > "$stage/VERSION"
    tar -C "$stage" -czf "$dir/tatl-$v-linux-musl-x64.tar.gz" VERSION app deploy
    (cd "$dir" && sha256sum "tatl-$v-linux-musl-x64.tar.gz" > "tatl-$v-linux-musl-x64.tar.gz.sha256")
    echo '{"stub":true}' > "$dir/tatl-$v-linux-musl-x64.tar.gz.sigstore.json"
    cp deploy/proxmox/install/tatl.sh deploy/proxmox/install/tatl-install.sh "$STUB_RAW/v$v/deploy/proxmox/install/"
    # The arm64 file of the same release: the stubs never unpack it for its content, so it is a copy.
    cp "$dir/tatl-$v-linux-musl-x64.tar.gz" "$dir/tatl-$v-linux-musl-arm64.tar.gz"
    (cd "$dir" && sha256sum "tatl-$v-linux-musl-arm64.tar.gz" > "tatl-$v-linux-musl-arm64.tar.gz.sha256")
    echo '{"stub":true}' > "$dir/tatl-$v-linux-musl-arm64.tar.gz.sigstore.json"
}
make_release 0.2.0
make_release 0.3.0

export TATL_HOSTNAME=tatl.example.com TATL_NGINX_IP=192.168.1.10 TATL_PORT=8080 TATL_ALLOWED_USERS=github:1
export TATL_GH_CLIENT_ID=cid TATL_GH_CLIENT_SECRET=s3cret-value-xyz
export var_backup=no
run() { : > "$LOG"; : > "$CURL_LOG"; rm -f "$LOG.answers"; bash "$script" "$@" > "$T/out" 2>&1 < /dev/null; }
# The form the issue describes: the script piped from GitHub, with bash -c.
run_pipe() { : > "$LOG"; : > "$CURL_LOG"; rm -f "$LOG.answers"; bash -c "$(cat "$script")" -- "$@" > "$T/out" 2>&1 < /dev/null; }

# Feeds the answers to a pseudo terminal, one line at a time. Each line of the answers file is
# 'question<TAB>answer': the script waits until the question shows up in the output before it sends the
# answer, so a secret typed with read -s always arrives while echo is off. A question asked again (a bad
# answer) waits for its next occurrence. The timeout is 20 s per question.
feed_answers() {
    local file="$1" pattern answer count seen_count waited
    declare -A seen=()
    while IFS=$'\t' read -r pattern answer; do
        count="${seen[$pattern]:-0}"
        if [ -n "$pattern" ]; then
            waited=0
            while true; do
                seen_count="$(grep -cF -- "$pattern" "$T/out" 2>/dev/null)" || seen_count=0
                if [ "$seen_count" -gt "$count" ]; then break; fi
                sleep 0.05
                waited=$((waited + 1))
                [ "$waited" -lt 400 ] || fail "timed out waiting for the question '$pattern'"
            done
        fi
        seen[$pattern]=$((count + 1))
        printf '%s\n' "$answer"
    done < "$file"
}
# Writes an answers file: every argument is one 'question<TAB>answer' line, \t is a tab.
answers_file() {
    local file="$1"
    shift
    printf '%b\n' "$@" > "$file"
}
# Runs the script in a pseudo terminal with a clean environment, so every question is asked, and feeds it
# the answers from the file. The whole session lands in $T/out, with the secret input hidden. $T/out is
# cleared before the pipeline starts: feed_answers matches the prompts of the run, not of the run before.
run_tty() {
    local answers="$1"
    shift
    : > "$LOG"; : > "$CURL_LOG"; : > "$T/out"; rm -f "$LOG.answers" "$LOG.tty"
    local rc=0
    feed_answers "$answers" | env -i PATH="$PATH" LOG="$LOG" CURL_LOG="$CURL_LOG" \
        STUB_ROOT="$STUB_ROOT" STUB_RAW="$STUB_RAW" \
        STUB_TATL_CTS="${STUB_TATL_CTS:-}" STUB_PCT_LIST="${STUB_PCT_LIST:-}" STUB_TAGS="${STUB_TAGS:-}" \
        STUB_CURRENT_VERSION="${STUB_CURRENT_VERSION:-}" STUB_LATEST_TAG="${STUB_LATEST_TAG:-}" \
        STUB_VERSION_FAIL="${STUB_VERSION_FAIL:-}" STUB_PVESM_NOBACKUP="${STUB_PVESM_NOBACKUP:-}" \
        STUB_PVEAM_LIST="${STUB_PVEAM_LIST:-}" STUB_PVEAM_AVAILABLE="${STUB_PVEAM_AVAILABLE:-}" \
        var_tags="${var_tags:-tatl}" "${RUN_TTY_ENV[@]}" \
        script -qec "bash '$script' $*" /dev/null > "$T/out" 2>&1 || rc=$?
    [ ! -s "$LOG.tty" ] || fail "pct exec got a terminal on a standard stream: $(cat "$LOG.tty")"
    return "$rc"
}
# Extra VAR=value words for the environment of run_tty.
RUN_TTY_ENV=()

# dry run
var_ctid=9201 run --tarball "$tgz" --dry-run --yes || fail "dry run failed: $(cat "$T/out")"
for want in "pct create 9201" "--memory 2048" "--swap 1024" "--unprivileged 1" "--tags tatl" "--rootfs local-lvm:32" "nesting=0"; do
    grep -q -- "$want" "$T/out" || fail "dry run lacks '$want': $(cat "$T/out")"
done
[ ! -s "$LOG" ] || fail "dry run called a stub: $(cat "$LOG")"
grep -q 's3cret' "$T/out" && fail "dry run printed the secret"
echo "ok: dry run"

# dry run with an OTLP endpoint: the answers file carries it, the output and the arguments carry no secret
var_otel_endpoint=http://192.168.1.60:4318 TATL_OTLP_HEADERS='Authorization=Bearer otel-secret-abc' var_ctid=9201 run --tarball "$tgz" --dry-run --yes || fail "otel dry run failed"
grep -q 'otel-secret' "$T/out" && fail "dry run printed the OTLP headers"
var_otel_endpoint=http://192.168.1.60:4318 TATL_OTLP_HEADERS='Authorization=Bearer otel-secret-abc' var_ctid=9201 run --tarball "$tgz" --yes || fail "otel install failed"
grep -q "^TATL_OTLP_ENDPOINT=http://192.168.1.60:4318$" "$LOG.answers" || fail "answers lack the OTLP endpoint"
grep -q "^TATL_OTLP_HEADERS=.*otel-secret-abc" "$LOG.answers" || fail "answers lack the OTLP headers"
grep -q 'otel-secret' "$LOG" && fail "the OTLP headers are in the command arguments"
var_ctid=9201 run --tarball "$tgz" --yes || fail "install without OTLP failed"
grep -q "^TATL_OTLP_ENDPOINT=''$\|^TATL_OTLP_ENDPOINT=$" "$LOG.answers" || fail "empty endpoint missing from answers"
echo "ok: OTLP answers"

# no var_ctid: without a terminal it is required and named
run --tarball "$tgz" --yes && fail "no var_ctid was accepted"
grep -q var_ctid "$T/out" || fail "message does not name var_ctid"
echo "ok: var_ctid required"

# id in use
var_ctid=9100 run --tarball "$tgz" --yes && fail "a used id was accepted"
grep -q "pct create" "$LOG" && fail "pct create ran for a used id"
echo "ok: used id refused"

# wrong checksum
cp "$tgz" "$T/rel/bad.tar.gz"
echo "0000000000000000000000000000000000000000000000000000000000000000  bad.tar.gz" > "$T/rel/bad.tar.gz.sha256"
var_ctid=9201 run --tarball "$T/rel/bad.tar.gz" --yes && fail "a wrong checksum was accepted"
grep -q "pct create" "$LOG" && fail "pct create ran after a checksum failure"
echo "ok: wrong checksum refused"

# install
var_ctid=9201 run --tarball "$tgz" --yes || fail "install failed: $(cat "$T/out")"
grep -q "s3cret" "$LOG" && fail "a secret is in the command arguments"
grep -q "s3cret" "$LOG.answers" || fail "answers file lacks the secret"
grep -q "pct push 9201 .*/answers /root/tatl-setup/answers --perms 0600" "$LOG" || fail "answers not pushed with mode 0600"
grep -q -- "tatl-install.sh\" --answers" "$LOG" || fail "installer did not run"
grep -q "pct exec 9201 -- /usr/local/bin/tatl-status" "$LOG" || fail "no tatl-status"
grep -q pvesh "$LOG" && fail "backup job created with var_backup=no"
echo "ok: install"

# download mode, piped as the issue describes: the newest release, the three release files and the scripts of the same tag
var_ctid=9201 run_pipe --yes || fail "download install failed: $(cat "$T/out")"
grep -q "https://github.com/droosma/tatl/releases/latest" "$CURL_LOG" || fail "no lookup of the newest release"
grep -q "releases/download/v0.2.0/tatl-0.2.0-linux-musl-x64.tar.gz" "$CURL_LOG" || fail "the tarball of the newest release is not downloaded"
grep -q "raw.githubusercontent.com/droosma/tatl/v0.2.0/deploy/proxmox/install/tatl.sh" "$CURL_LOG" || fail "the install scripts do not come from the same tag"
for f in "" ".sha256" ".sigstore.json"; do
    grep -q "pct push 9201 .*/tatl-0.2.0-linux-musl-x64.tar.gz$f /root/tatl-setup/tatl-0.2.0-linux-musl-x64.tar.gz$f --perms 0600" "$LOG" || fail "tatl-0.2.0-linux-musl-x64.tar.gz$f not pushed"
done
grep -q -- "tatl-install.sh\" --answers" "$LOG" || fail "the installer did not run"
echo "ok: download install of the newest release"

# --version: that tag, and no lookup of the newest
var_ctid=9201 run_pipe --yes --version v0.3.0 || fail "--version install failed: $(cat "$T/out")"
grep -q "releases/download/v0.3.0/tatl-0.3.0-linux-musl-x64.tar.gz" "$CURL_LOG" || fail "the tarball of v0.3.0 is not downloaded"
grep -q "releases/latest" "$CURL_LOG" && fail "--version still looked up the newest release"
grep -q "raw.githubusercontent.com/droosma/tatl/v0.3.0/deploy/proxmox/install/tatl.sh" "$CURL_LOG" || fail "the scripts do not come from v0.3.0"
echo "ok: --version download"

# A cut-off download of the pasted script runs no host command: bash -c parses the text line by line, so
# a truncation stops with a syntax error or runs the top lines only (the assignments, the temp folder and
# the function definitions). Every changing call sits in a function that the last line calls.
start_line="$(grep -n '^start' "$script" | tail -n 1 | cut -d: -f1)"
for frac in 1 2; do
    cut_at=$(( start_line * frac / 3 ))
    head -n "$cut_at" "$script" > "$T/trunc.sh"
    : > "$LOG"; : > "$CURL_LOG"
    bash -c "$(cat "$T/trunc.sh")" -- --yes > "$T/out" 2>&1 < /dev/null || true
    [ ! -s "$LOG" ] || fail "a truncated script ran a stub call: $(cat "$LOG")"
    [ ! -s "$CURL_LOG" ] || fail "a truncated script downloaded: $(cat "$CURL_LOG")"
done
echo "ok: a truncated script runs no host command"

# a downloaded file with a wrong checksum
make_release 0.4.0
echo "0000000000000000000000000000000000000000000000000000000000000000  tatl-0.4.0-linux-musl-x64.tar.gz" > "$STUB_ROOT/v0.4.0/tatl-0.4.0-linux-musl-x64.tar.gz.sha256"
STUB_LATEST_TAG=v0.4.0 var_ctid=9201 run_pipe --yes && fail "a wrong checksum was accepted"
grep -q "checksum mismatch" "$T/out" || fail "the message does not name the checksum: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran after a checksum failure"
echo "ok: wrong download checksum refused"

# a release without its .sigstore.json
make_release 0.5.0
rm "$STUB_ROOT/v0.5.0/tatl-0.5.0-linux-musl-x64.tar.gz.sigstore.json"
STUB_LATEST_TAG=v0.5.0 var_ctid=9201 run_pipe --yes && fail "a release without .sigstore.json was accepted"
grep -q "sigstore.json" "$T/out" || fail "the message does not name .sigstore.json: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran without the provenance bundle"
# The same release with --skip-provenance: the download goes on without the bundle, and the container
# runs the current install script with the flag.
STUB_LATEST_TAG=v0.5.0 var_ctid=9201 run_pipe --yes --skip-provenance || fail "a release without the bundle with --skip-provenance was refused: $(cat "$T/out")"
grep -q "installing without the build provenance check" "$T/out" || fail "no warning for the missing bundle: $(cat "$T/out")"
grep -qE "tatl-0\.5\.0-linux-musl-x64\.tar\.gz 1$" "$LOG" || fail "the container command lacks --skip-provenance: $(tail -n 2 "$LOG")"
grep -q "sigstore.json /root/tatl-setup/" "$LOG" && fail "a bundle was pushed although the release has none"
grep -q -- "tatl-install.sh\" --answers" "$LOG" || fail "the installer did not run"
echo "ok: missing .sigstore.json refused"

# A download of the bundle that fails without a 404 asks for a retry, also with --skip-provenance.
for code in 000 503; do
    for flag in "" --skip-provenance; do
        STUB_FAIL_FILE=tatl-0.2.0-linux-musl-x64.tar.gz.sigstore.json STUB_FAIL_CODE="$code" var_ctid=9201 \
            run_pipe --yes $flag && fail "a failed bundle download ($code) was accepted $flag"
        grep -q "download of .*sigstore.json failed: .*run the command again" "$T/out" || fail "no retry message for $code: $(cat "$T/out")"
        grep -q -- "give --skip-provenance" "$T/out" && fail "a failed download ($code) suggests --skip-provenance"
        grep -q "pct create" "$LOG" && fail "pct create ran after a failed bundle download"
    done
done
echo "ok: a failed bundle download asks for a retry"

# --- The architectures (issue #522) ---
# A storage without a template, so the script looks in 'pveam available'.
empty_storage='NAME                                                        SIZE'

# A1. aarch64, no --tarball: the arm64 release and the Alpine 3.24 arm64 template.
STUB_ARCH=aarch64 STUB_PVEAM_LIST="$empty_storage" var_ctid=9201 run_pipe --yes || fail "the aarch64 install failed: $(cat "$T/out")"
grep -q "releases/download/v0.2.0/tatl-0.2.0-linux-musl-arm64.tar.gz" "$CURL_LOG" || fail "the arm64 release is not downloaded: $(cat "$CURL_LOG")"
grep -q "linux-musl-x64" "$CURL_LOG" && fail "aarch64 downloaded an x64 file"
grep -q "pct create 9201 local:vztmpl/alpine-3.24-default_20261105_arm64.tar.xz" "$LOG" || fail "aarch64 does not create with the 3.24 arm64 template: $(cat "$LOG")"
echo "ok: aarch64 downloads linux-musl-arm64, creates with alpine-3.24-default_20261105_arm64.tar.xz"

# A2. x86_64, no --tarball: the x64 release and the Alpine 3.23 amd64 template.
STUB_PVEAM_LIST="$empty_storage" var_ctid=9201 run_pipe --yes || fail "the x86_64 install failed: $(cat "$T/out")"
grep -q "releases/download/v0.2.0/tatl-0.2.0-linux-musl-x64.tar.gz" "$CURL_LOG" || fail "the x64 release is not downloaded: $(cat "$CURL_LOG")"
grep -q "linux-musl-arm64" "$CURL_LOG" && fail "x86_64 downloaded an arm64 file"
grep -q "pct create 9201 local:vztmpl/alpine-3.23-default_20261105_amd64.tar.xz" "$LOG" || fail "x86_64 does not create with the 3.23 amd64 template: $(cat "$LOG")"
echo "ok: x86_64 downloads linux-musl-x64, creates with alpine-3.23-default_20261105_amd64.tar.xz"

# A3. aarch64 with only an amd64 template on the storage (of the same version): it is not used.
STUB_ARCH=aarch64 STUB_PVEAM_LIST='NAME SIZE\nlocal:vztmpl/alpine-3.24-default_20261105_amd64.tar.xz 4.4MB' var_ctid=9201 \
    run --tarball "$STUB_ROOT/v0.2.0/tatl-0.2.0-linux-musl-arm64.tar.gz" --yes || fail "the aarch64 tarball install failed: $(cat "$T/out")"
grep -q "pveam download local alpine-3.24-default_20261105_arm64.tar.xz" "$LOG" || fail "the arm64 template is not downloaded: $(cat "$LOG")"
grep -q "pct create 9201 local:vztmpl/alpine-3.24-default_20261105_arm64.tar.xz" "$LOG" || fail "aarch64 does not create with the arm64 template: $(cat "$LOG")"
grep -q "pct create.*amd64" "$LOG" && fail "aarch64 used the amd64 template"
echo "ok: aarch64 does not use an amd64 template on the storage"

# A var_version that the owner sets is kept on aarch64: with no such arm64 template, the arm64 fallback.
STUB_ARCH=aarch64 var_version=3.23 STUB_PVEAM_LIST="$empty_storage" var_ctid=9201 run_pipe --yes || fail "aarch64 with var_version=3.23 failed: $(cat "$T/out")"
grep -q "no Alpine 3.23 template, using alpine-3.24-default_20261105_arm64.tar.xz" "$T/out" || fail "the set var_version is not kept: $(cat "$T/out")"
echo "ok: a set var_version is kept on aarch64"

# A4. aarch64, the release has no arm64 file (with and without --skip-provenance).
make_release 0.6.0
rm "$STUB_ROOT/v0.6.0/"*linux-musl-arm64*
for flag in "" --skip-provenance; do
    STUB_ARCH=aarch64 STUB_LATEST_TAG=v0.6.0 var_ctid=9201 run_pipe --yes $flag && fail "a release without an arm64 file was accepted $flag"
    grep -q "the release v0.6.0 has no file for this machine (aarch64): no tatl-0.6.0-linux-musl-arm64.tar.gz" "$T/out" || fail "the message does not name the architecture: $(cat "$T/out")"
    grep -q "pct create" "$LOG" && fail "pct create ran without a release file"
done
echo "ok: a release without an arm64 file stops aarch64 before pct create"

# A5. A --tarball of the other architecture, both ways.
STUB_ARCH=x86_64 var_ctid=9201 run --tarball "$STUB_ROOT/v0.2.0/tatl-0.2.0-linux-musl-arm64.tar.gz" --yes && fail "x86_64 accepted an arm64 tarball"
grep -q "is for another architecture: this machine is x86_64" "$T/out" || fail "no message for the arm64 tarball: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran with an arm64 tarball on x86_64"
STUB_ARCH=aarch64 var_ctid=9201 run --tarball "$tgz" --yes && fail "aarch64 accepted an x64 tarball"
grep -q "is for another architecture: this machine is aarch64" "$T/out" || fail "no message for the x64 tarball: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran with an x64 tarball on aarch64"
echo "ok: a --tarball of the other architecture is refused, both ways"

# A6. riscv64: stops at once.
STUB_ARCH=riscv64 var_ctid=9201 run_pipe --yes && fail "riscv64 was accepted"
grep -q "x86_64 and aarch64 only: the machine is riscv64" "$T/out" || fail "the message does not name the architectures: $(cat "$T/out")"
[ ! -s "$CURL_LOG" ] || fail "riscv64 downloaded something: $(cat "$CURL_LOG")"
grep -q "pct create" "$LOG" && fail "pct create ran on riscv64"
echo "ok: riscv64 refused without a download"

# --tarball without its .sigstore.json
cp "$tgz" "$T/rel/nosig.tar.gz"
(cd "$T/rel" && sha256sum nosig.tar.gz > nosig.tar.gz.sha256)
var_ctid=9201 run --tarball "$T/rel/nosig.tar.gz" --yes && fail "--tarball without .sigstore.json was accepted"
grep -q -- "--skip-provenance" "$T/out" || fail "the message does not name --skip-provenance: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran without the provenance bundle"
# --skip-provenance reaches the container command as its last argument: 1 with the flag, 0 without. A
# check on the command text alone always matches: the sh -c text holds the literal flag.
var_ctid=9201 run --tarball "$T/rel/nosig.tar.gz" --skip-provenance --yes || fail "--skip-provenance was refused"
grep -qE "nosig\.tar\.gz 1$" "$LOG" || fail "the container command lacks --skip-provenance as its last argument: $(tail -n 2 "$LOG")"
var_ctid=9201 run --tarball "$tgz" --yes || fail "the install without the flag failed"
grep -qE "tatl-0\.1\.0-linux-musl-x64\.tar\.gz 0$" "$LOG" || fail "the container command runs with --skip-provenance without the flag: $(tail -n 2 "$LOG")"
echo "ok: --tarball provenance bundle"

# A tarball from before the build provenance check: its install script knows no --skip-provenance flag.
# The host runs it without the flag, because there is no check to skip.
rm -rf "$T/rel/oldstage"; mkdir -p "$T/rel/oldstage"
tar -xzf "$tgz" -C "$T/rel/oldstage"
printf '#!/usr/bin/env bash\necho "usage: tatl-install.sh [--from <tarball>] [--answers <file>]" >&2\nexit 1\n' > "$T/rel/oldstage/deploy/proxmox/install/tatl-install.sh"
tar -C "$T/rel/oldstage" -czf "$T/rel/old.tar.gz" VERSION deploy
(cd "$T/rel" && sha256sum old.tar.gz > old.tar.gz.sha256)
var_ctid=9201 run --tarball "$T/rel/old.tar.gz" --skip-provenance --yes || fail "an install script without the flag was refused: $(cat "$T/out")"
grep -qE "old\.tar\.gz 0$" "$LOG" || fail "the host passes --skip-provenance to a script that does not know it: $(tail -n 2 "$LOG")"
echo "ok: a container script without the flag runs without it"

# backup
var_backup=yes var_backup_storage=backup-nas var_ctid=9201 run --tarball "$tgz" --yes || fail "install with backup failed"
[ "$(grep -c 'pvesh create /cluster/backup' "$LOG")" = 1 ] || fail "expected one backup call"
grep -q -- "--vmid 9201" "$LOG" || fail "backup job lacks the guest id"
grep -q -- "--storage backup-nas" "$LOG" || fail "backup job lacks the storage"
grep -q -- "keep-daily=7,keep-weekly=4" "$LOG" || fail "backup retention missing"
echo "ok: backup job"

# --- The guided install on a pseudo terminal ---
: > "$T/answers-none"

# Enter on each default, then y: pct create with the next free id and the default storage
answers_file "$T/answers-defaults" \
    'Container id [9202]\t' 'Storage [local-lvm]\t' 'Network (dhcp\t' 'Create a daily vzdump backup job\t' 'Continue? [y/N]\ty'
run_tty "$T/answers-defaults" --tarball "$tgz" || fail "guided install failed: $(cat "$T/out")"
grep -q "pct create 9202" "$LOG" || fail "pct create lacks the next free id: $(cat "$LOG")"
grep -q -- "--rootfs local-lvm:32" "$LOG" || fail "pct create lacks the default storage: $(cat "$LOG")"
grep -q "local-lvm (213 GiB free)" "$T/out" || fail "the storage list does not offer local-lvm with 213 GiB free under the PVE 9 header: $(cat "$T/out")"
grep -q "Container id \[9202\]" "$T/out" || fail "the container id question lacks the next free id: $(cat "$T/out")"
grep -q "Continue? \[y/N\]" "$T/out" || fail "no Continue question: $(cat "$T/out")"
# The four questions and no other: every other line between the start of the configuration and the summary
# belongs to the storage list.
asked="$(tr -d '\r' < "$T/out" | sed -n '/Configuration (/,/Summary: only/p' | grep -vE '==>|^Storages with|^  [0-9]+\) ')"
# shellcheck disable=SC2001 # one cut per line
[ "$(sed 's/ *[[(:].*//' <<< "$asked")" = "$(printf 'Container id\nStorage\nNetwork\nCreate a daily vzdump backup job')" ] \
    || fail "the guided install does not ask exactly four questions: $asked"
grep -q "bridge vmbr0, dhcp$(printf '\r')\?$" "$T/out" || fail "the default network is not dhcp: $(cat "$T/out")"
grep -q "backup:        no" "$T/out" || fail "the default backup is not no: $(cat "$T/out")"
grep -q "app port:      8080" "$T/out" || fail "the summary lacks port 8080: $(cat "$T/out")"
grep -q "setup:         in the browser" "$T/out" || fail "the summary lacks the browser setup: $(cat "$T/out")"
for var in TATL_HOSTNAME TATL_NGINX_IP TATL_GH_CLIENT_ID TATL_GH_CLIENT_SECRET TATL_ALLOWED_USERS; do
    grep -qx "$var=''" "$LOG.answers" || fail "$var is not empty in the answers: $(cat "$LOG.answers")"
done
grep -qx "TATL_PORT=8080" "$LOG.answers" || fail "the port is not 8080: $(cat "$LOG.answers")"
ends_with_link() { [ "$(tr -d '\r' < "$T/out" | grep -v '^ *$' | tail -n 1)" = "    http://$1:8080/setup#key=FALSE-KEY-0000" ] || fail "$2: the output does not end with the link: $(cat "$T/out")"; }
ends_with_link 192.168.1.77 "guided dhcp install"
grep -q "Open this on your home network to finish (the link works for 24 hours):" "$T/out" || fail "no home network line"
[ "$(grep -c "fixed address or a DHCP reservation" "$T/out")" = 1 ] || fail "no line about a stable address: $(cat "$T/out")"
grep -q "Steps that are left" "$T/out" && fail "the list of steps is still there"
grep -q "to update Tatl: pct enter 9202, then type: update" "$T/out" || fail "no line names update: $(cat "$T/out")"
grep -q "FALSE-KEY" "$LOG" && fail "the key is in a pct argument"
grep -q "pct exec 9202 -- /usr/local/bin/tatl-setup" "$LOG" && fail "a second key was made after the installer's link"
# With PROOF_SESSION set, the whole session is saved there: the proof of the pull request is this text.
if [ -n "${PROOF_SESSION:-}" ]; then tr -d '\r' < "$T/out" > "$PROOF_SESSION"; fi
echo "ok: guided install asks four questions and ends with the link"

# --yes on a terminal: no question, and no pct exec gets the terminal (#520)
RUN_TTY_ENV=(var_ctid=9201 var_backup=no)
run_tty "$T/answers-none" --tarball "$tgz" --yes || fail "--yes on a terminal failed: $(cat "$T/out")"
RUN_TTY_ENV=()
grep -q "Tatl is installed in LXC 9201" "$T/out" || fail "--yes on a terminal did not finish: $(cat "$T/out")"
echo "ok: --yes on a terminal gives the container no terminal"

# A failed pct create or pct start names how to look and how to remove the container
rc=0
STUB_CREATE_FAIL=1 var_ctid=9201 run --tarball "$tgz" --yes || rc=$?
[ "$rc" != 0 ] || fail "a failed pct create exits 0"
grep -q "pct config 9201" "$T/out" || fail "no look hint after a failed pct create: $(cat "$T/out")"
grep -q "pct destroy 9201" "$T/out" || fail "no remove hint after a failed pct create: $(cat "$T/out")"
grep -q "pct start" "$LOG" && fail "pct start ran after a failed pct create"
rc=0
STUB_START_FAIL=1 var_ctid=9201 run --tarball "$tgz" --yes || rc=$?
[ "$rc" != 0 ] || fail "a failed pct start exits 0"
grep -q "pct start 9201 --debug" "$T/out" || fail "no look hint after a failed pct start: $(cat "$T/out")"
grep -q "pct destroy 9201" "$T/out" || fail "no remove hint after a failed pct start: $(cat "$T/out")"
grep -q "pct exec" "$LOG" && fail "pct exec ran after a failed pct start"
echo "ok: a failed create or start names the hints"

# Answer n at "Continue?": exit 0 and no changing pct, pveam or pvesh call
answers_file "$T/answers-no" \
    'Container id [9202]\t' 'Storage [local-lvm]\t' 'Network (dhcp\t' 'Create a daily vzdump backup job\t' 'Continue? [y/N]\tn'
run_tty "$T/answers-no" --tarball "$tgz" || fail "answering n must exit 0: $(cat "$T/out")"
grep -q "Nothing changed" "$T/out" || fail "no message after 'n': $(cat "$T/out")"
if grep -Eq 'pct (create|start|push|exec|stop|destroy)|pveam |pvesh create' "$LOG"; then
    fail "a changing call ran after 'n': $(cat "$LOG")"
fi
echo "ok: answering n changes nothing"

# A bad gateway is asked again with the reason, then the install goes on
answers_file "$T/answers-badip" \
    'Container id [9202]\t' 'Storage [local-lvm]\t' 'Network (dhcp\t192.168.1.50/24' \
    'Gateway for 192.168.1.50/24\t999.1.1.1' 'Gateway for 192.168.1.50/24\t192.168.1.1' \
    'Create a daily vzdump backup job\t' 'Continue? [y/N]\ty'
run_tty "$T/answers-badip" --tarball "$tgz" || fail "guided install with a bad gateway failed: $(cat "$T/out")"
grep -q "999 is above 255" "$T/out" || fail "the reason for 999.1.1.1 is not shown: $(cat "$T/out")"
grep -q "pct create 9202" "$LOG" || fail "the install did not go on: $(cat "$LOG")"
echo "ok: a bad gateway is asked again"

# All variables given: the same four questions, no browser, no link, no secret in the output or the arguments
answers_file "$T/answers-all" \
    'Container id [9202]\t' 'Storage [local-lvm]\t' 'Network (dhcp\t' \
    'Create a daily vzdump backup job\t' 'Continue? [y/N]\ty'
all_vars=(TATL_HOSTNAME=tatl.example.com TATL_NGINX_IP=192.168.1.10 TATL_GH_CLIENT_ID=cid
    TATL_GH_CLIENT_SECRET=given-secret-42 TATL_ALLOWED_USERS=github:12345678)
RUN_TTY_ENV=("${all_vars[@]}")
run_tty "$T/answers-all" --tarball "$tgz" || fail "guided install with all variables failed: $(cat "$T/out")"
RUN_TTY_ENV=()
grep -q "given-secret-42" "$T/out" && fail "the session shows the secret"
grep -q "given-secret-42" "$LOG" && fail "the command log holds the secret"
grep -q "given-secret-42" "$LOG.answers" || fail "the answers file lacks the secret"
grep -q "host name:     tatl.example.com" "$T/out" || fail "the summary lacks the host name: $(cat "$T/out")"
grep -q "https://tatl.example.com/signin-github" "$T/out" || fail "the callback URL is not shown"
grep -q "no other guest or host setting changes" "$T/out" || fail "the summary does not say what changes"
grep -q "/setup#key=" "$T/out" && fail "an install with all variables shows a setup link: $(cat "$T/out")"
grep -q "bin/tatl-setup$" "$LOG" && fail "an install with all variables runs tatl-setup: $(cat "$LOG")"
grep -q "fixed address or a DHCP reservation" "$T/out" || fail "no line about a stable address: $(cat "$T/out")"
echo "ok: all variables install without a browser"

# Some of the five without the others: the error names what is missing, before any call or download
for var in "${all_vars[@]}"; do
    name="${var%%=*}"
    rc=0
    env -u TATL_HOSTNAME -u TATL_NGINX_IP -u TATL_GH_CLIENT_ID -u TATL_GH_CLIENT_SECRET -u TATL_ALLOWED_USERS \
        "$var" var_ctid=9201 bash "$script" --yes > "$T/out" 2>&1 < /dev/null || rc=$?
    [ "$rc" != 0 ] || fail "$name alone was accepted"
    missing="$(grep -o 'missing: [^.]*\.' "$T/out")" || fail "$name alone: no missing list: $(cat "$T/out")"
    for other in "${all_vars[@]%%=*}"; do
        if [ "$other" = "$name" ]; then
            grep -qw "$other" <<< "$missing" && fail "$name is given but named as missing"
        else
            grep -qw "$other" <<< "$missing" || fail "$name alone: $other is not named: $(cat "$T/out")"
        fi
    done
    grep -q "given-secret-42" "$T/out" && fail "the error shows the secret"
done
: > "$LOG"; : > "$CURL_LOG"
TATL_GH_CLIENT_SECRET='' var_ctid=9201 bash "$script" --yes > "$T/out" 2>&1 < /dev/null && fail "four of five were accepted"
grep -q "missing: TATL_GH_CLIENT_SECRET\." "$T/out" || fail "the one missing variable is not named: $(cat "$T/out")"
if [ -s "$LOG" ] || [ -s "$CURL_LOG" ]; then fail "a part of the variables still called a stub or downloaded"; fi
RUN_TTY_ENV=(TATL_HOSTNAME=tatl.example.com)
run_tty "$T/answers-none" --tarball "$tgz" && fail "one variable on a terminal was accepted"
RUN_TTY_ENV=()
grep -q "missing: TATL_NGINX_IP" "$T/out" || fail "no missing list on a terminal: $(cat "$T/out")"
grep -q "Container id" "$T/out" && fail "a question came before the error"
echo "ok: some variables without the others are an error that names what is missing"

# --- A browser install without a terminal ---
run_browser() { env -u TATL_HOSTNAME -u TATL_NGINX_IP -u TATL_PORT -u TATL_GH_CLIENT_ID -u TATL_GH_CLIENT_SECRET -u TATL_ALLOWED_USERS \
    var_ctid=9201 bash "$script" --tarball "$tgz" --yes "$@" > "$T/out" 2>&1 < /dev/null; }
: > "$LOG"
run_browser || fail "--yes without the values failed: $(cat "$T/out")"
ends_with_link 192.168.1.77 "--yes"
grep -q "FALSE-KEY" "$LOG" && fail "the key is in a pct argument"
: > "$LOG"
TATL_PORT=9000 var_ctid=9201 env -u TATL_HOSTNAME -u TATL_NGINX_IP -u TATL_GH_CLIENT_ID -u TATL_GH_CLIENT_SECRET -u TATL_ALLOWED_USERS \
    bash "$script" --tarball "$tgz" --yes > "$T/out" 2>&1 < /dev/null || fail "TATL_PORT alone was refused: $(cat "$T/out")"
grep -qx "TATL_PORT=9000" "$LOG.answers" || fail "TATL_PORT is not kept"
run_browser --dry-run || fail "browser dry run failed: $(cat "$T/out")"
grep -q "A real run ends with the setup link." "$T/out" || fail "the dry run does not name the link: $(cat "$T/out")"
echo "ok: --yes without the values ends with the link"

# The installer had no link: the host waits for the address and asks tatl-setup, the key in no argument
: > "$LOG"
STUB_NO_INSTALL_LINK=1 run_browser || fail "the late link failed: $(cat "$T/out")"
ends_with_link 192.168.1.77 "late link"
grep -q "pct exec 9201 -- /usr/local/bin/tatl-setup" "$LOG" || fail "tatl-setup did not run"
grep -q "FALSE-KEY" "$LOG" && fail "the key is in a pct argument"
echo "ok: a missing link of the installer is asked again"

# An installer that fails for another reason stops the install
STUB_INSTALL_FAIL=1 run_browser && fail "a failed install was accepted"
grep -q "the install in LXC 9201 failed" "$T/out" || fail "no message for a failed install: $(cat "$T/out")"

# DHCP that gives no address, and a pct exec that never answers. The stub sleep and timeout make no wait.
mkdir "$T/fast"
# shellcheck disable=SC2016 # the stubs expand their variables when they run
printf '#!/bin/sh\necho "sleep $*" >> "$LOG.wait"\n' > "$T/fast/sleep"
# shellcheck disable=SC2016 # the stubs expand their variables when they run
printf '#!/bin/sh\necho "timeout $1" >> "$LOG.wait"\nshift\n[ -z "$STUB_HANG" ] || exit 124\nexec "$@"\n' > "$T/fast/timeout"
chmod +x "$T/fast/"*
for hang in "" 1; do
    : > "$LOG.wait"; : > "$LOG"
    STUB_ADDRESS=none STUB_NO_INSTALL_LINK=1 STUB_HANG="$hang" PATH="$T/fast:$PATH" run_browser && fail "no address was accepted"
    grep -q "Tatl is installed in LXC 9201, but it has no IPv4 address after 60 seconds" "$T/out" || fail "no message for no address: $(cat "$T/out")"
    grep -q "run: pct exec 9201 -- /usr/local/bin/tatl-setup" "$T/out" || fail "the message does not say how to get the link"
    grep -q "bin/tatl-setup$" "$LOG" && fail "tatl-setup ran without an address"
    [ "$(grep -c '^sleep 2$' "$LOG.wait")" = 29 ] || fail "the wait is not 29 pauses of 2 seconds: $(cat "$LOG.wait")"
    awk '$1 == "timeout" && ($2 < 1 || $2 > 60) { exit 1 }' "$LOG.wait" || fail "a call may take more than 60 seconds: $(cat "$LOG.wait")"
done
echo "ok: no address after 60 seconds says how to get the link"

STUB_NO_INSTALL_LINK=1 STUB_SETUP_FAIL=1 run_browser && fail "a failed tatl-setup was accepted"
grep -q "no setup key was made (stub)" "$T/out" || fail "the reason of tatl-setup is not shown: $(cat "$T/out")"
grep -q "there is no setup link (see above). Run: pct exec 9201" "$T/out" || fail "no message for a failed tatl-setup"
STUB_NO_INSTALL_LINK=1 STUB_SETUP_EMPTY=1 run_browser && fail "an empty tatl-setup answer was accepted"
grep -q "tatl-setup gave no link" "$T/out" || fail "no message for an empty answer: $(cat "$T/out")"
echo "ok: a tatl-setup that fails or says nothing is named"

# A release without the setup page, or with an install script from before it: stop before anything is made
rm -rf "$T/rel/nopage"; mkdir -p "$T/rel/nopage"
tar -xzf "$tgz" -C "$T/rel/nopage"
tar -C "$T/rel/nopage" -czf "$T/rel/nopage.tar.gz" VERSION deploy
echo 'echo old' > "$T/rel/nopage/deploy/proxmox/install/tatl-install.sh"
tar -C "$T/rel/nopage" -czf "$T/rel/oldinstall.tar.gz" VERSION app deploy
for old in nopage oldinstall; do
    (cd "$T/rel" && sha256sum "$old.tar.gz" > "$old.tar.gz.sha256")
    echo '{"stub":true}' > "$T/rel/$old.tar.gz.sigstore.json"
    : > "$LOG"
    env -u TATL_HOSTNAME -u TATL_NGINX_IP -u TATL_GH_CLIENT_ID -u TATL_GH_CLIENT_SECRET -u TATL_ALLOWED_USERS \
        var_ctid=9201 bash "$script" --tarball "$T/rel/$old.tar.gz" --yes > "$T/out" 2>&1 < /dev/null && fail "$old was accepted"
    grep -q "the release $old.tar.gz cannot be set up in the browser. Nothing changed. Give a newer release, or give TATL_HOSTNAME" "$T/out" \
        || fail "$old: no message: $(cat "$T/out")"
    grep -Eq 'pct (create|push|exec)' "$LOG" && fail "$old changed something"
    var_ctid=9201 run --tarball "$T/rel/$old.tar.gz" --yes || fail "$old with all variables failed: $(cat "$T/out")"
done
echo "ok: a release without the browser setup needs the variables"

# A static address asks for the gateway; the summary, pct create and the final message carry the network
answers_file "$T/answers-static" \
    'Container id [9202]\t' 'Storage [local-lvm]\t' 'Network (dhcp\t192.168.1.50/24' \
    'Gateway for 192.168.1.50/24\t192.168.1.1' 'Create a daily vzdump backup job\t' 'Continue? [y/N]\ty'
run_tty "$T/answers-static" --tarball "$tgz" || fail "guided static install failed: $(cat "$T/out")"
grep -q "Gateway for 192.168.1.50/24" "$T/out" || fail "no gateway question: $(cat "$T/out")"
grep -q "bridge vmbr0, 192.168.1.50/24, gateway 192.168.1.1" "$T/out" || fail "the summary lacks the network: $(cat "$T/out")"
grep -q -- "ip=192.168.1.50/24,gw=192.168.1.1" "$LOG" || fail "pct create lacks the static network: $(cat "$LOG")"
ends_with_link 192.168.1.77 "static install"
echo "ok: guided static network"

# Yes at the backup job: a numbered list of the backup storages, without a default, and the job on the choice
answers_file "$T/answers-backup" \
    'Container id [9202]\t' 'Storage [local-lvm]\t' 'Network (dhcp\t' 'Create a daily vzdump backup job\ty' 'backup-nas (921 GiB free)\t1' 'Continue? [y/N]\ty'
run_tty "$T/answers-backup" --tarball "$tgz" || fail "guided backup install failed: $(cat "$T/out")"
grep -q "backup-nas (921 GiB free)" "$T/out" || fail "the backup storage list is wrong: $(cat "$T/out")"
grep -q "pvesh create /cluster/backup --vmid 9202" "$LOG" || fail "no backup job created: $(cat "$LOG")"
grep -q -- "--storage backup-nas" "$LOG" || fail "the backup job lacks the storage: $(cat "$LOG")"
grep -q "backup:        daily at 03:00 to storage backup-nas" "$T/out" || fail "the summary lacks the backup: $(cat "$T/out")"
echo "ok: guided backup job"

# Yes at the backup job but no backup storage: the reason prints and the install goes on without a job,
# instead of ending the guided install and losing every answer.
STUB_PVESM_NOBACKUP=1
answers_file "$T/answers-nobackup" \
    'Container id [9202]\t' 'Storage [local-lvm]\t' 'Network (dhcp\t' 'Create a daily vzdump backup job\ty' 'Continue? [y/N]\ty'
run_tty "$T/answers-nobackup" --tarball "$tgz" || fail "guided install without a backup storage failed: $(cat "$T/out")"
grep -q "no storage with 'backup' content" "$T/out" || fail "the reason for the missing backup storage is not shown: $(cat "$T/out")"
grep -q "the install goes on without a backup job" "$T/out" || fail "the message does not say the install goes on: $(cat "$T/out")"
grep -q "pct create 9202" "$LOG" || fail "the install did not go on: $(cat "$LOG")"
if grep -q "pvesh create /cluster/backup" "$LOG"; then fail "a backup job was created without a storage: $(cat "$LOG")"; fi
grep -q "backup:        no" "$T/out" || fail "the summary does not say the backup is off: $(cat "$T/out")"
STUB_PVESM_NOBACKUP=
echo "ok: a missing backup storage ends the job, not the install"

# The template lookups take the names of the host architecture only: 'pveam available' lists arm64
# templates too.
STUB_PVEAM_LIST='NAME                                                        SIZE' var_ctid=9201 run --tarball "$tgz" --yes || fail "the amd64 template install failed: $(cat "$T/out")"
grep -q "pveam download local alpine-3.23-default_20261105_amd64.tar.xz" "$LOG" || fail "the template lookup does not take the amd64 template: $(cat "$LOG")"
grep -q -- "vztmpl/alpine-3.23-default_20261105_amd64.tar.xz" "$LOG" || fail "pct create does not use the amd64 template: $(cat "$LOG")"
if grep -q "arm64" "$LOG"; then fail "an arm64 template was chosen: $(cat "$LOG")"; fi
echo "ok: the template lookup takes amd64 only"

# No Alpine $var_version template: the fallback takes the newest amd64 template, not the arm64 one.
var_version=9.99 STUB_PVEAM_LIST='NAME                                                        SIZE' var_ctid=9201 run --tarball "$tgz" --yes || fail "the fallback template install failed: $(cat "$T/out")"
grep -q "no Alpine 9.99 template, using alpine-3.24-default_20261105_amd64.tar.xz" "$T/out" || fail "the fallback does not warn and name the amd64 template: $(cat "$T/out")"
grep -q "pveam download local alpine-3.24-default_20261105_amd64.tar.xz" "$LOG" || fail "the fallback does not take the newest amd64 template: $(cat "$LOG")"
echo "ok: the template fallback takes amd64 only"

# A bad answer to the backup question is asked again with the reason, and the install goes on
answers_file "$T/answers-badbackup" \
    'Container id [9202]\t' 'Storage [local-lvm]\t' 'Network (dhcp\t' 'Create a daily vzdump backup job\tx' 'Create a daily vzdump backup job\tn' 'Continue? [y/N]\ty'
run_tty "$T/answers-badbackup" --tarball "$tgz" || fail "guided install with a bad backup answer failed: $(cat "$T/out")"
grep -q "'x' is not yes or no" "$T/out" || fail "the reason for the bad backup answer is not shown: $(cat "$T/out")"
grep -q "pct create 9202" "$LOG" || fail "the install did not go on after a bad backup answer: $(cat "$LOG")"
echo "ok: a bad backup answer is asked again"

# Numbers beyond the integer range are refused with the range, not with a shell error
var_ctid=99999999999999999999 run --tarball "$tgz" --yes && fail "a container id beyond the range was accepted"
grep -q "out of range 100-999999999" "$T/out" || fail "the message does not name the id range: $(cat "$T/out")"
# Proxmox VE accepts ids up to 999999999: a ten-digit id is out of range although it fits in an integer.
var_ctid=1234567890 run --tarball "$tgz" --yes && fail "a ten-digit container id was accepted"
grep -q "the container id 1234567890 is out of range 100-999999999" "$T/out" || fail "the message does not refuse the ten-digit id: $(cat "$T/out")"
TATL_PORT=99999999999999999999 var_ctid=9201 run --tarball "$tgz" --yes && fail "a port beyond the range was accepted"
grep -q "out of range 1-65535" "$T/out" || fail "the message does not name the port range: $(cat "$T/out")"
var_net='192.168.1.50/99999999999999999999' var_gateway=192.168.1.1 var_ctid=9201 run --tarball "$tgz" --yes && fail "a prefix beyond the range was accepted"
grep -q "prefix in '192.168.1.50/99999999999999999999' is out of range 0-32" "$T/out" || fail "the message does not name the prefix range: $(cat "$T/out")"
# An address with two slashes: the whole value is matched before it is split, so the middle part is not
# ignored.
var_net='192.168.1.50/24/24' var_gateway=192.168.1.1 var_ctid=9201 run --tarball "$tgz" --yes && fail "an address with two slashes was accepted"
grep -q "'192.168.1.50/24/24' is not dhcp or an address" "$T/out" || fail "the message does not refuse the second slash: $(cat "$T/out")"
# An IPv4 address with a trailing dot is refused: read -ra would drop the empty field and see four octets
TATL_NGINX_IP='192.168.1.10.' var_ctid=9201 run --tarball "$tgz" --yes && fail "an IPv4 address with a trailing dot was accepted"
grep -q "'192.168.1.10.' is not an IPv4 address" "$T/out" || fail "the message does not refuse the trailing dot: $(cat "$T/out")"
echo "ok: overlong numbers and a trailing-dot address are refused"

# A bad allowed user in the environment: --yes stops and the message shows the right form
TATL_ALLOWED_USERS=duncan var_ctid=9201 run --tarball "$tgz" --yes && fail "TATL_ALLOWED_USERS=duncan was accepted"
grep -q "github:<numeric id>" "$T/out" || fail "the message does not show the right form: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran with a bad allow-list"
echo "ok: a bad allowed user is refused"

# No storage with 32 GiB free: stop and say how much space is needed
STUB_PVESM_SMALL=1 var_ctid=9201 run --tarball "$tgz" --yes && fail "a storage without free space was accepted"
grep -q "32 GiB" "$T/out" || fail "the message does not say how much space is needed: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran without a storage"
echo "ok: no storage with enough free space refused"

# A var_ctid of an existing VM: refused, no pct create
var_ctid=9300 run --tarball "$tgz" --yes && fail "the id of an existing VM was accepted"
grep -q "in use" "$T/out" || fail "the message does not say the id is in use: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran for a VM id"
echo "ok: a VM id is refused"

# var_backup=yes without a storage: refused, no pct create
var_backup=yes var_ctid=9201 run --tarball "$tgz" --yes && fail "var_backup=yes without a storage was accepted"
grep -q "var_backup_storage" "$T/out" || fail "the message does not name var_backup_storage: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran without a backup storage"
echo "ok: var_backup=yes needs a storage"

# No terminal and no --yes: stop, no pct create
var_ctid=9201 run --tarball "$tgz" && fail "an install without a terminal and without --yes was accepted"
grep -q -- "--yes" "$T/out" || fail "the message does not name --yes: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran without --yes"
echo "ok: no terminal needs --yes"

# --- The host line does not update (issue #798) ---
# 9101 runs Tatl, 9102 is stopped with the tag, 9100 runs something else.
help_line() { grep -qF "Update Tatl inside its container:  pct enter $1   then type: update" "$T/out" || fail "no update help for $1: $(cat "$T/out")"; }
# shellcheck disable=SC2016 # the text holds a literal \$(curl ...)
paste_line='Command not found? Paste this once in the container: bash -c "$(curl -fsSL https://raw.githubusercontent.com/droosma/tatl/main/deploy/proxmox/install/tatl.sh)" tatl-update'
# No call that changes a container or the host, and no download.
nothing_changed() {
    if grep -Eq 'pct (create|start|stop|push|snapshot|delsnapshot|rollback|destroy)|pveam |pvesh create' "$LOG"; then
        fail "$1: a changing call ran: $(cat "$LOG")"
    fi
    if grep 'pct exec' "$LOG" | grep -Evq -- '-- (test -L /opt/tatl/current|cat /opt/tatl/current/VERSION)$'; then
        fail "$1: a pct exec other than a read ran: $(cat "$LOG")"
    fi
    [ ! -s "$CURL_LOG" ] || fail "$1: a download ran: $(cat "$CURL_LOG")"
}
# With PROOF_DIR set, the output of a case is saved there: the proof of the pull request.
proof() { if [ -n "${PROOF_DIR:-}" ]; then tr -d '\r' < "$T/out" > "$PROOF_DIR/$1"; fi; }

# 1. --update, without a terminal, with a terminal and with --tarball: exit 1, the help, no call at all.
for args in "--update 9201" "--update 9201 --tarball $tgz" "--update 9201 --yes" "--update 9201 --dry-run"; do
    rc=0
    # shellcheck disable=SC2086 # the words of args are the arguments
    run $args || rc=$?
    [ "$rc" = 1 ] || fail "$args exits $rc, expected 1: $(cat "$T/out")"
    help_line 9201
    grep -qF "$paste_line" "$T/out" || fail "the line for an older container is missing: $(cat "$T/out")"
    [ ! -s "$LOG" ] || fail "$args called a stub: $(cat "$LOG")"
    nothing_changed "$args"
    [ "$args" != "--update 9201" ] || proof update-without-terminal
done
rc=0
run_tty "$T/answers-none" --update 9201 || rc=$?
[ "$rc" = 1 ] || fail "--update on a terminal exits $rc, expected 1: $(cat "$T/out")"
help_line 9201
[ ! -s "$LOG" ] || fail "--update on a terminal called a stub: $(cat "$LOG")"
nothing_changed "--update on a terminal"
proof update-with-terminal
echo "ok: --update changes nothing and names the command update"

STUB_PCT_LIST='VMID Status Lock Name
9100       running                other
9101       running                tatl-prod
9102       stopped                tatl-old'
STUB_TAGS='9101 tatl
9102 tatl'
STUB_TATL_CTS=9101

# 2. A Tatl container exists, Enter: cancel is the default.
answers_file "$T/answers-cancel" 'What now?\t'
run_tty "$T/answers-cancel" || fail "Enter at the question does not exit 0: $(cat "$T/out")"
grep -q "9101  tatl-prod  release 0.1.0" "$T/out" || fail "the list lacks id, name and release: $(cat "$T/out")"
grep -qF "What now? [1] cancel, [2] install a second Tatl:" "$T/out" || fail "the question is wrong: $(cat "$T/out")"
grep -q "Nothing changed" "$T/out" || fail "Enter did not cancel: $(cat "$T/out")"
help_line 9101
grep -qF "$paste_line" "$T/out" || fail "the line for an older container is missing: $(cat "$T/out")"
grep -q "9100" "$T/out" && fail "a container without the tag is named: $(cat "$T/out")"
nothing_changed "Enter"
proof existing-enter
echo "ok: a Tatl container exists and Enter changes nothing"

# The stopped container is named with pct start before the help.
grep -q "9102  tatl-old  release unknown, the container is stopped: first start it with 'pct start 9102'" "$T/out" || fail "the stopped container is not named: $(cat "$T/out")"
start_at="$(grep -nF "pct start 9102" "$T/out" | head -n 1 | cut -d: -f1)"
help_at="$(grep -nF "pct enter 9102" "$T/out" | head -n 1 | cut -d: -f1)"
if [ -z "$help_at" ] || [ "$start_at" -ge "$help_at" ]; then fail "pct start does not come before the help: $(cat "$T/out")"; fi
# A host with only a stopped Tatl container asks too.
STUB_TATL_CTS='' run_tty "$T/answers-cancel" || fail "cancel with a stopped container failed: $(cat "$T/out")"
grep -q "pct start 9102" "$T/out" || fail "only stopped: not named: $(cat "$T/out")"
nothing_changed "only a stopped container"
echo "ok: a stopped Tatl container is named with pct start"

# 3. 2 installs a second Tatl: the questions go on as on an empty host. A bad answer is asked again first.
answers_file "$T/answers-second" 'What now?\t3' 'What now?\t2' \
    'Container id [9202]\t' 'Storage [local-lvm]\t' 'Network (dhcp\t' 'Create a daily vzdump backup job\t' 'Continue? [y/N]\ty'
run_tty "$T/answers-second" --tarball "$tgz" || fail "the second install failed: $(cat "$T/out")"
grep -q "'3' is not 1 or 2" "$T/out" || fail "a bad answer is not explained: $(cat "$T/out")"
grep -q "pct create 9202" "$LOG" || fail "2 did not install: $(cat "$LOG")"
grep -q "Tatl is installed in LXC 9202" "$T/out" || fail "the second install did not finish: $(cat "$T/out")"
echo "ok: 2 installs a second Tatl"

# The end of the input at the question (Ctrl-D) cancels.
answers_file "$T/answers-eof" 'What now?\t\004'
run_tty "$T/answers-eof" || fail "the end of the input does not exit 0: $(cat "$T/out")"
grep -q "Nothing changed" "$T/out" || fail "the end of the input did not cancel: $(cat "$T/out")"
nothing_changed "the end of the input"
echo "ok: the end of the input cancels"

# A release that cannot be read is unknown.
STUB_VERSION_FAIL=1 run_tty "$T/answers-cancel" || fail "an unreadable release stops the script: $(cat "$T/out")"
grep -q "9101  tatl-prod  release unknown" "$T/out" || fail "the release is not unknown: $(cat "$T/out")"
echo "ok: an unreadable release is shown as unknown"

# Semicolon tags: 'pct config' prints multiple tags separated by semicolons. The fixed tag tatl is the match,
# not $var_tags.
STUB_TAGS='9101 prod;tatl
9102 tatl;legacy'
var_tags=legacy
run_tty "$T/answers-cancel" || fail "cancel with semicolon tags failed: $(cat "$T/out")"
grep -q "9101  tatl-prod  release 0.1.0" "$T/out" || fail "the container with the second tag is not named: $(cat "$T/out")"
grep -q "pct start 9102" "$T/out" || fail "the stopped container with the second tag is not named: $(cat "$T/out")"
var_tags=
echo "ok: semicolon tags are split"

# Two running Tatl containers: the pct exec stub reads its standard input, like the real pct exec that
# forwards it. Without </dev/null in pct_exec, the first exec reads the rows that are left.
STUB_PCT_LIST='VMID Status Lock Name
9101       running                tatl-prod
9102       running                tatl-two'
STUB_TAGS='9101 tatl
9102 tatl'
STUB_TATL_CTS='9101 9102'
run_tty "$T/answers-cancel" || fail "cancel with two Tatl containers failed: $(cat "$T/out")"
grep -q "9101  tatl-prod  release 0.1.0" "$T/out" || fail "the first container is not named: $(cat "$T/out")"
grep -q "9102  tatl-two  release 0.1.0" "$T/out" || fail "the second container is missed: $(cat "$T/out")"
help_line 9101
help_line 9102
echo "ok: two Tatl containers are both named"

# 4. No Tatl container (a tagged one that holds no Tatl): no question, the install as now.
STUB_TATL_CTS=''
run_tty "$T/answers-defaults" --tarball "$tgz" || fail "install without a Tatl container failed: $(cat "$T/out")"
grep -q "What now?" "$T/out" && fail "a question about existing containers without one: $(cat "$T/out")"
grep -q "pct create 9202" "$LOG" || fail "no install: $(cat "$LOG")"
echo "ok: no Tatl container installs as before"

# 5. --yes without a terminal with a Tatl container: the install as now.
STUB_TATL_CTS='9101 9102' STUB_PCT_LIST="$STUB_PCT_LIST" STUB_TAGS="$STUB_TAGS" var_ctid=9201 run --tarball "$tgz" --yes \
    || fail "--yes without a terminal failed: $(cat "$T/out")"
grep -q "pct create 9201" "$LOG" || fail "--yes did not install: $(cat "$LOG")"
grep -q "What now?" "$T/out" && fail "--yes asked about the containers"
echo "ok: --yes without a terminal installs as before"

# 14. The wait-quiet command of the container script (install/tatl.sh): a failed query (psql error,
#     PostgreSQL down) is not a busy count. The su stub fails like psql when the database is down. With
#     0 seconds one failed query exits 2; with a wait it keeps trying until the wait ends and then exits
#     2. It never reports "Not quiet".
cat > "$T/bin/su" <<'S'
#!/usr/bin/env bash
echo "su $*" >> "$LOG"
echo "psql: error: connection to server failed (stub)" >&2
exit 1
S
chmod +x "$T/bin/su"
container_script="$repo/deploy/proxmox/install/tatl.sh"
rc=0
bash "$container_script" wait-quiet 0 > "$T/out" 2>&1 || rc=$?
[ "$rc" = 2 ] || fail "wait-quiet 0 exits $rc on a failed query, expected 2: $(cat "$T/out")"
grep -q "the quiet check failed" "$T/out" || fail "the message does not say the check failed: $(cat "$T/out")"
grep -q "Not quiet" "$T/out" && fail "a failed query is reported as not quiet"
rc=0
bash "$container_script" wait-quiet 1 > "$T/out" 2>&1 || rc=$?
[ "$rc" = 2 ] || fail "wait-quiet 1 exits $rc on a failed query, expected 2: $(cat "$T/out")"
grep -q "The quiet query failed" "$T/out" || fail "the wait does not report the failed query: $(cat "$T/out")"
grep -q "Not quiet" "$T/out" && fail "a failed query is reported as not quiet"
echo "ok: a failed quiet query of the container script exits 2, not 1"
