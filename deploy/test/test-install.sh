#!/usr/bin/env bash
# Emulation of the Proxmox install. Needs Docker and the .NET SDK. Runs in CI (ci.yml, job install-emulation), not in factory verify.
# An Alpine container with OpenRC as PID 1 stands in for the LXC (deploy/test/lxc-emulation.Dockerfile): 3.23 on
# x86_64, 3.24 on arm64, as the templates that the host script picks.
# A second container stands in for nginx (allowed by the firewall), a third for another host on the network (refused).
# A second Alpine container is installed without values: it is set up in the browser.
# Usage: deploy/test/test-install.sh   (KEEP=1 keeps the containers for inspection)
# The release is built once into dist/ and reused; delete dist/tatl-0.0.0-testbase-* after a code change.
set -euo pipefail
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")/../.."

case "$(docker info --format '{{.Architecture}}')" in
    aarch64 | arm64) rid=linux-musl-arm64 other_rid=linux-musl-x64 alpine=3.24 ;;
    *) rid=linux-musl-x64 other_rid=linux-musl-arm64 alpine=3.23 ;;
esac
V1=0.0.1-test1 NO_PAGE=0.0.1-nopage
NET=tatl-test LXC=tatl-lxc NGINX=tatl-nginx OTHER=tatl-other SETUP_LXC=tatl-setup-lxc
NGINX_IP=172.31.251.20 LXC_IP=172.31.251.10 OTHER_IP=172.31.251.30 SETUP_IP=172.31.251.40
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
cleanup() { docker rm -f "$LXC" "$SETUP_LXC" "$NGINX" "$OTHER" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
work="$(mktemp -d)" || exit 1
finish() { rm -rf "$work"; if [ "${KEEP:-0}" != 1 ]; then cleanup; fi; }
trap finish EXIT

# One build like CI (reused when it exists), repacked with the current deploy/ scripts.
BASE=0.0.0-testbase
tarball() { echo "dist/tatl-$1-$rid.tar.gz"; }
repack() {
    local version="$1" drop="${2:-}" tmp; tmp="$(mktemp -d "$work/XXXXXX")"
    tar -xzf "$(tarball "$BASE")" -C "$tmp"
    # A stand-in while web/ has no setup page, so that the install takes the browser path.
    [ -f "$tmp/app/web/setup.html" ] || echo '<!doctype html><title>Tatl setup</title>' > "$tmp/app/web/setup.html"
    if [ -n "$drop" ]; then rm "$tmp/$drop"; fi
    echo "$version" > "$tmp/VERSION"
    rm -rf "$tmp/deploy" && mkdir "$tmp/deploy" && cp -R deploy/proxmox "$tmp/deploy/"
    tar -C "$tmp" -czf "$(tarball "$version")" VERSION app worker efbundle deploy
    printf '%s  %s\n' "$(sha256sum < "$(tarball "$version")" | cut -d ' ' -f 1)" "$(basename "$(tarball "$version")")" > "$(tarball "$version").sha256"
    rm -rf "$tmp"
}
[ -f "$(tarball "$BASE")" ] || bash deploy/build-release.sh "$BASE" "$rid"
repack "$V1"
repack "$NO_PAGE" app/web/setup.html

echo "== Starting the containers"
cleanup
docker build -q --build-arg ALPINE="$alpine" -t tatl-lxc-emu -f deploy/test/lxc-emulation.Dockerfile deploy/test >/dev/null
docker network create --subnet 172.31.251.0/24 "$NET" >/dev/null
# start_lxc <name> <ip>
start_lxc() { docker run -d --name "$1" --hostname tatl --network "$NET" --ip "$2" --cap-add NET_ADMIN --memory 4g tatl-lxc-emu >/dev/null; }
start_lxc "$LXC" "$LXC_IP"
docker run -d --name "$NGINX" --network "$NET" --ip "$NGINX_IP" "alpine:$alpine" sleep infinity >/dev/null
docker run -d --name "$OTHER" --network "$NET" --ip "$OTHER_IP" "alpine:$alpine" sleep infinity >/dev/null
timeout 120 docker exec "$NGINX" apk add -q curl
timeout 120 docker exec "$OTHER" apk add -q curl
# Docker only: the container's resolver 127.0.0.11 works through NAT rules in the container, and nftables'
# "flush ruleset" removes them. A Proxmox LXC has a real resolver, so use Docker's upstream resolver directly.
# A loopback upstream (systemd-resolved on a CI runner) is not reachable from the container: use a public one.
use_upstream_dns() {
    lxc "ns=\$(sed -n 's/^# ExtServers: \[host(\([0-9.]*\))\].*/\1/p' /etc/resolv.conf); case \"\$ns\" in ''|127.*) ns=1.1.1.1 ;; esac; printf 'nameserver %s\n' \"\$ns\" > /etc/resolv.conf"
}
use_upstream_dns
V1_FILE="/root/$(basename "$(tarball "$V1")")"
docker cp "$(tarball "$V1")" "$LXC:/root/"
docker cp "$(tarball "$V1").sha256" "$LXC:/root/"
# The host script pushes the installer and tatl.sh next to each other, as it pushes them from the tarball.
docker cp deploy/proxmox/install/tatl-install.sh "$LXC:/root/"
docker cp deploy/proxmox/install/tatl.sh "$LXC:/root/"
check "sshd runs before the install (template stand-in)" lxc "pgrep sshd"

# A pty stands in for each terminal of the LXC, as Proxmox binds one to it: no session has it until getty takes it.
# /tmp/<name>.in types on it, /tmp/<name>.out is what it shows. The sleep in a subshell holds it open.
lxc "apk add -q socat"
for terminal in tty1 tty2 console; do
    "${lxc_exec[@]}" -d "$LXC" sh -c "mkfifo /tmp/$terminal.in; exec 3<>/tmp/$terminal.in; socat PTY,link=/dev/$terminal STDIO <&3 >/tmp/$terminal.out & sleep 1; (exec 4<>/dev/$terminal; exec sleep 100000); true"
done
sleep 2
# The lines of /etc/inittab as Proxmox writes them at each start of the container.
proxmox_inittab() {
    lxc "sed -i '/getty/d' /etc/inittab && printf '%s\n' 'tty1::respawn:/sbin/getty 38400 tty1' 'tty2::respawn:/sbin/getty 38400 tty2' '::respawn:/sbin/getty 38400 console' >> /etc/inittab"
}
proxmox_inittab
lxc "kill -HUP 1"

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

echo "== The console opens as root without a login"
LOGIN_FREE='/sbin/getty -n -l /usr/local/lib/tatl/console-login 38400'
login_free() { lxc "for l in 'tty1::respawn:$LOGIN_FREE tty1' 'tty2::respawn:$LOGIN_FREE tty2' '::respawn:$LOGIN_FREE console'; do grep -qxF \"\$l\" /etc/inittab || { grep getty /etc/inittab; exit 1; }; done"; }
# root_shell <terminal>: a typed command runs as root, without a name or a password before it.
root_shell() {
    lxc "sleep 2; echo 'echo uid=\$(id -u)-$1' > /tmp/$1.in; for i in \$(seq 40); do grep -q 'uid=0-$1' /tmp/$1.out && exit 0; sleep 0.5; done; tail -n 5 /tmp/$1.out; exit 1"
}
in_default_runlevel() { lxc "rc-update show default | grep -qw tatl-console"; }
root_locked() { lxc "grep -q '^root:[*!]' /etc/shadow"; }
console_start() { lxc "rc-service tatl-console restart" 2>&1; }
# The process ids of the gettys and of the shells on the terminals.
console_pids() { lxc "pgrep -P 1 -f '^(-|/sbin/getty|/bin/login)' | sort | tr '\n' ' '"; }
check "after the install tatl-console is in the runlevel default" in_default_runlevel
check "after the install the three lines of /etc/inittab have no login" login_free
for terminal in tty1 tty2 console; do check "$terminal is a root shell" root_shell "$terminal"; done
check "root keeps its locked password" root_locked

REQUESTS=/var/lib/tatl/requests
requests_ready() {
    lxc "rc-service tatl-requests status && rc-update show default | grep -qw tatl-requests" \
        && modes "$REQUESTS" 'root:tatl 770' && modes /var/lib/tatl 'root:root 755'
}
check "after the install tatl-requests runs, is in the runlevel default and its folder is root:tatl 0770" requests_ready

# A second start: the same file, the same shells, and no signal (init would start the marker line after one).
second_start() {
    local before out
    lxc "echo '::respawn:/bin/sleep 4242' >> /etc/inittab"
    before="$(console_pids) $(lxc "sha256sum /etc/inittab")"
    out="$(console_start)" || { echo "$out"; return 1; }
    sleep 2
    { [ "$before" = "$(console_pids) $(lxc "sha256sum /etc/inittab")" ] && lxc "! pgrep -f '^/bin/sleep 4242'"; } || { echo "$out"; return 1; }
}
check "a second start changes nothing and sends no signal" second_start
lxc "sed -i '/sleep 4242/d' /etc/inittab"

# Proxmox writes its lines again, somebody types a name on tty2, then the service starts.
used_terminal() {
    local out session
    proxmox_inittab
    lxc "kill -HUP 1; sleep 2; echo root > /tmp/tty2.in; sleep 2"
    session="$(lxc "pgrep -f '^/bin/login -- root'")" || { echo "no session on tty2"; return 1; }
    out="$(console_start)" || { echo "$out"; return 1; }
    sleep 2
    { lxc "kill -0 $session && grep -qxF 'tty2::respawn:/sbin/getty 38400 tty2' /etc/inittab && grep -qxF 'tty1::respawn:$LOGIN_FREE tty1' /etc/inittab" \
        && [[ "$out" == *"tty2 is in use"* ]]; } || { echo "$out"; lxc "grep getty /etc/inittab; ps -o pid,args"; return 1; }
}
check "a session that somebody uses is not ended, its terminal keeps its line" used_terminal
check "the other terminals are root shells again after the lines of Proxmox" root_shell tty1
free_again() {
    lxc "pkill -f '^/bin/login -- root'; sleep 2"
    console_start >/dev/null && login_free && root_shell tty2
}
check "the next start changes the terminal that was in use" free_again

# tools_warns <release-dir>: the step fails, tools still exits 0 and says so.
tools_warns() {
    local out
    out="$(lxc "bash /usr/local/lib/tatl/tatl.sh tools $1" 2>&1)" || { echo "$out"; return 1; }
    [[ "$out" == *"warning: the console of the container still asks for a login"* ]] || { echo "$out"; return 1; }
}
lxc "mv /etc/inittab /root/inittab.real"
check "without /etc/inittab the step warns and goes on" tools_warns /opt/tatl/current
lxc "mv /root/inittab.real /etc/inittab"
lxc "rm -rf /root/noconsole && cp -R /opt/tatl/releases/$V1 /root/noconsole && rm /root/noconsole/deploy/proxmox/install/console-login"
check "a failed step warns and goes on" tools_warns /root/noconsole
lxc "rm -rf /root/noconsole"
check "no SSH server after the console step" lxc "[ -z \"\$(apk info -e openssh-server openssh dropbear)\" ]"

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
check "an install with an answers file has no Setup__Enabled" lxc "! grep -q '^Setup__' /etc/tatl/tatl.env"
check "/setup is 404 on an install with an answers file" sh -c "[ \"\$(timeout 30 docker exec $NGINX curl -s -o /dev/null -w '%{http_code}' -H 'Host: $HOST' http://$LXC_IP:8080/setup)\" = 404 ]"
setup_refused_with_env_file() {
    local out status=0
    out="$(lxc "tatl-setup --reopen" 2>&1)" || status=$?
    { [ "$status" = 1 ] && [[ "$out" == *"has its settings in /etc/tatl/tatl.env"* && "$out" != *"#key="* ]]; } || { echo "exit $status: $out"; return 1; }
}
check "tatl-setup on an install with an env file exits 1 with the reason" setup_refused_with_env_file

echo "== OneDrive__ClientId: kept, changed, left out, refused"
OWN_ID=11111111-2222-3333-4444-555555555555 NEW_ID=AAAAAAAA-bbbb-cccc-dddd-eeeeeeeeeeee
rerun() { timeout 600 "${lxc_exec[@]}" "$LXC" sh -c "env $* bash /usr/local/lib/tatl/tatl-install.sh </dev/null" 2>&1; }
onedrive_lines() { lxc "grep '^OneDrive__ClientId=' /etc/tatl/tatl.env || true"; }
onedrive_is() {
    local out lines want=""
    if [ -n "$2" ]; then want="OneDrive__ClientId='$2'"; fi
    out="$(rerun "$1")" || { echo "$out"; return 1; }
    lines="$(onedrive_lines)"
    echo "OneDrive lines: ${lines:-none}"
    [ "$lines" = "$want" ]
}
show() { local name="$1" out; shift; if out="$("$@" 2>&1)"; then pass "$name"; else fail "$name"; fi; printf '%s\n' "$out" | tail -n 5 | sed 's/^/      /'; }
show "without the variable and a line, a second run adds no OneDrive__ClientId" onedrive_is "" ""
lxc "echo \"OneDrive__ClientId='$OWN_ID'\" >> /etc/tatl/tatl.env"
show "a second run keeps a OneDrive__ClientId that was added by hand" onedrive_is "" "$OWN_ID"
show "TATL_ONEDRIVE_CLIENT_ID changes it" onedrive_is "TATL_ONEDRIVE_CLIENT_ID=$NEW_ID" "$NEW_ID"
lxc "echo OneDrive__ClientId=$OWN_ID >> /etc/tatl/tatl.env"
show "of two lines the last one is kept, also without quotes" onedrive_is "" "$OWN_ID"
lxc "printf \"TATL_ONEDRIVE_CLIENT_ID='$NEW_ID'\n\" > /root/answers.env"
answers_win() {
    local out
    out="$(timeout 600 "${lxc_exec[@]}" "$LXC" sh -c "bash /usr/local/lib/tatl/tatl-install.sh --answers /root/answers.env </dev/null" 2>&1)" || { echo "$out"; return 1; }
    onedrive_lines
    [ "$(onedrive_lines)" = "OneDrive__ClientId='$NEW_ID'" ]
}
show "TATL_ONEDRIVE_CLIENT_ID in the answers file changes it" answers_win
onedrive_refused() {
    local before out status=0
    before="$(snapshot)"
    out="$(rerun "$1")" || status=$?
    echo "exit $status: $out"
    [ "$status" = 1 ] && [[ "$out" == *"must be a GUID"* && "$out" != *"==>"* ]] && [ "$before" = "$(snapshot)" ]
}
show "a TATL_ONEDRIVE_CLIENT_ID that is not a GUID exits 1 and changes nothing" onedrive_refused "TATL_ONEDRIVE_CLIENT_ID=not-a-guid"
lxc "echo \"OneDrive__ClientId='typo'\" >> /etc/tatl/tatl.env"
show "a OneDrive__ClientId in tatl.env that is not a GUID exits 1 and changes nothing" onedrive_refused ""
lxc "sed -i '/^OneDrive__ClientId=/d' /etc/tatl/tatl.env"
show "after the line is deleted, a second run leaves it out" onedrive_is "" ""
check "/health is 200 after the OneDrive runs" healthy

echo "== wait-quiet (update runs it before and after the backup)"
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
# The installed release has no console step: its tatl.sh only calls the tools command of the new one.
lxc "sed -i '/^ *setup_console \"\$1\"\$/d' /usr/local/lib/tatl/tatl.sh && rc-update del tatl-console default >/dev/null && rm /etc/init.d/tatl-console /usr/local/lib/tatl/console-login"
lxc "sed -i '/^ *setup_requests \"\$1\"\$/d' /usr/local/lib/tatl/tatl.sh && rc-service tatl-requests stop >/dev/null && rc-update del tatl-requests default >/dev/null && rm -r /etc/init.d/tatl-requests $REQUESTS"
proxmox_inittab
lxc "kill -HUP 1; sleep 2"
check "update from $V1 to $V2: tatl-status shows $V2, /health is 200, the recording row is kept" update_ok
check "after an update from a release without it, tatl-console is in the runlevel default" in_default_runlevel
check "after that update the three lines have no login" login_free
check "after that update tty1 is a root shell" root_shell tty1
check "after an update from a release without it, tatl-requests runs and has its folder" requests_ready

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

echo "== update (the newest release from a local web server that stands in for GitHub)"
# busybox httpd on loopback (the firewall of the LXC refuses private addresses) with one CGI script.
lxc "apk add -q busybox-extras && mkdir -p /srv/www/cgi-bin /srv/download"
docker exec -i "$LXC" sh -c 'cat > /srv/www/cgi-bin/releases && chmod 0755 /srv/www/cgi-bin/releases' <<'CGI'
#!/bin/sh
answer() { printf 'Status: %s\r\nContent-Type: text/plain\r\n\r\n%s\n' "$1" "$1"; }
latest="$(cat /srv/latest)"
case "$PATH_INFO" in
    /latest)
        case "$latest" in
            error) answer "500 Error" ;;
            hang) sleep 200 ;;
            none) answer "200 OK" ;;
            *) printf 'Status: 302 Found\r\nLocation: /cgi-bin/releases/tag/%s\r\n\r\n' "$latest" ;;
        esac ;;
    /tag/*) answer "200 OK" ;;
    /download/v0.9.5/*) answer "500 Error" ;;
    /download/v0.9.6/*) sleep 200 ;;
    /download/*)
        file="/srv$PATH_INFO"
        if [ -f "$file.error" ]; then
            answer "500 Error"
        elif [ -f "$file" ]; then
            printf 'Status: 200 OK\r\nContent-Length: %s\r\n\r\n' "$(stat -c %s "$file")"
            cat "$file"
        else
            answer "404 Not Found"
        fi ;;
esac
CGI
docker cp deploy/proxmox/install/tatl.sh "$LXC:/srv/www/tatl.sh"
lxc "httpd -p 127.0.0.1:8899 -h /srv/www"
RELEASES=http://127.0.0.1:8899/cgi-bin/releases

# publish <version>: the three files of a release, with a bundle of another file.
publish() {
    local version="$1" dir="/srv/download/v$1"
    lxc "mkdir -p $dir && cp /root/other-artifact.sigstore.json $dir/$(basename "$(tarball "$version")").sigstore.json"
    docker cp "$(tarball "$version")" "$LXC:$dir/"
    docker cp "$(tarball "$version").sha256" "$LXC:$dir/"
}
latest() { lxc "echo $1 > /srv/latest"; }
W1=0.1.0 WSICK=0.1.1 W2=0.1.2 WBADSUM=0.2.0 WNOBUNDLE=0.2.1 WNOSCRIPT=0.2.2
repack "$W1"; publish "$W1"
repack "$WSICK" app/Tatl.Host.dll; publish "$WSICK"
repack "$W2"; publish "$W2"
repack "$WBADSUM"; publish "$WBADSUM"
lxc "printf '%064d  %s\n' 0 $(basename "$(tarball "$WBADSUM")") > /srv/download/v$WBADSUM/$(basename "$(tarball "$WBADSUM")").sha256"
repack "$WNOBUNDLE"; publish "$WNOBUNDLE"
lxc "rm /srv/download/v$WNOBUNDLE/*.sigstore.json"
repack "$WNOSCRIPT"
noscript="$(mktemp -d "$work/XXXXXX")"
tar -xzf "$(tarball "$WNOSCRIPT")" -C "$noscript"
rm "$noscript/deploy/proxmox/install/tatl.sh"
tar -C "$noscript" -czf "$(tarball "$WNOSCRIPT")" VERSION app worker efbundle deploy
printf '%s  %s\n' "$(sha256sum < "$(tarball "$WNOSCRIPT")" | cut -d ' ' -f 1)" "$(basename "$(tarball "$WNOSCRIPT")")" > "$(tarball "$WNOSCRIPT").sha256"
rm -rf "$noscript"
publish "$WNOSCRIPT"

UPDATE_ENV="TATL_RELEASE_URL=$RELEASES"
# run_update <env and command>: sets update_out and update_status.
run_update() {
    update_status=0
    update_out="$(lxc "env $UPDATE_ENV $*" 2>&1)" || update_status=$?
}
psql_tatl "UPDATE recordings SET state = 'Done'" >/dev/null
backups() { lxc "ls /var/backups/tatl/tatl-*.dump | tail -n 1"; }
# The process ids of the services: they change on a restart.
service_pids() { lxc "pgrep -f '^/usr/bin/dotnet /opt/tatl/current/' | sort | tr '\n' ' '"; }
state() { echo "$(current) $(releases) $(backups) $(service_pids)"; }
no_download_left() { lxc "! ls -d /tmp/tmp.* 2>/dev/null"; }

STATE=/var/lib/tatl/update-state.json
state_file() { lxc "cat $STATE"; }
state_field() {
    state_file | python3 -I -c '
import json, re, sys
d = json.load(sys.stdin)
assert sorted(d) == sorted("state step from to message at pid start".split()), sorted(d)
assert isinstance(d["pid"], int) and isinstance(d["start"], int), d
assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", d["at"]), d["at"]
v = d[sys.argv[1]]
print("null" if v is None else v)' "$1"
}
state_is() {
    local got
    got="$(state_field state) $(state_field step) $(state_field from) $(state_field to)"
    [ "$got" = "$*" ] || { echo "state '$got', expected '$*': $(state_file)"; return 1; }
}
failed_state() {
    if [ "$(state_field state) $(state_field step)" != "failed null" ] || [ "$(state_field message)" != "$1" ]; then
        echo "expected failed with '$1': $(state_file)"
        return 1
    fi
}
last_error() { sed -n 's/^error: //p' <<<"$update_out" | tail -n 1; }

# said <error line>: the failed state gives that line, as a sentence.
said() {
    local message
    message="$(state_field message)"
    { [ "$(state_field state)" = failed ] && [[ "$message" == [A-Z]* && "${message,,}" == *"${1,,}" ]]; } \
        || { echo "expected failed with '$1': $(state_file)"; return 1; }
}

# refused <message> <command>: exit 1 with the message; no new release folder, no backup, no restart, no download left.
refused() {
    local before after
    before="$(state)"
    lxc "rm -f $STATE"
    run_update "$2"
    after="$(state)"
    if [ "$update_status" != 1 ] || [[ "$update_out" != *"$1"* ]] || [ "$before" != "$after" ] || ! no_download_left; then
        echo "exit $update_status, before '$before', after '$after': $update_out"
        return 1
    fi
    if [[ "$1" == "usage: "* ]]; then lxc "[ ! -e $STATE ]"; else said "$(last_error)"; fi
}

latest "v$W1"
record_states() {
    lxc "rm -f /tmp/states /bin/mv && printf '%s\n' '#!/bin/sh' 'for last; do :; done' \
        'if [ \"\$last\" = $STATE ]; then eval \"source=\\\${\$((\$# - 1))}\"; cat \"\$source\" >> /tmp/states; fi' \
        'exec /bin/busybox mv \"\$@\"' > /bin/mv && chmod 0755 /bin/mv"
}
stop_recording_states() { lxc "/bin/busybox ln -sfn /bin/busybox /bin/mv"; }
states_of_success() {
    lxc "cat /tmp/states" | python3 -I -c '
import json, sys
states = [json.loads(line) for line in sys.stdin]
got = [(s["state"], s["step"], s["from"], s["to"], s["message"]) for s in states]
old, new = sys.argv[1:]
expected = [("running", "checking", old, None, None)]
expected += [("running", step, old, new, None) for step in ("waiting", "saving", "installing")]
expected += [("done", None, old, new, None)]
assert got == expected, got
assert len({(s["pid"], s["start"]) for s in states}) == 1, states' "$@"
}
state_is_protected() {
    modes "$STATE" 'root:root 644' && lxc "[ \"\$(stat -c %U /var/lib/tatl)\" = root ] && su -s /bin/sh tatl -c 'cat $STATE' >/dev/null \
        && ! su -s /bin/sh tatl -c 'echo x >> $STATE' && ! su -s /bin/sh tatl -c 'rm $STATE' \
        && ! su -s /bin/sh tatl -c 'touch /var/lib/tatl/x' \
        && ! su -s /bin/sh tatl-worker -c 'echo x >> $STATE' && ! su -s /bin/sh tatl-worker -c 'rm $STATE' \
        && ! su -s /bin/sh tatl-worker -c 'touch /var/lib/tatl/x'"
}
update_newest() {
    local before
    psql_tatl "INSERT INTO recordings (id, attendees, content_type, file_name, locales, provider, size_bytes, state, tags, title, uploaded_at, user_id) VALUES (gen_random_uuid(), '{}', 'audio/mpeg', 'a.mp3', 'en-US', 'github', 1, 'Done', '{}', 'before-newest', now(), '42')" >/dev/null
    before="$(backups)"
    record_states
    run_update "update --skip-provenance"
    stop_recording_states
    echo "$update_out"
    [ "$update_status" = 0 ] && [[ "$update_out" == *"release: 0.0.8-test8 -> $W1"* && "$update_out" == *"Tatl $W1 runs. Go back to 0.0.8-test8 with: /usr/local/bin/tatl-rollback"* ]] \
        && [ "$(current)" = "$W1" ] && healthy && [ "$(backups)" != "$before" ] && no_download_left \
        && [ "$(psql_tatl "SELECT count(*) FROM recordings WHERE title = 'before-newest'")" = 1 ] \
        && lxc "grep -q 'release: 0.0.8-test8 -> $W1' /var/log/tatl/update.log && grep -q 'Tatl $W1 runs' /var/log/tatl/update.log" \
        && modes /var/log/tatl/update.log 'root:root 600'
}
if update_newest > "$work/update_newest.log" 2>&1; then pass "update installs the newest release after a backup"; else fail "update installs the newest release after a backup"; fi
sed 's/^/      /' "$work/update_newest.log"
check "a good update writes checking, waiting, saving, installing and done" states_of_success 0.0.8-test8 "$W1"
echo "      state after a good update: $(state_file)"
check "the state file is root's, 0644: tatl reads it, and tatl and tatl-worker cannot change it" state_is_protected
check "update is /usr/bin/update, found with the PATH of pct exec" lxc "[ \"\$(command -v update)\" = /usr/bin/update ]"

already_current() {
    local before
    before="$(state)"
    run_update "update"
    echo "$update_out"
    [ "$update_status" = 0 ] && [[ "$update_out" == *"Tatl $W1 is already the current release"* && "$update_out" != *"Downloading"* ]] && [ "$before" = "$(state)" ] && state_is "done" null "$W1" "$W1"
}
check "update on the newest release says so: exit 0, no backup, no restart" already_current
check "tatl-update without arguments does the same" lxc "env $UPDATE_ENV /usr/local/bin/tatl-update | grep -q 'already the current release'"

latest "v$WBADSUM"
check "a wrong checksum changes nothing" refused "checksum mismatch" "update --skip-provenance"
latest "v$WNOBUNDLE"
check "a missing .sigstore.json changes nothing" refused "has no $(basename "$(tarball "$WNOBUNDLE")").sigstore.json" "update"
latest "v$W2"
check "update without --skip-provenance refuses a bundle of another file" refused "has no valid build provenance" "update"
latest "v$WNOSCRIPT"
check "a release without tatl.sh changes nothing" refused "has no deploy/proxmox/install/tatl.sh" "update --skip-provenance"
latest v0.9.0
check "a 404 on the file of this machine says what to do" refused "pick another release with update --version" "update"
check "--version picks a release, and refuses a tag that does not exist" refused "the release v0.9.1 has no" "update --version v0.9.1"
check "a tag that is not vMAJOR.MINOR.PATCH is refused" refused "is not a release tag" "update --version 1.2"
check "--version with --from is refused" refused "usage: update" "update --version v$W2 --from /root/x.tar.gz"
latest nightly
check "a newest release with another tag form is refused" refused "'nightly' is not a release tag" "update"
latest none
check "no newest release says so" refused "no newest release" "update"
latest error
check "HTTP 500 for the newest release says to try again" refused "answered HTTP 500" "update"
latest hang
check "no answer for the newest release ends with a message" refused "cannot reach" "update"
latest v0.9.5
check "HTTP 500 on a download says to try again" refused "failed with HTTP 500" "update"
latest v0.9.6
check "a download that never answers ends with a message" refused "Check the network of the container" "update"
UPDATE_ENV="TATL_RELEASE_URL=http://127.0.0.1:9/releases"
check "an unreachable GitHub says to check the network" refused "Check the network of the container" "update"
UPDATE_ENV="TATL_RELEASE_URL=$RELEASES"
latest "v$W2"
not_root() {
    local before
    before="$(state)"
    run_update "su -s /bin/sh tatl -c update"
    { [ "$update_status" = 1 ] && [[ "$update_out" == *"only root can update Tatl"* ]] && [ "$before" = "$(state)" ]; } || { echo "exit $update_status: $update_out"; return 1; }
}
check "update as another user exits 1 with a message" not_root
docker cp deploy/proxmox/install/tatl.sh "$OTHER:/root/"
not_installed() {
    local out
    timeout 120 docker exec "$OTHER" apk add -q bash
    if out="$(timeout 60 docker exec "$OTHER" bash /root/tatl.sh update 2>&1)"; then echo "$out"; return 1; fi
    [[ "$out" == *"Tatl is not installed here"* ]] || { echo "$out"; return 1; }
}
check "update on a machine without Tatl exits 1 with a message" not_installed

busy() { psql_tatl "UPDATE recordings SET state = '$1' WHERE title = 'wait-quiet-busy'" >/dev/null; }
busy Transcribing
UPDATE_ENV="TATL_RELEASE_URL=$RELEASES TATL_UPDATE_WAIT=2"
check "a recording that runs for the whole wait: update names it and changes nothing" refused "wait-quiet-busy" "update --skip-provenance"
busy Done
psql_bin="$(lxc "readlink -f /usr/bin/psql")"
lxc "chmod 0 $psql_bin"
check "a quiet check that fails changes nothing" refused "the quiet check failed" "update --skip-provenance"
lxc "chmod 0755 $psql_bin"

# /usr/bin/pg_dump is a link: the wrapper takes its place for one case.
pg_dump_bin="$(lxc "readlink -f /usr/bin/pg_dump")"
pg_dump_wrapper() { lxc "rm /usr/bin/pg_dump && printf '#!/bin/sh\n%s\n' \"$1\" > /usr/bin/pg_dump && chmod 0755 /usr/bin/pg_dump"; }
pg_dump_restore() { lxc "ln -sfn $pg_dump_bin /usr/bin/pg_dump"; }
pg_dump_wrapper "exit 1"
check "a failed backup changes nothing" refused "the backup failed" "update --skip-provenance"
pg_dump_wrapper "psql -q -d tatl -c \\\"UPDATE recordings SET state = 'Transcribing' WHERE title = 'wait-quiet-busy'\\\"; exec $pg_dump_bin \\\"\\\$@\\\""
work_during_backup() {
    local before
    before="$(current) $(releases) $(service_pids)"
    run_update "update --skip-provenance"
    { [ "$update_status" = 1 ] && [[ "$update_out" == *"work started during the backup"* ]] && [ "$before" = "$(current) $(releases) $(service_pids)" ]; } \
        || { echo "exit $update_status: $update_out"; return 1; }
}
check "work that starts during the backup stops the update" work_during_backup
pg_dump_restore
busy Done

unread_before() {
    local before
    before="$(current) $(releases) $(service_pids)"
    lxc "env $UPDATE_ENV bash -c 'update --skip-provenance | true; echo \${PIPESTATUS[0]} > /tmp/update.status'"
    [ "$(lxc "cat /tmp/update.status")" = 1 ] && [ "$before" = "$(current) $(releases) $(service_pids)" ] && no_download_left \
        && lxc "tail -n 5 /var/log/tatl/update.log | grep -q 'nobody reads the output'"
}
check "output that nobody reads before the release step: nothing changes" unread_before

# start_update <args>: an update in its own session, as from a terminal; hang_up sends SIGHUP to that session.
lxc "printf '%s\n' 'trap : HUP INT TERM' 'echo \$\$ > /tmp/update.pgid' 'update \"\$@\" > /tmp/update.out 2>&1' 'echo \$? > /tmp/update.status' > /root/run-update.sh"
start_update() {
    lxc "rm -f /tmp/update.status /tmp/update.pgid /tmp/update.out"
    "${lxc_exec[@]}" -d "$LXC" sh -c "env $UPDATE_ENV setsid bash /root/run-update.sh $*"
}
wait_for() { lxc "for i in \$(seq 600); do $1 && exit 0; sleep 0.5; done; cat /tmp/update.out; exit 1"; }
wait_out() { wait_for "grep -q '$1' /tmp/update.out 2>/dev/null"; }
hang_up() { lxc "kill -HUP -\$(cat /tmp/update.pgid)"; }
# Ctrl-C goes to the whole process group, as SIGTERM can. It is pressed again until the update ends.
interrupt() { lxc "for i in \$(seq 600); do [ -s /tmp/update.status ] && exit 0; kill -INT -\$(cat /tmp/update.pgid); kill -TERM -\$(cat /tmp/update.pgid); sleep 0.5; done; exit 1"; }
update_ended() { wait_for "[ -s /tmp/update.status ]" && [ "$(lxc "cat /tmp/update.status")" = "$1" ]; }

UPDATE_ENV="TATL_RELEASE_URL=$RELEASES"
hangup_before() {
    local before
    busy Transcribing
    before="$(state)"
    start_update --skip-provenance
    wait_out "Still busy" && hang_up && update_ended 1 && [ "$before" = "$(state)" ] && no_download_left \
        && lxc "grep -q 'the terminal closed' /var/log/tatl/update.log" \
        && failed_state "The terminal closed: the update stops, nothing changed"
}
check "SIGHUP before the release step: nothing changes" hangup_before

alive() { lxc "[ \"\$(sed 's/.*) //' /proc/$(state_field pid)/stat 2>/dev/null | cut -d ' ' -f 20)\" = $(state_field start) ]"; }
killed_update() {
    local from written
    from="$(current)"
    busy Transcribing
    start_update --skip-provenance
    wait_out "Still busy" && state_is running waiting "$from" "$W2" && alive || return 1
    written="$(state_file)"
    lxc "kill -9 -\$(cat /tmp/update.pgid)" && sleep 1
    if [ "$(state_file)" != "$written" ] || alive; then state_file; return 1; fi
    lxc "rm -rf /tmp/tmp.*"
}
check "an update that is killed with kill -9 stays running, and its process is gone" killed_update

terminated_before() {
    local before
    busy Transcribing
    before="$(state)"
    start_update --skip-provenance
    wait_out "Still busy" && lxc "kill -TERM -\$(cat /tmp/update.pgid)" && wait_for "[ -s /tmp/update.status ]" \
        && [ "$before" = "$(state)" ] && no_download_left \
        && failed_state "The update stopped before its end. Log: /var/log/tatl/update.log"
}
check "SIGTERM before the release step: failed, nothing changes" terminated_before

two_at_once() {
    local written
    busy Transcribing
    start_update --skip-provenance
    wait_out "Still busy" || return 1
    written="$(state_file)"
    run_update "update --skip-provenance"
    [ "$(state_file)" = "$written" ] || { echo "the second update changed the state: $(state_file)"; return 1; }
    if [ "$update_status" != 1 ] || [[ "$update_out" != *"another update runs already"* ]]; then echo "exit $update_status: $update_out"; return 1; fi
    busy Done
    update_ended 0 && [ "$(current)" = "$W2" ] && healthy
}
check "a second update at the same time stops, the first ends well" two_at_once

latest "v$WSICK"
hangup_during() {
    start_update --skip-provenance
    wait_out "From here on" && hang_up && update_ended 1 && [ "$(current)" = "$W2" ] && healthy && no_download_left \
        && lxc "grep -q 'switching back to $W2' /var/log/tatl/update.log"
}
check "SIGHUP during the release step of a release that is not healthy: it switches back" hangup_during

interrupt_during() {
    start_update --skip-provenance
    { wait_out "From here on" && interrupt && update_ended 1 && [ "$(current)" = "$W2" ] && healthy && no_download_left \
        && lxc "grep -q 'Tatl $WSICK did not start well' /tmp/update.out"; } \
        || { echo "status $(lxc "cat /tmp/update.status"), current $(current)"; lxc "cat /tmp/update.out"; return 1; }
}
check "SIGINT during the release step of a release that is not healthy: it switches back" interrupt_during
# SIGINT (bit 2) and SIGTERM (bit 15): a service that inherits them as ignored does not stop on rc-service stop.
services_take_signals() {
    local pid mask
    for pid in $(service_pids); do
        mask="$(lxc "awk '/^SigIgn:/ {print \$2}' /proc/$pid/status")"
        [ $((16#$mask & 16#4002)) = 0 ] || { echo "process $pid ignores the signals $mask"; return 1; }
    done
    [ "$(service_pids | wc -w)" = 2 ]
}
check "the services that the update restarted do not ignore SIGINT and SIGTERM" services_take_signals

SICK_LINE="Tatl $WSICK did not start well, so I went back to $W2. The log is /var/log/tatl/update.log on the server."
unhealthy_newest() {
    run_update "update --skip-provenance"
    { [ "$update_status" = 1 ] && [[ "$update_out" == *"error: $SICK_LINE"* ]] \
        && [ "$(current)" = "$W2" ] && healthy && no_download_left; } || { echo "exit $update_status: $update_out"; return 1; }
    failed_state "$SICK_LINE" && state_is failed null "$W2" "$WSICK"
}
check "a newest release that is not healthy: exit 1, the old release runs" unhealthy_newest
echo "      state after a failed update: $(state_file)"

failed_before_switch() {
    local status=0
    lxc "cp -p /etc/tatl/migrate.env /root/migrate.env.kept && : > /etc/tatl/migrate.env" || return 1
    run_update "update --skip-provenance"
    lxc "cp -p /root/migrate.env.kept /etc/tatl/migrate.env" || status=1
    { [ "$status" = 0 ] && [ "$update_status" = 1 ] && [ "$(current)" = "$W2" ] && healthy && no_download_left; } \
        || { echo "exit $update_status: $update_out"; return 1; }
    failed_state "The update failed: /etc/tatl/migrate.env has no ConnectionStrings__Tatl_Owner. The log is /var/log/tatl/update.log on the server."
}
check "a release command that fails before the switch gives its own reason" failed_before_switch

# A release whose health check never passes: the new release and the one before it both count as not healthy.
WBOTH=0.1.3
repack "$WBOTH"
both="$(mktemp -d "$work/XXXXXX")"
tar -xzf "$(tarball "$WBOTH")" -C "$both"
sed -i 's/^wait_healthy() {$/wait_healthy() { return 1;/' "$both/deploy/proxmox/install/tatl.sh"
tar -C "$both" -czf "$(tarball "$WBOTH")" VERSION app worker efbundle deploy
printf '%s  %s\n' "$(sha256sum < "$(tarball "$WBOTH")" | cut -d ' ' -f 1)" "$(basename "$(tarball "$WBOTH")")" > "$(tarball "$WBOTH").sha256"
rm -rf "$both"
publish "$WBOTH"
both_unhealthy() {
    run_update "update --version v$WBOTH --skip-provenance"
    lxc "bash /usr/local/lib/tatl/tatl.sh tools /opt/tatl/current && bash /usr/local/lib/tatl/tatl.sh restart" >/dev/null || return 1
    { [ "$update_status" = 1 ] && [ "$(current)" = "$W2" ] && healthy && no_download_left; } || { echo "exit $update_status: $update_out"; return 1; }
    failed_state "Tatl $WBOTH did not start well. I went back to $W2, but it did not start well either. The log is /var/log/tatl/update.log on the server."
}
check "a release that is not healthy, and a way back that is not healthy either: the line says both" both_unhealthy

printf 'v1"a\\b\tc\001d' | docker exec -i "$LXC" sh -c 'cat > /root/odd-tag'
escaped_message() {
    run_update "update --version \"\$(cat /root/odd-tag)\""
    [ "$update_status" = 1 ] && failed_state "$(printf "The update failed: 'v1\"a\\\\b\tcd' is not a release tag vMAJOR.MINOR.PATCH. Nothing changed")"
}
check "a quote, a backslash and a tab in the error leave valid JSON" escaped_message

# The pasted line of README.md on a container that has no update command yet.
lxc "rm /usr/bin/update"
latest "v$W1"
pasted_line() {
    run_update "bash -c \"\$(curl -fsSL http://127.0.0.1:8899/tatl.sh)\" tatl-update --skip-provenance"
    { [ "$update_status" = 0 ] && [ "$(current)" = "$W1" ] && healthy && lxc "[ \"\$(command -v update)\" = /usr/bin/update ]"; } \
        || { echo "exit $update_status: $update_out"; return 1; }
}
check "the pasted line with tatl-update updates, and update exists afterwards" pasted_line

unread_during() {
    latest "v$W2"
    lxc "env $UPDATE_ENV bash -c 'update --skip-provenance | grep -q -m 1 \"From here on\"; echo \${PIPESTATUS[0]} > /tmp/update.status'"
    wait_for "grep -q 'Tatl $W2 runs' /var/log/tatl/update.log" && [ "$(lxc "cat /tmp/update.status")" = 0 ] && [ "$(current)" = "$W2" ] && healthy
}
check "output that nobody reads during the release step: the update goes to its end" unread_during

older_version() {
    run_update "update --version v$W1 --skip-provenance"
    { [ "$update_status" = 0 ] && [[ "$update_out" == *"release: $W2 -> $W1"* ]] && [ "$(current)" = "$W1" ] && healthy && no_download_left; } \
        || { echo "exit $update_status: $update_out"; return 1; }
}
check "--version installs a release that is not the newest one" older_version
check "--skip-provenance does not accept a release without its tarball" refused "has no tatl-0.9.1-$rid.tar.gz," "update --version v0.9.1 --skip-provenance"
bundle="/srv/download/v$WNOBUNDLE/$(basename "$(tarball "$WNOBUNDLE")").sigstore.json"
lxc "touch $bundle.error"
check "--skip-provenance does not accept HTTP 500 for the .sigstore.json" refused "failed with HTTP 500" "update --version v$WNOBUNDLE --skip-provenance"
lxc "rm $bundle.error"
without_bundle() {
    run_update "update --version v$WNOBUNDLE --skip-provenance"
    { [ "$update_status" = 0 ] && [[ "$update_out" == *"the build provenance of $(basename "$(tarball "$WNOBUNDLE")") is not checked"* ]] \
        && [ "$(current)" = "$WNOBUNDLE" ] && healthy && no_download_left; } || { echo "exit $update_status: $update_out"; return 1; }
}
check "--skip-provenance installs a release that has no .sigstore.json" without_bundle

# The writes of the state fail as on a full disk; to remove the old file still works.
fail_state_writes() {
    lxc "rm /bin/mktemp && printf '%s\n' '#!/bin/sh' 'case \"\$*\" in $STATE*) echo \"mktemp: Read-only file system\" >&2; exit 1 ;; esac' \
        'exec /bin/busybox mktemp \"\$@\"' > /bin/mktemp && chmod 0755 /bin/mktemp"
}
allow_state_writes() { lxc "ln -sfn /bin/busybox /bin/mktemp"; }
unwritable_state() {
    lxc "[ -s $STATE ]" || { echo "no older state"; return 1; }
    fail_state_writes
    run_update "update --version v$W1 --skip-provenance"
    allow_state_writes
    { [ "$update_status" = 0 ] && [[ "$update_out" == *"warning: the state of the update could not be written to $STATE"* ]] \
        && [ "$(current)" = "$W1" ] && healthy && lxc "[ ! -e $STATE ]" && no_download_left; } \
        || { echo "exit $update_status: $update_out"; return 1; }
}
check "a state that cannot be written gives a warning, and the update ends well" unwritable_state

echo "== Requests of the web host (tatl-requests)"
# as_tatl <command>: as the web host, in the request folder.
as_tatl() { lxc "su -s /bin/sh tatl -c 'cd $REQUESTS && $1'"; }
ask_update() { as_tatl "touch update"; }
# wrap_update: an update request runs /usr/bin/update without arguments. This stand-in notes how it was started, then
# takes the local release server and the test tarballs. The release step puts the link back.
wrap_update() {
    lxc "rm -f /tmp/request.runs /usr/bin/update && printf '%s\n' '#!/bin/sh' 'echo \"args=\$#\" >> /tmp/request.runs' \
        'tr \"\\000\" \"\\n\" < /proc/\$\$/environ > /tmp/request.env' \
        'TATL_RELEASE_URL=$RELEASES exec bash /usr/local/lib/tatl/tatl.sh update --skip-provenance' > /usr/bin/update && chmod 0755 /usr/bin/update"
}
unwrap_update() { lxc "ln -sfn /usr/local/lib/tatl/tatl.sh /usr/bin/update"; }
# The folder is empty within 30 s.
requests_taken() { lxc "for i in \$(seq 150); do [ -z \"\$(ls -A $REQUESTS)\" ] && exit 0; sleep 0.2; done; ls -lA $REQUESTS; tail -n 20 /var/log/tatl/requests.log; exit 1"; }
# No update runs any more, and the state is <state> to <version>.
request_ended() {
    lxc "for i in \$(seq 600); do grep -q '\"state\":\"$1\".*\"to\":\"$2\"' $STATE 2>/dev/null && flock -n /run/tatl-update.lock true && exit 0; sleep 0.5; done; cat $STATE; tail -n 20 /var/log/tatl/requests.log; exit 1"
}
service_pid() { lxc "pgrep -f '^/bin/bash /usr/local/lib/tatl/tatl.sh requests'"; }

latest "v$W2"
request_updates() {
    local before
    [ "$(current)" = "$W1" ] || { echo "current is $(current)"; return 1; }
    before="$(service_pid)"
    wrap_update && lxc "rm -f $STATE" && ask_update || return 1
    # The first moment without the request: the state is there.
    lxc "for i in \$(seq 600); do [ ! -e $REQUESTS/update ] && break; sleep 0.05; done; [ ! -e $REQUESTS/update ] && [ -s $STATE ]" || { echo "no state when the request went"; return 1; }
    request_ended "done" "$W2" && [ "$(current)" = "$W2" ] && healthy && no_download_left || return 1
    [ "$(lxc "cat /tmp/request.runs")" = args=0 ] || { lxc "cat /tmp/request.runs"; return 1; }
    [ "$(lxc "sed 's/=.*//' /tmp/request.env | sort | tr '\n' ' '")" = "HOME PATH " ] || { lxc "cat /tmp/request.env"; return 1; }
    requests_ready && [ -n "$(service_pid)" ] && [ "$(service_pid)" != "$before" ] \
        && lxc "cmp /usr/local/lib/tatl/tatl.sh /opt/tatl/current/deploy/proxmox/install/tatl.sh"
}
check "an empty file update from tatl installs the newest release, and tatl-requests runs from it" request_updates
check "the services that a requested update restarted do not ignore SIGINT and SIGTERM" services_take_signals

# stopped_during <rc-service action> <version>: the service stops or restarts while the update waits.
stopped_during() {
    latest "v$2"
    busy Transcribing
    wrap_update && lxc "rm -f $STATE" && ask_update && requests_taken || return 1
    lxc "for i in \$(seq 120); do grep -q '\"step\":\"waiting\"' $STATE 2>/dev/null && exit 0; sleep 0.5; done; exit 1" || return 1
    if ! { lxc "rc-service tatl-requests $1" && sleep 3 && alive; }; then echo "the update is gone: $(state_file)"; busy Done; return 1; fi
    busy Done
    request_ended "done" "$2" && [ "$(current)" = "$2" ] && healthy && requests_ready
}
check "rc-service tatl-requests stop in the middle of an update: the update goes to its end" stopped_during stop "$W1"
check "rc-service tatl-requests restart in the middle of an update: the update goes to its end" stopped_during restart "$W2"

request_during_console_update() {
    local written
    latest "v$W1"
    busy Transcribing
    start_update --skip-provenance
    wait_out "Still busy" && wrap_update || return 1
    written="$(state_file)"
    ask_update && requests_taken || return 1
    if ! { [ "$(lxc "cat /tmp/request.runs")" = args=0 ] && [ "$(state_file)" = "$written" ] \
        && lxc "grep -q 'another update runs already' /var/log/tatl/requests.log"; }; then state_file; lxc "cat /var/log/tatl/requests.log"; return 1; fi
    busy Done
    update_ended 0 && [ "$(current)" = "$W1" ] && healthy
}
check "a request while an update runs from the console starts no second update" request_during_console_update

not_requests() {
    local shadow release
    latest "v$W2"
    shadow="$(lxc "stat -c '%a %U:%G %s %Y' /etc/shadow; sha256sum /etc/shadow")"
    release="$(current)"
    wrap_update && lxc "rm -f /tmp/pwned" || return 1
    # Each one is made outside the folder and moved in, so that the service never sees half of it.
    as_tatl "echo touch /tmp/pwned > /tmp/r.other && mv /tmp/r.other other" && requests_taken || return 1
    as_tatl "echo touch /tmp/pwned > /tmp/r.text && chmod 0755 /tmp/r.text && mv /tmp/r.text update" && requests_taken || return 1
    as_tatl "ln -s /etc/shadow update" && requests_taken || return 1
    as_tatl "ln -s /etc/shadow .hidden" && requests_taken || return 1
    as_tatl "mkdir /tmp/r.dir && ln -s /etc/shadow /tmp/r.dir/link && mkdir /tmp/r.dir/sub && echo x > /tmp/r.dir/sub/update && chmod 0 /tmp/r.dir/sub && mv /tmp/r.dir update" && requests_taken || return 1
    lxc "[ ! -e /tmp/request.runs ] && [ ! -e /tmp/pwned ]" || { echo "something ran"; return 1; }
    [ "$(lxc "stat -c '%a %U:%G %s %Y' /etc/shadow; sha256sum /etc/shadow")" = "$shadow" ] || { echo "/etc/shadow changed"; return 1; }
    [ "$(current)" = "$release" ] && lxc "[ \$(grep -c 'it is not a request' /var/log/tatl/requests.log) -ge 5 ]"
}
check "another name, text, a link and a folder start nothing, are removed with a log line and change nothing outside" not_requests

old_request() {
    lxc "rm -f /tmp/request.runs" && wrap_update || return 1
    as_tatl "touch -d \"2020-01-01 00:00\" /tmp/r.old && mv /tmp/r.old update" && requests_taken || return 1
    lxc "[ ! -e /tmp/request.runs ] && grep -q 'too old' /var/log/tatl/requests.log"
}
check "a request with an old time is removed without an update" old_request

request_without_state() {
    local status=0
    latest "v$WNOBUNDLE"
    busy Transcribing
    wrap_update && fail_state_writes || return 1
    # The older state says done: it must not stay while this update runs without one.
    lxc "[ -s $STATE ]" || { echo "no older state"; return 1; }
    ask_update && lxc "for i in \$(seq 100); do [ ! -e $REQUESTS/update ] && exit 0; sleep 0.2; done; exit 1" || status=1
    lxc "[ ! -e $STATE ] && ! flock -n /run/tatl-update.lock true" || status=1
    busy Done
    lxc "for i in \$(seq 600); do flock -n /run/tatl-update.lock true && exit 0; sleep 0.5; done; exit 1" || status=1
    allow_state_writes
    { [ "$status" = 0 ] && [ "$(current)" = "$WNOBUNDLE" ] && healthy; } || { lxc "tail -n 20 /var/log/tatl/requests.log"; return 1; }
}
check "a requested update that cannot write its state: the request is gone within 20 s, and the update goes to its end" request_without_state
unwrap_update

folder_is_closed() {
    lxc "! su -s /bin/sh tatl-worker -c 'touch $REQUESTS/update' && ! su -s /bin/sh tatl-worker -c 'ls $REQUESTS' \
        && ! su -s /bin/sh tatl -c 'mv $REQUESTS /var/lib/tatl/other' && ! su -s /bin/sh tatl -c 'rmdir $REQUESTS' \
        && ! su -s /bin/sh tatl -c 'chmod 0777 $REQUESTS'" && modes "$REQUESTS" 'root:tatl 770'
}
check "tatl-worker cannot use the folder, and tatl cannot rename or replace it" folder_is_closed

# requests_warns <release-dir>: the step fails, tools still exits 0 and says so.
requests_warns() {
    local out
    out="$(lxc "bash /usr/local/lib/tatl/tatl.sh tools $1" 2>&1)" || { echo "$out"; return 1; }
    [[ "$out" == *"warning: an update cannot be started from the app"* ]] || { echo "$out"; return 1; }
}
lxc "rm -rf /root/norequests && cp -R /opt/tatl/current/. /root/norequests && rm /root/norequests/deploy/proxmox/install/tatl-requests.initd"
check "a release without the service file warns and goes on" requests_warns /root/norequests
lxc "rm -rf /root/norequests"
update_with_broken_requests() {
    latest "v$W2"
    lxc "rc-service tatl-requests stop >/dev/null && rmdir $REQUESTS && touch $REQUESTS" || return 1
    run_update "update --skip-provenance"
    lxc "rm $REQUESTS"
    { [ "$update_status" = 0 ] && [[ "$update_out" == *"warning: an update cannot be started from the app"* ]] \
        && [ "$(current)" = "$W2" ] && healthy; } || { echo "exit $update_status: $update_out"; return 1; }
}
check "a setup of the service that fails gives a warning, and the update ends well" update_with_broken_requests

echo "== Install without values: set up in the browser"
LXC="$SETUP_LXC"
start_lxc "$LXC" "$SETUP_IP"
use_upstream_dns
for file in "$(tarball "$V1")" "$(tarball "$V1").sha256" "$(tarball "$V2")" "$(tarball "$V2").sha256" \
    "$(tarball "$NO_PAGE")" "$(tarball "$NO_PAGE").sha256" deploy/proxmox/install/tatl-install.sh deploy/proxmox/install/tatl.sh; do
    docker cp "$file" "$LXC:/root/"
done
lxc "apk add -q bash util-linux-misc"
no_page="bash /root/tatl-install.sh --from /root/$(basename "$(tarball "$NO_PAGE")") --skip-provenance"
no_page_without_terminal() {
    local out status=0
    out="$(lxc "$no_page </dev/null" 2>&1)" || status=$?
    { [ "$status" = 1 ] && [[ "$out" == *"TATL_HOSTNAME must be a host name"* && "$out" != *"#key="* ]] && lxc "[ ! -e /etc/tatl/tatl.env ]"; } \
        || { echo "exit $status: $out"; return 1; }
}
check "a release without the setup page asks for the values: without a terminal it stops before a change" no_page_without_terminal
no_page_on_terminal() {
    local out
    out="$(lxc "(sleep 10; printf '\\n\\n\\n\\n') | script -qec '$no_page' /dev/null" 2>&1 | tr -d '\r')" || true
    [[ "$out" == *"Public host name"* && "$out" == *"GitHub client id"* && "$out" != *"#key="* ]] || { echo "$out"; return 1; }
}
check "a release without the setup page prompts on a terminal" no_page_on_terminal
"${lxc_exec[@]}" -d "$LXC" sh -c 'while :; do ps -o args >> /tmp/ps.log; sleep 0.2; done'
install_out="$(timeout 1200 "${lxc_exec[@]}" "$LXC" sh -c "bash /root/tatl-install.sh --from $V1_FILE --skip-provenance </dev/null" 2>&1)" \
    || { fail "install without values exits 0"; printf '%s\n' "$install_out" | tail -n 20 | sed 's/^/      /'; }
printf '%s\n' "$install_out" | tail -n 8 | sed 's/#key=.*/#key=XXXX-XXXX-XXXX-XXXX/; s/^/      /'

# The key of the one link in <text>.
key_of() { printf '%s\n' "$1" | sed -n "s|^ *http://$SETUP_IP:8080/setup#key=\\([A-Z2-9-]\\{19\\}\\)$|\\1|p"; }
FIRST_KEY="$(key_of "$install_out")"
ends_with_link() {
    [ -n "$FIRST_KEY" ] && [ "$(printf '%s' "$install_out" | grep -c '#key=')" = 1 ] \
        && [[ "$(printf '%s\n' "$install_out" | grep . | tail -n 1)" == *"/setup#key=$FIRST_KEY" ]]
}
check "the install without values ends with one link to the setup" ends_with_link

# code <container> <curl arguments>: the HTTP status.
code() { local from="$1"; shift; timeout 60 docker exec "$from" curl -s -o /dev/null -w '%{http_code}' "$@"; }
direct() { code "$OTHER" "$@"; }
unlock() { direct -X POST -H 'Content-Type: application/json' -d "{\"key\":\"$1\"}" "http://$SETUP_IP:8080/setup/unlock"; }
is() { local want="$1" got; shift; got="$("$@")"; [ "$got" = "$want" ] || { echo "HTTP $got, not $want"; return 1; }; }
# The app reads the setup state again after at most 5 seconds.
soon() { local _; for _ in $(seq 10); do "$@" >/dev/null && return 0; sleep 1; done; "$@"; }

check "Setup__Enabled is written, and no host name, proxy or GitHub line" lxc "grep -qx \"Setup__Enabled='true'\" /etc/tatl/tatl.env && ! grep -qE '^(TATL_HOSTNAME|AllowedHosts|ForwardedHeaders__|Auth__GitHub__)' /etc/tatl/tatl.env"
private_rule() { lxc "nft list chain inet filter input | grep -F 'ip saddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 } tcp dport 8080 accept'"; }
check "the firewall accepts the app port from private addresses" private_rule
check "a direct visit from another host goes to /setup" is "302" direct -H 'Accept: text/html' "http://$SETUP_IP:8080/"
check "/setup answers another host on the network" is 200 direct "http://$SETUP_IP:8080/setup"
check "/api/me gives 503 during the setup" is 503 direct "http://$SETUP_IP:8080/api/me"
check "the printed key unlocks the setup" is 204 unlock "$FIRST_KEY"
# status_says <text>: the callback line of tatl-status.
status_says() {
    local out
    out="$(lxc "/usr/local/bin/tatl-status" 2>&1)" || { echo "$out"; return 1; }
    [[ "$out" == *"OAuth callback: $1"* ]] || { echo "$out"; return 1; }
}
check "tatl-status without a saved host name says that the setup is not finished" status_says "not known yet: finish the setup in the browser (tatl-setup)"
psql_tatl "ALTER TABLE server_settings RENAME TO server_settings_gone" >/dev/null
check "tatl-status that cannot read the host name says so" status_says "unknown: the database does not answer"
psql_tatl "ALTER TABLE server_settings_gone RENAME TO server_settings" >/dev/null

echo "== tatl-setup before the end"
again_out="$(lxc "tatl-setup" 2>&1)" || { fail "tatl-setup exits 0"; printf '%s\n' "$again_out" | sed 's/^/      /'; }
SECOND_KEY="$(key_of "$again_out")"
new_key() { [ -n "$SECOND_KEY" ] && [ "$SECOND_KEY" != "$FIRST_KEY" ]; }
check "tatl-setup prints a link with a new key" new_key
check "the old key is wrong" is 400 unlock "$FIRST_KEY"
check "the new key unlocks" is 204 unlock "$SECOND_KEY"
lxc "pkill -f '[w]hile :; do ps' || true"
no_key_left() {
    local key
    for key in "$FIRST_KEY" "$SECOND_KEY" "${FIRST_KEY//-/}" "${SECOND_KEY//-/}"; do
        [ -n "$key" ] || { echo "no key"; return 1; }
        lxc "[ \$(wc -l < /tmp/ps.log) -gt 100 ] && ! grep -rqF -- '$key' /var/log /etc/tatl" || return 1
        # The sampler is stopped, so this search is not in its own log.
        lxc "! grep -qF -- '$key' /tmp/ps.log" || return 1
    done
}
check "the key is not in /var/log, in ps or in the env files" no_key_left

# refused_setup <message> <command>: exit 1 with the message and no link.
refused_setup() {
    local out status=0
    out="$(lxc "$2 </dev/null" 2>&1)" || status=$?
    { [ "$status" = 1 ] && [[ "$out" == *"$1"* && "$out" != *"#key="* ]]; } || { echo "exit $status: $out"; return 1; }
}
check "tatl-setup as another user is refused" refused_setup "only root can run tatl-setup" "su -s /bin/sh tatl -c tatl-setup"
ip_bin="$(lxc "command -v ip")"
lxc "mv $ip_bin /root/ip.real && printf '#!/bin/sh\nexit 0\n' > $ip_bin && chmod 0755 $ip_bin"
check "without an IPv4 address tatl-setup says so" refused_setup "no IPv4 address" "tatl-setup"
lxc "mv -f /root/ip.real $ip_bin"
check "the key stays good after that refusal" is 204 unlock "$SECOND_KEY"
psql_tatl "ALTER TABLE setup_state RENAME TO setup_state_gone" >/dev/null
check "tatl-setup without its database says that no key was made" refused_setup "no setup key was made" "tatl-setup"
check "a second run that cannot make a link says that Tatl is installed" refused_setup "Tatl is installed, but there is no setup link" "bash /usr/local/lib/tatl/tatl-install.sh"
psql_tatl "ALTER TABLE setup_state_gone RENAME TO setup_state" >/dev/null

echo "== After the setup"
# The end of the setup needs a sign-in at GitHub: write what it stores.
psql_tatl "UPDATE setup_state SET key_hash = NULL, key_expires_at = NULL, epoch = epoch + 1, done_at = now()" >/dev/null
psql_tatl "INSERT INTO server_settings (name, value, protected, updated_at) VALUES ('AllowedHosts', '$HOST', false, now()), ('ForwardedHeaders:KnownProxies:0', '$NGINX_IP', false, now())" >/dev/null
lxc "bash /usr/local/lib/tatl/tatl.sh restart" >/dev/null || fail "restart after the setup exits 0"
done_at() { psql_tatl "SELECT done_at FROM setup_state"; }
DONE_AT="$(done_at)"
stays_closed() {
    [ -n "$DONE_AT" ] && [ "$(done_at)" = "$DONE_AT" ] \
        && is 404 code "$NGINX" -H "Host: $HOST" "http://$SETUP_IP:8080/setup" \
        && is 200 code "$NGINX" -H "Host: $HOST" "http://$SETUP_IP:8080/health" \
        && is 403 direct "http://$SETUP_IP:8080/setup"
}
check "after the setup /setup is 404 through the proxy and a direct visit is 403" soon stays_closed
check "tatl-status prints the callback URL of the saved host name" status_says "https://$HOST/signin-github"
second_run() {
    local out
    out="$(timeout 600 "${lxc_exec[@]}" "$LXC" sh -c "bash /usr/local/lib/tatl/tatl-install.sh </dev/null" 2>&1)" || { echo "$out"; return 1; }
    { [[ "$out" == *"The setup is done"* && "$out" != *"#key="* ]] && private_rule >/dev/null && stays_closed; } || { echo "$out"; return 1; }
}
lxc "mv /opt/tatl/current/app/web/setup.html /root/setup.html.real"
check "a second run of the installer does not open the setup, also when the release has no setup page" second_run
lxc "echo \"OneDrive__ClientId='11111111-2222-3333-4444-555555555555'\" >> /etc/tatl/tatl.env"
browser_keeps_onedrive() { second_run && lxc "grep -qx \"OneDrive__ClientId='11111111-2222-3333-4444-555555555555'\" /etc/tatl/tatl.env"; }
check "a second run keeps OneDrive__ClientId on an install that is set up in the browser" browser_keeps_onedrive
lxc "mv /root/setup.html.real /opt/tatl/current/app/web/setup.html"
update_keeps_closed() {
    lxc "/usr/local/bin/tatl-update --from /root/$(basename "$(tarball "$V2")") --skip-provenance" >/dev/null && soon stays_closed \
        && lxc "grep -qx \"Setup__Enabled='true'\" /etc/tatl/tatl.env"
}
check "an update does not open the setup" update_keeps_closed
check "tatl-setup without a terminal needs --reopen and says what opens again" refused_setup "tatl-setup --reopen" "tatl-setup"
# ask_reopen <answer>: tatl-setup on a terminal.
ask_reopen() { lxc "(sleep 10; echo $1) | script -qec tatl-setup /dev/null" | tr -d '\r'; }
says_no() {
    local out
    out="$(ask_reopen n)"
    { [[ "$out" == *"the public address does not work"* && "$out" == *"Nothing changed"* && "$out" != *"#key="* ]] && stays_closed; } || { echo "$out"; return 1; }
}
check "tatl-setup on a terminal asks first; no changes nothing" says_no
says_yes() {
    local out key
    out="$(ask_reopen y)"
    key="$(key_of "$out")"
    { [ -n "$key" ] && soon is 204 unlock "$key"; } || { echo "$out"; return 1; }
}
check "yes opens the setup again with a key that works" says_yes
reopen_flag() {
    local key
    key="$(key_of "$(lxc "tatl-setup --reopen")")"
    [ -n "$key" ] && soon is 204 unlock "$key"
}
check "tatl-setup --reopen needs no terminal" reopen_flag

echo "== A start of the container"
restart_keeps_console() {
    proxmox_inittab
    docker restart "$LXC" >/dev/null
    for _ in $(seq 60); do lxc "rc-service tatl-console status" >/dev/null 2>&1 && break; sleep 1; done
    lxc "rc-service tatl-console status" && login_free && root_locked
}
check "after a start with the lines of Proxmox the three lines have no login again" restart_keeps_console

echo
if [ "$failures" = 0 ]; then echo "ALL CHECKS PASSED"; else echo "$failures CHECK(S) FAILED"; exit 1; fi
