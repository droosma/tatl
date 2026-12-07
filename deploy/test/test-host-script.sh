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
export LOG="$T/calls.log"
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
chmod +x "$T/bin/"*
export PATH="$T/bin:$PATH"

# A release tarball that holds the install scripts, with a checksum.
mkdir -p "$T/rel/stage/deploy/proxmox/install"
cp deploy/proxmox/install/tatl-install.sh deploy/proxmox/install/tatl.sh "$T/rel/stage/deploy/proxmox/install/"
tgz="$T/rel/tatl-0.1.0-linux-musl-x64.tar.gz"
tar -C "$T/rel/stage" -czf "$tgz" deploy
(cd "$T/rel" && sha256sum "$(basename "$tgz")" > "$(basename "$tgz").sha256")

export TATL_HOSTNAME=tatl.example.com TATL_NGINX_IP=192.168.1.10 TATL_PORT=8080 TATL_ALLOWED_USERS=github:1
export TATL_GH_CLIENT_ID=cid TATL_GH_CLIENT_SECRET=s3cret-value-xyz
export var_backup=no
run() { : > "$LOG"; rm -f "$LOG.answers"; bash "$script" "$@" > "$T/out" 2>&1 < /dev/null; }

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

# backup
var_backup=yes var_ctid=9201 run --tarball "$tgz" || fail "install with backup failed"
[ "$(grep -c 'pvesh create /cluster/backup' "$LOG")" = 1 ] || fail "expected one backup call"
grep -q -- "--vmid 9201" "$LOG" || fail "backup job lacks the guest id"
grep -q -- "keep-daily=7,keep-weekly=4" "$LOG" || fail "backup retention missing"
echo "ok: backup job"
