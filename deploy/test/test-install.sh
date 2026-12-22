#!/usr/bin/env bash
# Emulation of the Proxmox install. Needs Docker and the .NET SDK. Runs in CI (ci.yml, job install-emulation), not in factory verify.
# An Alpine container with OpenRC as PID 1 stands in for the LXC (deploy/test/lxc-emulation.Dockerfile): 3.23 on
# x86_64, 3.24 on arm64, as the templates that the host script picks.
# A second container stands in for nginx (allowed by the firewall), a third for another host on the network (refused).
# Usage: deploy/test/test-install.sh   (KEEP=1 keeps the containers for inspection)
# The release is built once into dist/ and reused; delete dist/tatl-0.0.0-testbase-* after a code change.
set -euo pipefail
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")/../.."

case "$(docker info --format '{{.Architecture}}')" in
    aarch64 | arm64) rid=linux-musl-arm64 other_rid=linux-musl-x64 alpine=3.24 ;;
    *) rid=linux-musl-x64 other_rid=linux-musl-arm64 alpine=3.23 ;;
esac
V1=0.0.1-test1
NET=tatl-test LXC=tatl-lxc NGINX=tatl-nginx OTHER=tatl-other
NGINX_IP=172.31.251.20 LXC_IP=172.31.251.10 OTHER_IP=172.31.251.30
HOST=tatl.example.test
failures=0

pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; failures=$((failures + 1)); }
# A failed check prints the output of its command, indented, to show why.
check() {
    local name="$1" out; shift
    if out="$("$@" 2>&1)"; then pass "$name"; else fail "$name"; printf '%s\n' "$out" | tail -n 20 | sed 's/^/      /'; fi
}
# Every command in the LXC stand-in gets the PATH of a real 'pct exec': no /usr/local/bin (Docker has it).
lxc_exec=(docker exec -e PATH=/sbin:/bin:/usr/sbin:/usr/bin)
lxc() { timeout 300 "${lxc_exec[@]}" "$LXC" sh -c "$*"; }
from_nginx() { timeout 60 docker exec "$NGINX" sh -c "$*"; }
psql_tatl() { lxc "su -s /bin/sh postgres -c \"psql -tA -d tatl -c \\\"$1\\\"\""; }
cleanup() { docker rm -f "$LXC" "$NGINX" "$OTHER" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
if [ "${KEEP:-0}" != 1 ]; then trap cleanup EXIT; fi

# One build like CI (reused when it exists), repacked with the current deploy/ scripts.
BASE=0.0.0-testbase
tarball() { echo "dist/tatl-$1-$rid.tar.gz"; }
repack() {
    local version="$1" drop="${2:-}" tmp; tmp="$(mktemp -d)"
    tar -xzf "$(tarball "$BASE")" -C "$tmp"
    if [ -n "$drop" ]; then rm "$tmp/$drop"; fi
    echo "$version" > "$tmp/VERSION"
    rm -rf "$tmp/deploy" && mkdir "$tmp/deploy" && cp -R deploy/proxmox "$tmp/deploy/"
    tar -C "$tmp" -czf "$(tarball "$version")" VERSION app worker efbundle deploy
    printf '%s  %s\n' "$(sha256sum < "$(tarball "$version")" | cut -d ' ' -f 1)" "$(basename "$(tarball "$version")")" > "$(tarball "$version").sha256"
    rm -rf "$tmp"
}
[ -f "$(tarball "$BASE")" ] || bash deploy/build-release.sh "$BASE" "$rid"
repack "$V1"

echo "== Starting the containers"
cleanup
docker build -q --build-arg ALPINE="$alpine" -t tatl-lxc-emu -f deploy/test/lxc-emulation.Dockerfile deploy/test >/dev/null
docker network create --subnet 172.31.251.0/24 "$NET" >/dev/null
docker run -d --name "$LXC" --hostname tatl --network "$NET" --ip "$LXC_IP" --cap-add NET_ADMIN --memory 4g tatl-lxc-emu >/dev/null
docker run -d --name "$NGINX" --network "$NET" --ip "$NGINX_IP" "alpine:$alpine" sleep infinity >/dev/null
docker run -d --name "$OTHER" --network "$NET" --ip "$OTHER_IP" "alpine:$alpine" sleep infinity >/dev/null
timeout 120 docker exec "$NGINX" apk add -q curl
timeout 120 docker exec "$OTHER" apk add -q curl
# Docker only: the container's resolver 127.0.0.11 works through NAT rules in the container, and nftables'
# "flush ruleset" removes them. A Proxmox LXC has a real resolver, so use Docker's upstream resolver directly.
# A loopback upstream (systemd-resolved on a CI runner) is not reachable from the container: use a public one.
lxc "ns=\$(sed -n 's/^# ExtServers: \[host(\([0-9.]*\))\].*/\1/p' /etc/resolv.conf); case \"\$ns\" in ''|127.*) ns=1.1.1.1 ;; esac; printf 'nameserver %s\n' \"\$ns\" > /etc/resolv.conf"
V1_FILE="/root/$(basename "$(tarball "$V1")")"
docker cp "$(tarball "$V1")" "$LXC:/root/"
docker cp "$(tarball "$V1").sha256" "$LXC:/root/"
# The host script pushes the installer and tatl.sh next to each other, as it pushes them from the tarball.
docker cp deploy/proxmox/install/tatl-install.sh "$LXC:/root/"
docker cp deploy/proxmox/install/tatl.sh "$LXC:/root/"
check "sshd runs before the install (template stand-in)" lxc "pgrep sshd"

echo "== Refused tarball on a fresh container"
# The same tarball with a checksum of zeros: the install must stop before the package step.
lxc "mkdir -p /root/bad && cp $V1_FILE /root/bad/ && printf '%064d  %s\n' 0 $(basename "$V1_FILE") > /root/bad/$(basename "$V1_FILE").sha256"
lxc "apk add -q bash"
bad_checksum_refused() {
    local out status=0
    out="$(timeout 300 "${lxc_exec[@]}" "$LXC" sh -c "env TATL_HOSTNAME=$HOST TATL_NGINX_IP=$NGINX_IP bash /root/tatl-install.sh --from /root/bad/$(basename "$V1_FILE") </dev/null" 2>&1)" || status=$?
    if [ "$status" != 1 ] || [[ "$out" != *"checksum mismatch"* ]]; then echo "exit $status: $out"; return 1; fi
}
nothing_installed() { lxc "[ -z \"\$(apk info -e postgresql18 postgresql18-client ffmpeg)\" ] && [ ! -e /opt/tatl ]"; }
check "a wrong .sha256 exits 1 with a checksum error" bad_checksum_refused
check "no postgresql package and no /opt/tatl after the wrong checksum" nothing_installed
# A tarball whose VERSION does not match its file name.
lxc "cd /root/bad && cp $V1_FILE tatl-9.9.9-$rid.tar.gz && sha256sum tatl-9.9.9-$rid.tar.gz > tatl-9.9.9-$rid.tar.gz.sha256"
version_mismatch_refused() {
    local out
    if out="$(timeout 300 "${lxc_exec[@]}" "$LXC" sh -c "env TATL_HOSTNAME=$HOST TATL_NGINX_IP=$NGINX_IP bash /root/tatl-install.sh --from /root/bad/tatl-9.9.9-$rid.tar.gz </dev/null" 2>&1)"; then echo "$out"; return 1; fi
    [[ "$out" == *"does not match its VERSION"* ]] || { echo "$out"; return 1; }
}
check "a VERSION that does not match the file name is refused" version_mismatch_refused
check "no postgresql package and no /opt/tatl after the wrong version" nothing_installed
# A tarball of the other architecture, with a good checksum: tatl.sh check refuses its file name.
OTHER_FILE="tatl-$V1-$other_rid.tar.gz"
lxc "cd /root/bad && cp $V1_FILE $OTHER_FILE && sha256sum $OTHER_FILE > $OTHER_FILE.sha256"
other_arch_refused() {
    local out
    if out="$(lxc "bash /root/tatl.sh check /root/bad/$OTHER_FILE --skip-provenance" 2>&1)"; then echo "$out"; return 1; fi
    [[ "$out" == *"is not the release for this machine"* ]] || { echo "$out"; return 1; }
}
check "tatl.sh check refuses a tarball of the other architecture ($other_rid)" other_arch_refused

echo "== Provenance check before the install (the tarball must come from the release workflow)"
# other-artifact.sigstore.json: the real attestation bundle of a Squirrel extension zip from a manual release run.
# cosign must refuse it for the test tarballs (another digest and another certificate ref).
docker cp deploy/test/other-artifact.sigstore.json "$LXC:/root/"
installer() { timeout 300 "${lxc_exec[@]}" "$LXC" sh -c "env TATL_HOSTNAME=$HOST TATL_NGINX_IP=$NGINX_IP bash /root/tatl-install.sh $* </dev/null" 2>&1; }
refused_with() { local out; if out="$(installer "$2")"; then echo "$out"; return 1; fi; [[ "$out" == *"$1"* && "$out" != *"command not found"* ]] || { echo "$out"; return 1; }; }
check "the install refuses a tarball without its .sigstore.json" refused_with "sigstore.json is missing" "--from $V1_FILE"
check "no postgresql package and no /opt/tatl after the missing-bundle refusal" nothing_installed
# The tarball and its checksum are good; the bundle is a real GitHub attestation, but of another file.
lxc "mkdir -p /root/wrong && cp $V1_FILE $V1_FILE.sha256 /root/wrong/ && cp /root/other-artifact.sigstore.json /root/wrong/$(basename "$V1_FILE").sigstore.json"
# The assertion holds the reason cosign gives too: "has no valid build provenance" prints for every
# cosign failure, also for a network failure. The bundle is of another file, so cosign names the digest.
wrong_bundle_refused() {
    local out
    if out="$(installer "--from /root/wrong/$(basename "$V1_FILE")")"; then echo "$out"; return 1; fi
    [[ "$out" == *"has no valid build provenance"* \
        && "$out" == *"provided artifact digest does not match any digest in statement"* \
        && "$out" != *"not found"* ]] || { echo "$out"; return 1; }
}
check "the install refuses a real attestation of another file (cosign gives the digest reason)" wrong_bundle_refused
check "no postgresql package and no /opt/tatl after the cosign refusal" nothing_installed
check "cosign is the pinned v2.6.6 (--new-bundle-format)" lxc "/usr/local/bin/cosign version 2>&1 | grep -qE 'GitVersion: +v2\.6\.6'"
# --skip-provenance skips only the provenance check: the checksum still stops the install.
bad_checksum_refused_skip() {
    local out status=0
    out="$(timeout 300 "${lxc_exec[@]}" "$LXC" sh -c "env TATL_HOSTNAME=$HOST TATL_NGINX_IP=$NGINX_IP bash /root/tatl-install.sh --from /root/bad/$(basename "$V1_FILE") --skip-provenance </dev/null" 2>&1)" || status=$?
    if [ "$status" != 1 ] || [[ "$out" != *"checksum mismatch"* ]]; then echo "exit $status: $out"; return 1; fi
}
check "a wrong .sha256 with --skip-provenance exits 1" bad_checksum_refused_skip
check "no postgresql package and no /opt/tatl after the wrong checksum with --skip-provenance" nothing_installed

echo "== Installing $V1 (unattended, answers file, ps sampled)"
# The test tarballs are built here, so they have no attestation: --skip-provenance (the checks above cover cosign).
# The install prints a warning for it and still exits 0.
lxc "printf \"TATL_HOSTNAME='$HOST'\nTATL_NGINX_IP='$NGINX_IP'\nTATL_PORT='8080'\nTATL_ALLOWED_USERS='github:42'\nTATL_GH_CLIENT_ID='test-client-id'\nTATL_GH_CLIENT_SECRET='test-client-secret'\n\" > /root/answers.env"
# Every 0.2 s: the full command line of every process (the port of the old test-no-password-in-argv.sh).
"${lxc_exec[@]}" -d "$LXC" sh -c 'while :; do ps -o args >> /tmp/ps.log; sleep 0.2; done'
install_out="$(timeout 1200 "${lxc_exec[@]}" "$LXC" sh -c "bash /root/tatl-install.sh --from $V1_FILE --answers /root/answers.env --skip-provenance </dev/null" 2>&1)" || { fail "install exits 0"; printf '%s\n' "$install_out" | tail -n 20 | sed 's/^/      /'; }
skip_warning_printed() { [[ "$install_out" == *"warning: --skip-provenance"* ]]; }
check "the install with --skip-provenance prints a warning" skip_warning_printed
lxc "pkill -f '[w]hile :; do ps' || true"

web() { from_nginx "curl -s -H 'Host: $HOST' $*"; }
healthy() {
    [ "$(web "-o /dev/null -w '%{http_code}' http://$LXC_IP:8080/health")" = 200 ] && return 0
    lxc "curl -s -w ' %{http_code}' http://127.0.0.1:8080/health; echo; rc-service tatl-web status; tail -n 15 /var/log/tatl/web.log"
    return 1
}
modes() { lxc "[ \"\$(stat -c '%U:%G %a' $1)\" = '$2' ]"; }

echo "== Checks after the install"
check "/health is 200 from the nginx container" healthy
check "tatl-web is started" lxc "rc-service tatl-web status"
check "tatl-worker is started" lxc "rc-service tatl-worker status"
check "the web host runs as tatl" lxc "[ \"\$(stat -c %U /proc/\$(pgrep -f '^/usr/bin/dotnet /opt/tatl/current/app/'))\" = tatl ]"
check "the worker runs as tatl-worker" lxc "[ \"\$(stat -c %U /proc/\$(pgrep -f '^/usr/bin/dotnet /opt/tatl/current/worker/'))\" = tatl-worker ]"
check "ffmpeg runs" lxc "ffmpeg -version"
check "claude runs" lxc "claude --version"
check "claude is pinned in /etc/apk/world" lxc "grep -qE '^claude-code=[0-9]' /etc/apk/world"
check "worker.env has the Claude version without the apk -r suffix" lxc "grep -qE \"^Pipeline__ClaudeVersion='[0-9][0-9.]*'\\$\" /etc/tatl/worker.env"
check "a request to the app port from another container is refused" sh -c "! timeout 30 docker exec $OTHER curl -s --max-time 5 -o /dev/null http://$LXC_IP:8080/health"
check "a request with another Host header is 400" sh -c "[ \"\$(timeout 30 docker exec $NGINX curl -s -o /dev/null -w '%{http_code}' -H 'Host: evil.example' http://$LXC_IP:8080/health)\" = 400 ]"
check "tatl.env is root:tatl 0640" modes /etc/tatl/tatl.env 'root:tatl 640'
check "worker.env is root:tatl-worker 0640" modes /etc/tatl/worker.env 'root:tatl-worker 640'
check "migrate.env is root:root 0600" modes /etc/tatl/migrate.env 'root:root 600'
check "dp.pfx is root:tatl-data 0640" modes /etc/tatl/dp.pfx 'root:tatl-data 640'
check "the data root is tatl:tatl-data 2770" modes /var/lib/tatl/data 'tatl:tatl-data 2770'
check "/opt/tatl/current is a link to a release owned by root" lxc "[ \"\$(readlink /opt/tatl/current)\" = releases/$V1 ] && [ \"\$(stat -c %U /opt/tatl/releases/$V1)\" = root ]"
check "tatl and tatl-worker have no login shell" lxc "getent passwd tatl tatl-worker | awk -F: '\$7 != \"/sbin/nologin\" { bad=1 } END { exit bad }'"
check "tatl cannot read worker.env" lxc "! su -s /bin/sh tatl -c 'cat /etc/tatl/worker.env'"
check "tatl-worker cannot read tatl.env" lxc "! su -s /bin/sh tatl-worker -c 'cat /etc/tatl/tatl.env'"
check "the services cannot read migrate.env" lxc "! su -s /bin/sh tatl -c 'cat /etc/tatl/migrate.env' && ! su -s /bin/sh tatl-worker -c 'cat /etc/tatl/migrate.env'"
check "both services connect as tatl_app and use the data root" lxc "grep -q \"^ConnectionStrings__Tatl='.*Username=tatl_app;\" /etc/tatl/tatl.env /etc/tatl/worker.env && grep -qx \"Storage__DataRoot='/var/lib/tatl/data'\" /etc/tatl/tatl.env /etc/tatl/worker.env"
check "tatl.env has the settings of the issue" lxc "grep -qx \"Database__MigrateOnStart='false'\" /etc/tatl/tatl.env && grep -qx \"AllowedHosts='$HOST;localhost;127.0.0.1'\" /etc/tatl/tatl.env && grep -qx \"ForwardedHeaders__KnownProxies__0='$NGINX_IP'\" /etc/tatl/tatl.env"
check "tatl_app cannot create a table" lxc "! PGPASSWORD=\$(sed -n \"s/.*Username=tatl_app;Password=\\([^;]*\\).*/\\1/p\" /etc/tatl/worker.env) psql -h 127.0.0.1 -U tatl_app -d tatl -c 'CREATE TABLE x (i int)' </dev/null"
check "nftables has the nginx rule" lxc "nft list chain inet filter input | grep -q 'ip saddr $NGINX_IP tcp dport 8080 accept'"
check "postgres listens on localhost only" lxc "! netstat -ltn | grep ':5432 ' | grep -vqE '127.0.0.1:5432|::1:5432'"
check "no SSH server package and no sshd process" lxc "[ -z \"\$(apk info -e openssh-server openssh dropbear)\" ] && ! pgrep sshd"
check "no compiler" lxc "! command -v gcc && ! command -v cc"
check "the answers file is deleted" lxc "[ ! -e /root/answers.env ]"
# The worker service runs with umask 007 and the data root is setgid tatl-data: the host reads what the worker writes.
check "the worker service sets umask 007" lxc "grep -qx 'umask=007' /etc/init.d/tatl-worker"
check "a file written by the worker user is readable by tatl" lxc "su -s /bin/sh tatl-worker -c 'umask 007; mkdir /var/lib/tatl/data/x && echo hi > /var/lib/tatl/data/x/f' && [ \"\$(su -s /bin/sh tatl -c 'cat /var/lib/tatl/data/x/f')\" = hi ]"
check "the web service sets umask 007" lxc "grep -qx 'umask=007' /etc/init.d/tatl-web"
check "a folder created by the web user is writable by tatl-worker" lxc "su -s /bin/sh tatl -c 'umask 007; mkdir /var/lib/tatl/data/y' && su -s /bin/sh tatl-worker -c 'echo hi > /var/lib/tatl/data/y/f'"
no_password_in_ps() {
    # The secrets: both database passwords, the PFX password and the GitHub client secret.
    lxc "secrets=\$(sed -n \"s/.*Password=\\([^;']*\\).*/\\1/p\" /etc/tatl/tatl.env /etc/tatl/migrate.env; sed -n \"s/^DataProtection__CertificatePassword='\\(.*\\)'/\\1/p\" /etc/tatl/tatl.env; echo test-client-secret)
        [ \$(echo \"\$secrets\" | wc -l) -ge 4 ] || { echo 'fewer than 4 secrets found'; exit 1; }
        [ \$(wc -l < /tmp/ps.log) -gt 100 ] || { echo 'ps log is too short'; exit 1; }
        for s in \$secrets; do ! grep -qF -- \"\$s\" /tmp/ps.log || { echo 'a secret is in /tmp/ps.log'; exit 1; }; done"
}
check "no password in a process argument during the install" no_password_in_ps
lxc "/usr/local/bin/tatl-status" || fail "tatl-status exits 0"
check "tatl-status shows the OAuth callback URL" lxc "/usr/local/bin/tatl-status | grep -qx 'OAuth callback: https://$HOST/signin-github'"

echo "== Second run: only the given value changes"
snapshot() { lxc "cat /etc/tatl/tatl.env /etc/tatl/worker.env /etc/tatl/migrate.env; sha256sum /etc/tatl/dp.pfx"; }
before="$(snapshot)"
timeout 600 "${lxc_exec[@]}" "$LXC" sh -c "env TATL_ALLOWED_USERS=github:2 bash /usr/local/lib/tatl/tatl-install.sh </dev/null" >/dev/null || fail "second install exits 0"
after="$(snapshot)"
only_allowed_users_changed() {
    local diff
    diff="$(diff <(echo "$before") <(echo "$after") | grep '^[<>]' || true)"
    [ "$diff" = "$(printf "< Auth__AllowedUsers='github:42'\n> Auth__AllowedUsers='github:2'")" ] || { echo "$diff"; return 1; }
}
check "the second run changes only Auth__AllowedUsers (database passwords and PFX are the same)" only_allowed_users_changed
check "/health is 200 after the second run" healthy

echo "== wait-quiet (the host update runs it before and after the backup)"
psql_tatl "INSERT INTO recordings (id, attendees, content_type, file_name, locales, provider, size_bytes, state, tags, title, uploaded_at, user_id) VALUES (gen_random_uuid(), '{}', 'audio/mpeg', 'a.mp3', 'en-US', 'github', 1, 'Transcribing', '{}', 'wait-quiet-busy', now(), '42')" >/dev/null
wait_quiet_busy() {
    local out status=0
    out="$(lxc "/usr/local/bin/tatl-wait-quiet 1" 2>&1)" || status=$?
    if [ "$status" != 1 ] || [[ "$out" != *"wait-quiet-busy"* ]]; then echo "exit $status: $out"; return 1; fi
}
check "wait-quiet 1 exits 1 and lists the recording in state Transcribing" wait_quiet_busy
psql_tatl "UPDATE recordings SET state = 'Done' WHERE title = 'wait-quiet-busy'" >/dev/null
check "wait-quiet 1 exits 0 when every recording is Done" lxc "/usr/local/bin/tatl-wait-quiet 1"

echo "== Update, rollback, backup, prune"
V2=0.0.2-test2 VNOHOST=0.0.3-nohost
repack "$V2"
repack "$VNOHOST" app/Tatl.Host.dll
push() { docker cp "$(tarball "$1")" "$LXC:/root/"; docker cp "$(tarball "$1").sha256" "$LXC:/root/"; }
push "$V2"; push "$VNOHOST"
current() { lxc "basename \$(readlink /opt/tatl/current)"; }
releases() { lxc "ls -1 /opt/tatl/releases | wc -l"; }
status_row() { lxc "/usr/local/bin/tatl-status | grep -qx 'release:  $1'"; }
update_ok() {
    psql_tatl "INSERT INTO recordings (id, attendees, content_type, file_name, locales, provider, size_bytes, state, tags, title, uploaded_at, user_id) VALUES (gen_random_uuid(), '{}', 'audio/mpeg', 'a.mp3', 'en-US', 'github', 1, 'Uploaded', '{}', 'before-update', now(), '42')" >/dev/null
    lxc "/usr/local/bin/tatl-update --from /root/$(basename "$(tarball "$V2")") --skip-provenance" >/dev/null && status_row "$V2" && healthy \
        && [ "$(psql_tatl "SELECT count(*) FROM recordings WHERE title = 'before-update'")" = 1 ]
}
check "update from $V1 to $V2: tatl-status shows $V2, /health is 200, the recording row is kept" update_ok

update_unhealthy() {
    local status=0
    lxc "/usr/local/bin/tatl-update --from /root/$(basename "$(tarball "$VNOHOST")") --skip-provenance" >/dev/null 2>&1 || status=$?
    [ "$status" = 1 ] && [ "$(current)" = "$V2" ] && healthy
}
check "an update to a release without Tatl.Host.dll exits 1, current stays $V2 and /health is 200" update_unhealthy

wrong_sha() {
    local before status=0
    before="$(releases)"
    lxc "cp /root/$(basename "$(tarball "$V2")") /root/tatl-0.0.4-badsha-$rid.tar.gz && printf '%064d  %s\n' 0 tatl-0.0.4-badsha-$rid.tar.gz > /root/tatl-0.0.4-badsha-$rid.tar.gz.sha256"
    lxc "/usr/local/bin/tatl-update --from /root/tatl-0.0.4-badsha-$rid.tar.gz --skip-provenance" >/dev/null 2>&1 || status=$?
    [ "$status" = 1 ] && [ "$(releases)" = "$before" ]
}
check "an update with a wrong .sha256 exits 1 and adds no release folder" wrong_sha

rollback_both_ways() {
    lxc "/usr/local/bin/tatl-rollback" >/dev/null && [ "$(current)" = "$V1" ] && healthy && lxc "/usr/local/bin/tatl-rollback" >/dev/null && [ "$(current)" = "$V2" ] && healthy
}
check "tatl-rollback switches back, and again forward" rollback_both_ways

backup_files() {
    lxc "/usr/local/bin/tatl-backup" >/dev/null
    lxc "d=\$(ls /var/backups/tatl/tatl-*.dump) e=\$(ls /var/backups/tatl/etc-*.tar.gz)
        [ \"\$(stat -c '%a' \$d \$e | sort -u)\" = 600 ] && [ \"\$(stat -c %U \$d)\" = postgres ] && [ \"\$(stat -c %U \$e)\" = root ] \
        && [ \"\$(stat -c '%a %U' /var/backups/tatl)\" = '700 postgres' ] \
        && su -s /bin/sh postgres -c \"pg_restore --list \$d\" | grep -q recordings && tar -tzf \$e | grep -q 'tatl/dp.pfx'"
}
check "tatl-backup makes a 0600 dump and etc archive; pg_restore --list reads the dump; the archive holds dp.pfx" backup_files
check "16 backups: 14 of each kind stay" lxc "for i in \$(seq 15); do /usr/local/bin/tatl-backup >/dev/null; sleep 1; done
    [ \$(ls /var/backups/tatl/tatl-*.dump | wc -l) = 14 ] && [ \$(ls /var/backups/tatl/etc-*.tar.gz | wc -l) = 14 ]"
check "cron runs tatl-backup before tatl-os-upgrade" lxc "[ -x /etc/periodic/daily/tatl-backup ] && [ -x /etc/periodic/daily/tatl-os-upgrade ] && [ tatl-backup \< tatl-os-upgrade ] && rc-service crond status"
check "logrotate keeps 8 weekly logs of /var/log/tatl" lxc "grep -q weekly /etc/logrotate.d/tatl && grep -q 'rotate 8' /etc/logrotate.d/tatl"
os_upgrade_ok() { lxc "/usr/local/bin/tatl-os-upgrade" >/dev/null && healthy; }
check "tatl-os-upgrade exits 0 and the app is healthy" os_upgrade_ok

five_updates() {
    local n v
    for n in 4 5 6 7 8; do
        v="0.0.$n-test$n"
        repack "$v"; push "$v"
        lxc "/usr/local/bin/tatl-update --from /root/$(basename "$(tarball "$v")") --skip-provenance" >/dev/null || return 1
    done
    [ "$(releases)" -le 5 ] && [ "$(current)" = "0.0.8-test8" ]
}
check "five updates leave at most five release folders" five_updates

echo
if [ "$failures" = 0 ]; then echo "ALL CHECKS PASSED"; else echo "$failures CHECK(S) FAILED"; exit 1; fi
