#!/usr/bin/env bash
# Tests the OTLP settings of the Proxmox scripts against a temp root. No container, no root. Part of the factory verify gate.
set -euo pipefail
cd "$(dirname "$0")/../.."
fail() { echo "FAIL: $*" >&2; exit 1; }
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/etc/tatl" "$T/etc/nftables.d" "$T/bin"

# install/tatl.sh and tatl-install.sh with their absolute paths moved into the temp root; rc-service is a stub.
for s in tatl tatl-install; do sed "s#/etc/#$T/etc/#g" "deploy/proxmox/install/$s.sh" > "$T/$s.sh"; done
printf '#!/bin/sh\nexit 0\n' > "$T/bin/rc-service"; chmod +x "$T/bin/rc-service"
export PATH="$T/bin:$PATH"

# --- the installer writes the lines (functions cut out of tatl-install.sh: its main needs root and Alpine)
eval "$(sed -n '/^line()/p;/^otel_lines()/,/^}/p;/^write_file()/,/^}/p' "$T/tatl-install.sh")"
write() { { line TATL_PORT 8080; otel_lines; } | write_file "$T/etc/tatl/tatl.env" "$(id -u):$(id -g)" 0600; }
TATL_OTLP_ENDPOINT=http://192.168.1.60:4318 TATL_OTLP_HEADERS='Authorization=Bearer s3cret-token' write
env_file="$T/etc/tatl/tatl.env"
grep -q "^OTEL_EXPORTER_OTLP_ENDPOINT='http://192.168.1.60:4318'$" "$env_file" || fail "no endpoint line"
grep -q "^OTEL_EXPORTER_OTLP_PROTOCOL='http/protobuf'$" "$env_file" || fail "no protocol line"
grep -q "^OTEL_EXPORTER_OTLP_HEADERS='Authorization=Bearer s3cret-token'$" "$env_file" || fail "no headers line"
[ "$(stat -c %a "$env_file")" = 600 ] || fail "env file mode is not 0600"
echo "ok: env file has the three lines, mode 0600"
echo "--- generated env file (headers masked)"; sed -E "s/^(OTEL_EXPORTER_OTLP_HEADERS=).*/\1'***'/" "$env_file"

TATL_OTLP_ENDPOINT='' TATL_OTLP_HEADERS='' write
grep -q '^OTEL_' "$env_file" && fail "an empty endpoint wrote OTEL_ lines"
echo "ok: empty endpoint writes no OTEL_ lines"

# --- tatl-install.sh keeps the values on a second run (existing + remember)
eval "$(sed -n '/^existing()/,/^}/p;/^remember()/,/^}/p' "$T/tatl-install.sh")"
# shellcheck disable=SC2034 # read by existing(), which was cut out above
WEB_ENV="$env_file" WORKER_ENV=/nonexistent MIGRATE_ENV=/nonexistent
TATL_OTLP_ENDPOINT=http://192.168.1.60:4318 TATL_OTLP_HEADERS=h write
unset TATL_OTLP_ENDPOINT TATL_OTLP_HEADERS TATL_HOSTNAME TATL_NGINX_IP TATL_ALLOWED_USERS TATL_GH_CLIENT_ID TATL_GH_CLIENT_SECRET TATL_PORT
remember
[ "$TATL_OTLP_ENDPOINT $TATL_OTLP_HEADERS" = "http://192.168.1.60:4318 h" ] || fail "second run lost the values"
echo "ok: second run keeps the values"

# --- tatl-otel: set, keep headers, clear (update never touches the env files: it only swaps the release)
cp "$env_file" "$T/etc/tatl/worker.env"
chmod 0640 "$env_file"
otel() { bash "$T/tatl.sh" otel "$@"; }
# restart needs systems that do not exist here: stub the function through a wrapper
sed -i 's/^cmd_restart() {/cmd_restart() { return 0; }\n_unused() {/' "$T/tatl.sh"
TATL_OTLP_HEADERS='Authorization=Bearer new' otel http://192.168.1.70:4318 >/dev/null
[ "$(grep -c "ENDPOINT='http://192.168.1.70:4318'" "$env_file" "$T/etc/tatl/worker.env" | tr '\n' ' ')" = "$env_file:1 $T/etc/tatl/worker.env:1 " ] || fail "otel did not change both files"
grep -q "HEADERS='Authorization=Bearer new'" "$env_file" || fail "otel did not set the headers"
[ "$(grep -c '^OTEL_EXPORTER_OTLP_ENDPOINT' "$env_file")" = 1 ] || fail "duplicate endpoint lines"
[ "$(stat -c %a "$env_file")" = 640 ] || fail "otel changed the file mode"
grep -q "ip daddr 192.168.1.70 tcp dport 4318 accept" "$T/etc/nftables.d/tatl-otel.nft" || fail "no firewall rule for the endpoint"
otel http://192.168.1.80:4318 >/dev/null
grep -q "HEADERS='Authorization=Bearer new'" "$env_file" || fail "headers were not kept"
otel off >/dev/null
grep -q '^OTEL_' "$env_file" "$T/etc/tatl/worker.env" && fail "off left OTEL_ lines"
grep -q '^TATL_PORT' "$env_file" || fail "off removed other lines"
[ ! -e "$T/etc/nftables.d/tatl-otel.nft" ] || fail "off left the firewall rule"
otel "bad url" >/dev/null 2>&1 && fail "a bad endpoint was accepted"
echo "ok: tatl-otel sets, keeps headers, clears and refuses a bad URL"
