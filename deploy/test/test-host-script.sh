#!/usr/bin/env bash
# Tests deploy/proxmox/ct/tatl.sh with stub pct, pveam, pvesh and id on the PATH. No Proxmox, no Docker.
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
    "pct list") printf 'VMID Status Name\n9100 running other\n' ;;
    "pveam list") echo "local:vztmpl/alpine-3.23-default_20260101_amd64.tar.xz" ;;
    "pct exec")
        # Real pct exec has PATH=/sbin:/bin:/usr/sbin:/usr/bin: a bare tatl-* command is not found (exit 127).
        if printf '%s\n' "$*" | grep -Eq '(^|[ ;"'"'"'])tatl-(status|update|rollback|backup)( |$)'; then
            echo "pct exec: bare command, not in PATH=/sbin:/bin:/usr/sbin:/usr/bin: $*" >&2; exit 127
        fi ;;
    "pct push") case "$4" in *"/answers") cp "$3" "$LOG.answers" ;; esac ;;
esac
exit 0
S
done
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
out="" url=""
while [ $# -gt 0 ]; do
    case "$1" in
        -o) out="$2"; shift 2 ;;
        -w | --retry | --max-time) shift 2 ;;
        -*) shift ;;
        *) url="$1"; shift ;;
    esac
done
serve() {  # serve <src> <out>: a missing fixture file is a 404
    if [ ! -f "$1" ]; then echo "curl: (22) The requested URL returned error: 404" >&2; exit 22; fi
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

# A release tarball that holds the install scripts, with a checksum and a provenance bundle.
mkdir -p "$T/rel/stage/deploy/proxmox/install"
cp deploy/proxmox/install/tatl-install.sh deploy/proxmox/install/tatl.sh "$T/rel/stage/deploy/proxmox/install/"
tgz="$T/rel/tatl-0.1.0-linux-musl-x64.tar.gz"
tar -C "$T/rel/stage" -czf "$tgz" deploy
(cd "$T/rel" && sha256sum "$(basename "$tgz")" > "$(basename "$tgz").sha256")
echo '{"stub":true}' > "$tgz.sigstore.json"

# Releases for the download mode: STUB_ROOT holds the three release files per tag, STUB_RAW the install scripts.
make_release() {
    local v="$1" dir stage
    dir="$STUB_ROOT/v$v"; stage="$T/rel/stage-$v"
    rm -rf "$stage"
    mkdir -p "$dir" "$stage/deploy/proxmox/install" "$STUB_RAW/v$v/deploy/proxmox/install"
    cp deploy/proxmox/install/tatl-install.sh deploy/proxmox/install/tatl.sh "$stage/deploy/proxmox/install/"
    tar -C "$stage" -czf "$dir/tatl-$v-linux-musl-x64.tar.gz" deploy
    (cd "$dir" && sha256sum "tatl-$v-linux-musl-x64.tar.gz" > "tatl-$v-linux-musl-x64.tar.gz.sha256")
    echo '{"stub":true}' > "$dir/tatl-$v-linux-musl-x64.tar.gz.sigstore.json"
    cp deploy/proxmox/install/tatl.sh deploy/proxmox/install/tatl-install.sh "$STUB_RAW/v$v/deploy/proxmox/install/"
}
make_release 0.2.0
make_release 0.3.0

export TATL_HOSTNAME=tatl.example.com TATL_NGINX_IP=192.168.1.10 TATL_PORT=8080 TATL_ALLOWED_USERS=github:1
export TATL_GH_CLIENT_ID=cid TATL_GH_CLIENT_SECRET=s3cret-value-xyz
export var_backup=no
run() { : > "$LOG"; : > "$CURL_LOG"; rm -f "$LOG.answers"; bash "$script" "$@" > "$T/out" 2>&1 < /dev/null; }
# The form the issue describes: the script piped from GitHub, with bash -c.
run_pipe() { : > "$LOG"; : > "$CURL_LOG"; rm -f "$LOG.answers"; bash -c "$(cat "$script")" -- "$@" > "$T/out" 2>&1 < /dev/null; }

# dry run
var_ctid=9201 run --tarball "$tgz" --dry-run || fail "dry run failed: $(cat "$T/out")"
for want in "pct create 9201" "--memory 2048" "--swap 1024" "--unprivileged 1" "--tags tatl" "--rootfs local-lvm:32" "nesting=0"; do
    grep -q -- "$want" "$T/out" || fail "dry run lacks '$want': $(cat "$T/out")"
done
[ ! -s "$LOG" ] || fail "dry run called a stub: $(cat "$LOG")"
grep -q 's3cret' "$T/out" && fail "dry run printed the secret"
echo "ok: dry run"

# dry run with an OTLP endpoint: the answers file carries it, the output and the arguments carry no secret
var_otel_endpoint=http://192.168.1.60:4318 TATL_OTLP_HEADERS='Authorization=Bearer otel-secret-abc' var_ctid=9201 run --tarball "$tgz" --dry-run || fail "otel dry run failed"
grep -q 'otel-secret' "$T/out" && fail "dry run printed the OTLP headers"
var_otel_endpoint=http://192.168.1.60:4318 TATL_OTLP_HEADERS='Authorization=Bearer otel-secret-abc' var_ctid=9201 run --tarball "$tgz" || fail "otel install failed"
grep -q "^TATL_OTLP_ENDPOINT=http://192.168.1.60:4318$" "$LOG.answers" || fail "answers lack the OTLP endpoint"
grep -q "^TATL_OTLP_HEADERS=.*otel-secret-abc" "$LOG.answers" || fail "answers lack the OTLP headers"
grep -q 'otel-secret' "$LOG" && fail "the OTLP headers are in the command arguments"
var_ctid=9201 run --tarball "$tgz" || fail "install without OTLP failed"
grep -q "^TATL_OTLP_ENDPOINT=''$\|^TATL_OTLP_ENDPOINT=$" "$LOG.answers" || fail "empty endpoint missing from answers"
echo "ok: OTLP answers"

# no var_ctid
run --tarball "$tgz" && fail "no var_ctid was accepted"
grep -q var_ctid "$T/out" || fail "message does not name var_ctid"
echo "ok: var_ctid required"

# id in use
var_ctid=9100 run --tarball "$tgz" && fail "a used id was accepted"
grep -q "pct create" "$LOG" && fail "pct create ran for a used id"
echo "ok: used id refused"

# wrong checksum
cp "$tgz" "$T/rel/bad.tar.gz"
echo "0000000000000000000000000000000000000000000000000000000000000000  bad.tar.gz" > "$T/rel/bad.tar.gz.sha256"
var_ctid=9201 run --tarball "$T/rel/bad.tar.gz" && fail "a wrong checksum was accepted"
grep -q "pct create" "$LOG" && fail "pct create ran after a checksum failure"
echo "ok: wrong checksum refused"

# install
var_ctid=9201 run --tarball "$tgz" || fail "install failed: $(cat "$T/out")"
grep -q "s3cret" "$LOG" && fail "a secret is in the command arguments"
grep -q "s3cret" "$LOG.answers" || fail "answers file lacks the secret"
grep -q "pct push 9201 .*/answers /root/tatl-setup/answers --perms 0600" "$LOG" || fail "answers not pushed with mode 0600"
grep -q -- "tatl-install.sh\" --answers" "$LOG" || fail "installer did not run"
grep -q "pct exec 9201 -- /usr/local/bin/tatl-status" "$LOG" || fail "no tatl-status"
grep -q pvesh "$LOG" && fail "backup job created with var_backup=no"
echo "ok: install"

# update
var_ctid='' run --update 9201 --tarball "$tgz" || fail "update failed: $(cat "$T/out")"
grep -q "pct push 9201 $tgz /root/tatl-update/" "$LOG" || fail "tarball not pushed"
grep -q "pct push 9201 $tgz.sha256 " "$LOG" || fail ".sha256 not pushed"
grep -q "pct exec 9201 -- sh -c .*/usr/local/bin/tatl-update --from" "$LOG" || fail "tatl-update not run"
grep -q "pct create" "$LOG" && fail "update created a container"
echo "ok: update"

# download mode, piped as the issue describes: the newest release, the three release files and the scripts of the same tag
var_ctid=9201 run_pipe || fail "download install failed: $(cat "$T/out")"
grep -q "https://github.com/droosma/tatl/releases/latest" "$CURL_LOG" || fail "no lookup of the newest release"
grep -q "releases/download/v0.2.0/tatl-0.2.0-linux-musl-x64.tar.gz" "$CURL_LOG" || fail "the tarball of the newest release is not downloaded"
grep -q "raw.githubusercontent.com/droosma/tatl/v0.2.0/deploy/proxmox/install/tatl.sh" "$CURL_LOG" || fail "the install scripts do not come from the same tag"
for f in "" ".sha256" ".sigstore.json"; do
    grep -q "pct push 9201 .*/tatl-0.2.0-linux-musl-x64.tar.gz$f /root/tatl-setup/tatl-0.2.0-linux-musl-x64.tar.gz$f --perms 0600" "$LOG" || fail "tatl-0.2.0-linux-musl-x64.tar.gz$f not pushed"
done
grep -q -- "tatl-install.sh\" --answers" "$LOG" || fail "the installer did not run"
echo "ok: download install of the newest release"

# --version: that tag, and no lookup of the newest
var_ctid=9201 run_pipe --version v0.3.0 || fail "--version install failed: $(cat "$T/out")"
grep -q "releases/download/v0.3.0/tatl-0.3.0-linux-musl-x64.tar.gz" "$CURL_LOG" || fail "the tarball of v0.3.0 is not downloaded"
grep -q "releases/latest" "$CURL_LOG" && fail "--version still looked up the newest release"
grep -q "raw.githubusercontent.com/droosma/tatl/v0.3.0/deploy/proxmox/install/tatl.sh" "$CURL_LOG" || fail "the scripts do not come from v0.3.0"
echo "ok: --version download"

# a downloaded file with a wrong checksum
make_release 0.4.0
echo "0000000000000000000000000000000000000000000000000000000000000000  tatl-0.4.0-linux-musl-x64.tar.gz" > "$STUB_ROOT/v0.4.0/tatl-0.4.0-linux-musl-x64.tar.gz.sha256"
STUB_LATEST_TAG=v0.4.0 var_ctid=9201 run_pipe && fail "a wrong checksum was accepted"
grep -q "checksum mismatch" "$T/out" || fail "the message does not name the checksum: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran after a checksum failure"
echo "ok: wrong download checksum refused"

# a release without its .sigstore.json
make_release 0.5.0
rm "$STUB_ROOT/v0.5.0/tatl-0.5.0-linux-musl-x64.tar.gz.sigstore.json"
STUB_LATEST_TAG=v0.5.0 var_ctid=9201 run_pipe && fail "a release without .sigstore.json was accepted"
grep -q "sigstore.json" "$T/out" || fail "the message does not name .sigstore.json: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran without the provenance bundle"
echo "ok: missing .sigstore.json refused"

# --update without --tarball: the new tatl.sh and its release command
run_pipe --update 9201 || fail "download update failed: $(cat "$T/out")"
grep -q "pct push 9201 .*/tatl-0.2.0-linux-musl-x64.tar.gz /root/tatl-update/tatl-0.2.0-linux-musl-x64.tar.gz --perms 0600" "$LOG" || fail "tarball not pushed"
grep -q "\.sha256 /root/tatl-update/" "$LOG" || fail ".sha256 not pushed"
grep -q "\.sigstore.json /root/tatl-update/" "$LOG" || fail ".sigstore.json not pushed"
grep -q "pct push 9201 .*/tatl.sh /root/tatl-update/tatl.sh --perms 0700" "$LOG" || fail "the new tatl.sh not pushed"
grep -qF 'tatl.sh" release' "$LOG" || fail "the release command did not run"
grep -q "pct create" "$LOG" && fail "update created a container"
echo "ok: update from the newest release"

# a host that is not x86_64
STUB_ARCH=aarch64 var_ctid=9201 run_pipe --dry-run && fail "aarch64 was accepted"
grep -q "x86_64" "$T/out" || fail "the message does not name x86_64: $(cat "$T/out")"
[ ! -s "$CURL_LOG" ] || fail "aarch64 downloaded something: $(cat "$CURL_LOG")"
grep -q "pct create" "$LOG" && fail "pct create ran on aarch64"
echo "ok: aarch64 refused"

# --tarball without its .sigstore.json
cp "$tgz" "$T/rel/nosig.tar.gz"
(cd "$T/rel" && sha256sum nosig.tar.gz > nosig.tar.gz.sha256)
var_ctid=9201 run --tarball "$T/rel/nosig.tar.gz" && fail "--tarball without .sigstore.json was accepted"
grep -q -- "--skip-provenance" "$T/out" || fail "the message does not name --skip-provenance: $(cat "$T/out")"
grep -q "pct create" "$LOG" && fail "pct create ran without the provenance bundle"
var_ctid=9201 run --tarball "$T/rel/nosig.tar.gz" --skip-provenance --dry-run || fail "--skip-provenance was refused"
grep -qF -- "--skip-provenance" "$T/out" || fail "the container command lacks --skip-provenance"
echo "ok: --tarball provenance bundle"

# backup
var_backup=yes var_ctid=9201 run --tarball "$tgz" || fail "install with backup failed"
[ "$(grep -c 'pvesh create /cluster/backup' "$LOG")" = 1 ] || fail "expected one backup call"
grep -q -- "--vmid 9201" "$LOG" || fail "backup job lacks the guest id"
grep -q -- "keep-daily=7,keep-weekly=4" "$LOG" || fail "backup retention missing"
echo "ok: backup job"
