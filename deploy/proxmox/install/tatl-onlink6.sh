#!/bin/sh
# Reject worker (skuid tatl-worker) traffic to the on-link IPv6 prefixes of this container.
# On a SLAAC LAN the global prefix is not in the fixed ranges of tatl.nft, so the worker could reach LAN hosts.
# Run by tatl-worker start_pre as root. Idempotent: it rebuilds its own table. Fails (exit 1) if it cannot set the rules.
# Restart tatl-worker after the router announces a new prefix.
set -eu

routes="$(ip -6 route show)"
# On-link prefix = a route without a gateway and without default, for example "2001:db8:1::/64 dev eth0 proto kernel".
prefixes="$(printf '%s\n' "$routes" | awk '$1 ~ /\// && $1 != "default" && !/ via / { print $1 }' | sort -u | paste -sd, -)"

nft delete table inet tatl_onlink6 2>/dev/null || true
[ -n "$prefixes" ] || exit 0
nft -f - <<RULES
table inet tatl_onlink6 {
	chain output {
		type filter hook output priority 0; policy accept;
		meta skuid tatl-worker ip6 daddr { $prefixes } reject comment "no on-link IPv6 prefix"
	}
}
RULES
