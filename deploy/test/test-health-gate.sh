#!/usr/bin/env bash
# Shell test for the health gate in tatl.sh: wait_healthy, and cmd_update with stubs (switch back, previous, tools of the new release).
# Usage: deploy/test/test-health-gate.sh
# Stubs and variables are used by the functions loaded with eval.
# shellcheck disable=SC2329,SC2317,SC2034
set -u
cd "$(dirname "$0")/../proxmox/install" || exit 1
fail=0
work="$(mktemp -d)" || exit 1
trap 'rm -rf "$work"' EXIT

# Load only the function; stub curl, rc-service, sleep and seq so a failing gate returns at once.
eval "$(sed -n '/^wait_healthy() {/,/^}/p' tatl.sh)"
sleep() { :; }
seq() { echo 1; }
gate_case() { # name, curl result, worker result, expected status
    curl_rc="$2" worker_rc="$3"
    curl() { return "$curl_rc"; }
    rc-service() { return "$worker_rc"; }
    wait_healthy >/dev/null 2>&1
    local got=$?
    if [ "$got" = "$4" ]; then echo "ok   $1"; else echo "FAIL $1 (exit $got, want $4)"; fail=1; fi
}
gate_case "/health 200 and worker started passes" 0 0 0
gate_case "/health fails" 22 0 1
gate_case "worker not started" 0 1 1

update_case() { # name, gate result (0|1), expected current release, expected previous ("" = none)
    local t gate="$2"
    t="$(mktemp -d "$work/XXXXXX")"
    mkdir -p "$t/new/deploy/proxmox/install" "$t/root/releases/1.0.0" "$t/lib" "$t/data"
    echo 2.0.0 > "$t/new/VERSION"
    : > "$t/new/efbundle"
    # The new release's own script: its tool list has one more file.
    cat > "$t/new/deploy/proxmox/install/tatl.sh" <<EOT
#!/bin/sh
case "\$1" in tools) touch "$t/lib/extra.sh" ;; esac
EOT
    tar -czf "$t/rel.tgz" -C "$t/new" .
    ln -s releases/1.0.0 "$t/root/current"
    (
        eval "$(sed '$d' tatl.sh)"
        set +u
        ROOT="$t/root" LIB_DIR="$t/lib" DATA_ROOT="$t/data"
        load_env() { :; }; check_tarball() { RELEASE_VERSION=2.0.0; }
        chown() { :; }; install_tools() { cp "$1/deploy/proxmox/install/tatl.sh" "$LIB_DIR/tatl.sh"; }; migrate() { :; }; grant_app_role() { :; }; prune_releases() { :; }
        rc-service() { return 1; }
        wait_healthy() { return "$gate"; }
        cmd_update --from "$t/rel.tgz"
    ) >"$t/out" 2>&1
    local status=$? got
    got="$(basename "$(readlink "$t/root/current")")"
    [ "$got" = "$3" ] || { echo "FAIL update: $1 (current $got, want $3)"; sed 's/^/     /' "$t/out"; fail=1; return; }
    [ "$status" = "$((gate))" ] || { echo "FAIL update: $1 (exit $status)"; fail=1; return; }
    [ "$(cat "$t/root/previous" 2>/dev/null)" = "$4" ] || { echo "FAIL update: $1 (previous is not '$4')"; fail=1; return; }
    [ -e "$t/lib/extra.sh" ] || { echo "FAIL update: $1 (tool of the new release missing)"; fail=1; return; }
    echo "ok   update: $1"
}
update_case "not healthy: switches back, exit 1, no previous" 1 1.0.0 ""
update_case "healthy: stays on the new release, previous written" 0 2.0.0 1.0.0
exit $fail
