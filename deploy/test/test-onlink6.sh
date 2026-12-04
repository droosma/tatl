#!/usr/bin/env bash
# Shell test for tatl-onlink6.sh with stubs for ip and nft.
# Usage: deploy/test/test-onlink6.sh
# has is called through check.
# shellcheck disable=SC2329,SC2317
set -u
cd "$(dirname "$0")/../proxmox/install" || exit 1
script="$PWD/tatl-onlink6.sh"
fail=0
t="$(mktemp -d)"
trap 'rm -rf "$t"' EXIT
mkdir "$t/bin"
printf '#!/bin/sh\ncat "%s/routes"\n' "$t" > "$t/bin/ip"
cat > "$t/bin/nft" <<EOT
#!/bin/sh
echo "\$*" >> "$t/calls"
[ "\$1" = -f ] && cat >> "$t/rules"
exit 0
EOT
chmod +x "$t/bin/ip" "$t/bin/nft"

run() { : > "$t/calls"; : > "$t/rules"; PATH="$t/bin:$PATH" sh "$script"; }
check() { if "${@:2}"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
has() { grep -q -- "$1" "$t/rules"; }

cat > "$t/routes" <<'EOT'
2001:db8:1::/64 dev eth0 proto kernel metric 256 expires 86390sec pref medium
fd00:1::/64 dev eth0 proto ra metric 1024 pref medium
fe80::/64 dev eth0 proto kernel metric 256 pref medium
2001:db8:9::/64 via fe80::1 dev eth0 metric 1024
default via fe80::1 dev eth0 proto ra metric 1024
EOT
run
check "rejects the on-link prefixes for tatl-worker" has 'skuid tatl-worker ip6 daddr { 2001:db8:1::/64,fd00:1::/64,fe80::/64 } reject'
check "skips routed prefixes and default" bash -c "! grep -q 'db8:9\|default' '$t/rules'"
check "replaces the table first" grep -q '^delete table inet tatl_onlink6' "$t/calls"

echo "default via fe80::1 dev eth0" > "$t/routes"
run
check "no on-link prefix: no rules, table removed" bash -c "[ ! -s '$t/rules' ] && grep -q '^delete table' '$t/calls'"
exit $fail
