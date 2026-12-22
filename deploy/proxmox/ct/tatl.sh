#!/usr/bin/env bash
# Tatl: Proxmox VE host script. Creates an unprivileged Alpine LXC and installs Tatl in it from a GitHub release.
# Run on the Proxmox host as root.
#
#   tatl.sh [--tarball <file> | --version <tag>] [--dry-run] [--yes]         create the container and install
#   tatl.sh --update <ctid> [--tarball <file> | --version <tag>] [--dry-run] update the release in a container
#
# Without --update on a terminal the script finds the running containers with the tag tatl that hold Tatl and
# offers to update one (the default), to install a new one or to cancel. A stopped container with the tag is
# named, with the pct start command. Every update refuses a container without /opt/tatl/current before it writes
# anything in it, says so and exits 0 when the release is already current, shows the old and the new release and
# asks "Continue?" (--yes skips it), and then: waits up to 500 s until no recording, pipeline job or side request
# runs, runs tatl-backup and checks again that it is quiet, makes a snapshot tatl_<yyyymmddHHMMSS>, runs the
# release of the new tatl.sh (it switches back when the new release is not healthy) and deletes the snapshot
# when the release is healthy. A failed release keeps the snapshot, says to check tatl-status first, and
# prints the pct rollback command for a container that is still broken.
#
# With a terminal the install is guided: it asks every question (container id, storage, network, host name,
# proxy IP, app port, GitHub login, allowed users, backup job), Enter takes the default, a bad answer is
# asked again with the reason, and it shows a summary and asks "Continue? [y/N]" before it changes anything.
# An environment variable with the same name skips its question, but its value is checked too. Without a
# terminal the script needs --yes and the required variables, else it stops and names what is missing.
#
# Without --tarball it downloads the newest release (or --version <tag>) from GitHub: the host needs curl and network
# access. x86_64 takes the linux-musl-x64 release file, aarch64 the linux-musl-arm64 one; another architecture
# stops. With --tarball it installs a local release tarball (an offline install) and needs no download; a tarball
# of the other architecture is refused. The host needs bash, coreutils, tar, pct, pveam, pvesh and pvesm.
# The host checks <file>.sha256 and requires <file>.sigstore.json; --skip-provenance is passed to the container and
# skips only its build provenance check. With --tarball the two install scripts come out of the tarball; with a
# download they come from raw.githubusercontent.com at the same tag, not from the tarball that they check. The
# container checks the tarball again. Answers go in with 'pct push' (mode 0600), never as an argument.
# --dry-run prints every pct/pveam/pvesh command and runs none.
set -euo pipefail

APP="Tatl"
TATL_REPO="${TATL_REPO:-droosma/tatl}"               # the release repository
var_tags="${var_tags:-tatl}"
var_cpu="${var_cpu:-2}"
var_ram="${var_ram:-2048}"
var_swap="${var_swap:-1024}"
var_disk="${var_disk:-32}"
var_version="${var_version:-}"                     # Alpine: empty is 3.23 on x86_64, 3.24 on aarch64 (detect_arch)
var_unprivileged="${var_unprivileged:-1}"
var_hostname="${var_hostname:-tatl}"
var_ctid="${var_ctid:-}"                             # asked with the next free id as default; required without a terminal
var_storage="${var_storage:-}"                       # asked from the active storages; default local-lvm when it is in the list
var_template_storage="${var_template_storage:-local}"
var_bridge="${var_bridge:-vmbr0}"
var_net="${var_net:-}"                               # asked: dhcp (the default) or a static address, for example 192.168.1.50/24
var_gateway="${var_gateway:-}"                       # required for a static var_net
var_backup="${var_backup:-}"                         # asked: yes | no (the default is no)
var_backup_storage="${var_backup_storage:-}"         # required for var_backup=yes; no default, up to 11 archives can fill the system disk
var_backup_schedule="${var_backup_schedule:-03:00}"
var_otel_endpoint="${var_otel_endpoint:-}"           # OTLP endpoint, for example http://192.168.1.60:4318. Empty: telemetry off. Not a question
TATL_HOSTNAME="${TATL_HOSTNAME:-}"
TATL_NGINX_IP="${TATL_NGINX_IP:-}"
TATL_PORT="${TATL_PORT:-}"
TATL_ALLOWED_USERS="${TATL_ALLOWED_USERS:-}"
TATL_GH_CLIENT_ID="${TATL_GH_CLIENT_ID:-}"
TATL_GH_CLIENT_SECRET="${TATL_GH_CLIENT_SECRET:-}"
TATL_OTLP_ENDPOINT="${TATL_OTLP_ENDPOINT:-}"
TATL_OTLP_HEADERS="${TATL_OTLP_HEADERS:-}"
TATL_CLAUDE_VERSION="${TATL_CLAUDE_VERSION:-}"

DRY_RUN=0
YES=0                                                # --yes: every answer comes from the environment, no question and no confirm
INTERACTIVE=0
BACKUP_JOB=0
TARBALL=""
VERSION=""                                           # --version <tag>: download this release instead of the newest
TAG=""                                               # the tag of a downloaded release
SKIP_PROVENANCE=0
UPDATE_CTID=""
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

msg() { echo -e "\e[1;32m==>\e[0m $*"; }
die() { echo -e "\e[1;31merror:\e[0m $*" >&2; exit 1; }

# Runs a Proxmox command, or prints it with --dry-run.
pve() {
    if [ "$DRY_RUN" = 1 ]; then
        printf '+'
        printf ' %q' "$@"
        printf '\n'
    else
        "$@"
    fi
}

# Runs a command in a container. Every pct exec goes through here: with a terminal on any of its standard
# streams, pct exec opens a pseudo terminal in the container. A script there then asks questions, also with
# --yes, or the command dies with SIGHUP (129). So standard input is /dev/null, and standard output and error
# go through a pipe. pipefail keeps the exit code of pct.
pct_exec() {
    local ctid="$1"
    shift
    pve pct exec "$ctid" -- "$@" </dev/null 2>&1 | cat
}

usage() {
    echo "usage: tatl.sh [--tarball <file> | --version <tag>] [--dry-run] [--yes]"
    echo "       tatl.sh --update <ctid> [--tarball <file> | --version <tag>] [--dry-run]"
    echo "With a terminal it asks the questions and shows a summary before it changes anything."
    echo "Without --update on a terminal it offers to update a running Tatl container, install a new one or cancel."
    echo "--yes takes every answer from the environment and confirms without a terminal."
    echo "Without --tarball it downloads the newest release (or --version <tag>) from GitHub with curl."
    echo "--skip-provenance installs without the build provenance check in the container."
    echo "Overrides: var_ctid var_storage var_cpu var_ram var_swap var_disk var_version var_hostname var_template_storage"
    echo "           var_bridge var_net var_gateway var_backup var_backup_storage var_backup_schedule var_otel_endpoint ..."
    exit "${1:-0}"
}

parse_args() {
    while [ $# -gt 0 ]; do
        case "$1" in
            --dry-run) DRY_RUN=1; shift ;;
            --yes) YES=1; shift ;;
            --tarball) TARBALL="${2:?--tarball needs a file}"; shift 2 ;;
            --version) VERSION="${2:?--version needs a tag}"; shift 2 ;;
            --update) UPDATE_CTID="${2:?--update needs a container id}"; shift 2 ;;
            --skip-provenance) SKIP_PROVENANCE=1; shift ;;
            -h | --help) usage ;;
            *) echo "unknown option: $1" >&2; usage 1 ;;
        esac
    done
    if [ -n "$TARBALL" ] && [ -n "$VERSION" ]; then die "give --tarball or --version, not both"; fi
    if [ -n "$VERSION" ]; then check_tag "$VERSION"; fi
}

# Sets RID (the release file) and TEMPLATE_ARCH (the Alpine template) for this machine, and the default
# var_version: Proxmox offers no Alpine 3.23 template for arm64. Another architecture stops at once.
detect_arch() {
    local arch
    arch="$(uname -m 2>/dev/null)" || die "cannot read the machine architecture (uname -m)"
    case "$arch" in
        x86_64) RID=linux-musl-x64; TEMPLATE_ARCH=amd64; var_version="${var_version:-3.23}" ;;
        aarch64) RID=linux-musl-arm64; TEMPLATE_ARCH=arm64; var_version="${var_version:-3.24}" ;;
        *) die "Tatl has releases for x86_64 and aarch64 only: the machine is $arch" ;;
    esac
}

# A release tag: vMAJOR.MINOR.PATCH, the form the release workflow names it.
check_tag() {
    [[ "$1" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "tag '$1' is not a release tag vMAJOR.MINOR.PATCH"
}

# The tag of the newest release: follows the redirect of /releases/latest. No API call, no jq.
latest_tag() {
    local url
    url="$(curl -fsSL -o /dev/null -w '%{url_effective}' "https://github.com/$TATL_REPO/releases/latest")" \
        || die "cannot read the newest release of $TATL_REPO: check the network, or give --version <tag>"
    case "$url" in
        */releases/tag/*) printf '%s' "${url##*/releases/tag/}" ;;
        *) die "unexpected answer from github.com: $url" ;;
    esac
}

# Sets TAG and TARBALL: downloads the tarball, its .sha256 and its .sigstore.json of $TAG (or of the newest
# release) into $WORK, then checks the checksum on the host before anything is created.
get_release() {
    command -v curl >/dev/null || die "the download needs curl: for an offline install give --tarball <file>"
    if [ -n "$VERSION" ]; then
        TAG="$VERSION"
    else
        TAG="$(latest_tag)"
    fi
    check_tag "$TAG"
    local version="${TAG#v}" name base suffix code
    name="tatl-$version-$RID"
    base="https://github.com/$TATL_REPO/releases/download/$TAG"
    TARBALL="$WORK/$name.tar.gz"
    msg "Downloading release $TAG"
    for suffix in "" ".sha256" ".sigstore.json"; do
        if code="$(curl -fsSL --retry 3 --max-time 600 -w '%{http_code}' -o "$TARBALL$suffix" "$base/$name.tar.gz$suffix")"; then
            continue
        fi
        # Only a 404 says that the release lacks the file. After any other failure the file can exist, so the
        # message must not send the user to --skip-provenance.
        [ "$code" = 404 ] || die "download of $name.tar.gz$suffix failed: check the network and run the command again"
        # A release from before the build provenance check (up to v0.2.2) carries no bundle. With
        # --skip-provenance the download goes on without it; the install script of such a release has no
        # check to skip, and install_in_container runs it without the flag.
        if [ "$suffix" = ".sigstore.json" ] && [ "$SKIP_PROVENANCE" = 1 ]; then
            echo "warning: the release $TAG has no $name.tar.gz.sigstore.json: installing without the build provenance check" >&2
            rm -f "$TARBALL.sigstore.json"
            continue
        fi
        if [ "$suffix" = ".sigstore.json" ]; then
            die "the release $TAG has no $name.tar.gz.sigstore.json: give --skip-provenance to install without the build provenance check"
        fi
        [ -n "$suffix" ] || die "the release $TAG has no file for this machine ($(uname -m)): no $name.tar.gz"
        die "download of $name.tar.gz$suffix failed: the release $TAG has no $name.tar.gz$suffix"
    done
    check_tarball
}

# The checksum is checked on the host before anything is created. The provenance bundle must sit next to the
# tarball, because the container checks it; --skip-provenance is the only way past it.
check_tarball() {
    [ -f "$TARBALL" ] || die "$TARBALL does not exist"
    case "$(basename "$TARBALL")" in
        *-"$RID".tar.gz) ;;
        *-linux-musl-x64.tar.gz | *-linux-musl-arm64.tar.gz)
            die "$TARBALL is for another architecture: this machine is $(uname -m) and needs the $RID file" ;;
    esac
    [ -f "$TARBALL.sha256" ] || die "$TARBALL.sha256 is missing: the checksum cannot be checked"
    (cd "$(dirname "$TARBALL")" && sha256sum -c "$(basename "$TARBALL").sha256" >/dev/null) || die "checksum mismatch for $TARBALL"
    if [ "$SKIP_PROVENANCE" = 0 ] && [ ! -f "$TARBALL.sigstore.json" ]; then
        die "$TARBALL.sigstore.json is missing: give --skip-provenance to install without the build provenance check"
    fi
}

# The install scripts. With --tarball they come from the tarball that was just checked; with a downloaded
# release they come from raw.githubusercontent.com at the same tag, not from the tarball that they check.
get_scripts() {
    local base script
    if [ -n "$TAG" ]; then
        base="https://raw.githubusercontent.com/$TATL_REPO/$TAG/deploy/proxmox/install"
        for script in tatl.sh tatl-install.sh; do
            curl -fsSL --retry 3 --max-time 300 -o "$WORK/$script" "$base/$script" \
                || die "download of $base/$script failed"
        done
    else
        tar -xzf "$TARBALL" -C "$WORK" deploy/proxmox/install/tatl-install.sh deploy/proxmox/install/tatl.sh \
            || die "$TARBALL holds no deploy/proxmox/install scripts"
        cp "$WORK/deploy/proxmox/install/tatl-install.sh" "$WORK/deploy/proxmox/install/tatl.sh" "$WORK/"
    fi
}

# --- The guided questions ---
# Every valid_* function prints the reason and returns 1 when the value is not valid. An empty value is
# valid only for the allow-list (empty: nobody can log in, the caller warns) and for the client id
# (empty: no GitHub login).

# The id belongs to a container or to a VM.
in_use() {
    grep -qx "$1" <<< "$(pct list 2>/dev/null | awk 'NR>1 {print $1}')" && return 0
    if command -v qm >/dev/null 2>&1; then
        grep -qx "$1" <<< "$(qm list 2>/dev/null | awk 'NR>1 {print $1}')" && return 0
    fi
    return 1
}

valid_ctid() {
    [ -n "$1" ] || { echo "a container id is required, for example 9201"; return 1; }
    case "$1" in
        *[!0-9]*) echo "the container id must be a number, for example 9201"; return 1 ;;
    esac
    # Proxmox VE accepts ids up to 999999999. The digit count goes first: [ cannot compare a number
    # beyond the 64-bit integer range.
    [ "${#1}" -le 9 ] || { echo "the container id $1 is out of range 100-999999999"; return 1; }
    if [ "$1" -lt 100 ] || [ "$1" -gt 999999999 ]; then
        echo "the container id $1 is out of range 100-999999999"
        return 1
    fi
    if [ "$DRY_RUN" = 0 ] && in_use "$1"; then
        echo "the id $1 is in use (container or VM): pick a free id, for example with 'pvesh get /cluster/nextid'"
        return 1
    fi
    return 0
}

valid_ipv4() {
    local octets octet
    [ -n "$1" ] || { echo "an IPv4 address is required, for example 192.168.1.10"; return 1; }
    # The whole string goes through the regex first: 'read -ra' with IFS='.' drops a trailing empty field,
    # so '192.168.1.10.' would still look like four octets.
    [[ "$1" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] \
        || { echo "'$1' is not an IPv4 address such as 192.168.1.10"; return 1; }
    IFS='.' read -ra octets <<< "$1"
    for octet in "${octets[@]}"; do
        [ "$octet" -le 255 ] || { echo "'$1' is not an IPv4 address: $octet is above 255"; return 1; }
    done
    return 0
}

valid_port() {
    case "$1" in
        '' | *[!0-9]*) echo "the port must be a number such as 8080"; return 1 ;;
    esac
    # The digit count goes first: [ cannot compare a number beyond the 64-bit integer range.
    [ "${#1}" -le 5 ] || { echo "the port $1 is out of range 1-65535"; return 1; }
    if [ "$1" -lt 1 ] || [ "$1" -gt 65535 ]; then
        echo "the port $1 is out of range 1-65535"
        return 1
    fi
    return 0
}

valid_host() {
    [ -n "$1" ] || { echo "a host name is required, for example tatl.example.com"; return 1; }
    [ "${#1}" -le 253 ] || { echo "'$1' is longer than 253 characters"; return 1; }
    [[ "$1" =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$ ]] \
        || { echo "'$1' is not a host name such as tatl.example.com"; return 1; }
    return 0
}

valid_net() {
    [ "$1" = dhcp ] && return 0
    case "$1" in
        */*)
            # Match the whole value before splitting it: two slashes ('192.168.1.50/24/24') are not an
            # address, and the two splits below would ignore the part between the slashes.
            case "$1" in
                */*/*) echo "'$1' is not dhcp or an address such as 192.168.1.50/24"; return 1 ;;
            esac
            local ip="${1%%/*}" prefix="${1##*/}"
            if ! valid_ipv4 "$ip" >/dev/null; then
                echo "'$1' is not dhcp or an address such as 192.168.1.50/24"
                return 1
            fi
            case "$prefix" in
                '' | *[!0-9]*) echo "'$1' is not dhcp or an address such as 192.168.1.50/24"; return 1 ;;
            esac
            # The digit count goes first: [ cannot compare a number beyond the 64-bit integer range.
            [ "${#prefix}" -le 2 ] || { echo "the prefix in '$1' is out of range 0-32"; return 1; }
            if [ "$prefix" -lt 0 ] || [ "$prefix" -gt 32 ]; then
                echo "the prefix in '$1' is out of range 0-32"
                return 1
            fi
            return 0 ;;
        *) echo "'$1' is not dhcp or an address such as 192.168.1.50/24"; return 1 ;;
    esac
}

valid_users() {
    [ -z "$1" ] && return 0
    [[ "$1" =~ ^github:[0-9]+(,github:[0-9]+)*$ ]] \
        || { echo "'$1' is not a user list: give github:<numeric id>, comma-separated, for example github:12345678"; return 1; }
    return 0
}

# A client id may be empty: then there is no GitHub login.
valid_optional() { return 0; }

# The client secret is required when a client id is given.
valid_secret() {
    [ -n "$1" ] || { echo "the client secret is required with the client id"; return 1; }
    return 0
}

# check_valid NAME VALUE VALIDATOR: dies with the reason of the validator.
check_valid() {
    local reason
    reason="$("$3" "$2")" || die "$1: $reason"
}

# prompt_valid VAR "question" [default] validator [secret]: asks on the terminal until the validator
# passes; Enter takes the default. An environment value never comes here: it is checked before.
prompt_valid() {
    local var="$1" question="$2" default="${3:-}" validator="$4" secret="${5:-}" value
    while true; do
        if [ -n "$secret" ]; then
            read -r -s -p "$question: " value
            echo
        else
            read -r -p "$question${default:+ [$default]}: " value
        fi
        value="${value:-$default}"
        if "$validator" "$value"; then
            printf -v "$var" '%s' "$value"
            return 0
        fi
    done
}

# Prints "name free-KiB" for every active storage in the pvesm status output on stdin. The free column
# is named Free or Available, depending on the PVE version. PVE 9 names the columns "Total (KiB)" and
# "Available (KiB)": the name holds a space, so " (KiB)" leaves the header before the columns are
# counted and both header forms number the columns as the rows do. pvesm prints the sizes in KiB.
pvesm_free() {
    awk '
        NR == 1 {
            gsub(/ \(KiB\)/, "")
            for (i = 1; i <= NF; i++) {
                if ($i == "Name") n = i
                else if ($i == "Status") s = i
                else if ($i == "Free" || $i == "Available") f = i
            }
            if (!n || !s || !f) { print "pvesm status has no Name, Status and Free/Available columns" > "/dev/stderr"; exit 1 }
            next
        }
        $s == "active" { print $n, $f }
    '
}

# choose_storage VAR <content> <min GiB>: sets VAR to an active storage that can hold <content> with at
# least <min GiB> free. The environment value wins and is checked against the list. On a terminal it shows
# a numbered list; Enter takes the default: local-lvm when it is in the list, else the storage with the
# most free space. The backup storage has no default, because up to 11 archives can fill the system disk.
# Without a terminal it takes the default and stops when no storage fits. With soft, a list without a
# match prints its reason and returns 1 instead of stopping, so the caller can go on without the job.
choose_storage() {
    local var="$1" content="$2" min_gib="$3" soft="${4:-}"
    local value="${!var:-}" name free list best="" best_free=-1 default="" entry i resolved
    # pvesm status prints its sizes in KiB.
    local min_kib=$(( min_gib * 1024 * 1024 ))
    local -a names=() frees=()
    if [ "$DRY_RUN" = 1 ]; then
        # A dry run changes nothing and cannot read the storages: the value or the default stands.
        if [ -z "$value" ]; then
            if [ "$content" = rootdir ]; then
                value=local-lvm
            else
                die "$var is required for a backup job: set it, for example var_backup_storage=backup"
            fi
        fi
        printf -v "$var" '%s' "$value"
        return 0
    fi
    list="$(pvesm status --content "$content" | pvesm_free)" \
        || die "cannot read the storages with '$content' content: run 'pvesm status --content $content'"
    while read -r name free; do
        [ -n "$name" ] || continue
        case "$free" in '' | *[!0-9]*) continue ;; esac
        [ "$free" -ge "$min_kib" ] || continue
        names+=("$name")
        frees+=("$free")
        if [ "$free" -gt "$best_free" ]; then best="$name"; best_free="$free"; fi
    done <<< "$list"
    if [ "${#names[@]}" = 0 ]; then
        local reason="no storage with '$content' content has at least $min_gib GiB free: free space on the storages, or add a storage that has (pvesm status --content $content)"
        if [ "$soft" = soft ]; then echo "$reason" >&2; return 1; fi
        die "$reason"
    fi
    if [ -n "$value" ]; then
        for i in "${!names[@]}"; do
            if [ "${names[$i]}" = "$value" ]; then
                printf -v "$var" '%s' "$value"
                return 0
            fi
        done
        die "$var='$value' is not an active storage with '$content' content and at least $min_gib GiB free: choose from ${names[*]}"
    fi
    if [ "$content" = rootdir ]; then
        for i in "${!names[@]}"; do
            if [ "${names[$i]}" = local-lvm ]; then default=local-lvm; break; fi
        done
        [ -n "$default" ] || default="$best"
    fi
    if [ "$INTERACTIVE" = 1 ]; then
        echo "Storages with '$content' content and at least $min_gib GiB free:"
        for i in "${!names[@]}"; do
            printf '  %d) %s (%s GiB free)\n' "$((i + 1))" "${names[$i]}" "$(( frees[i] / 1048576 ))"
        done
        while true; do
            read -r -p "Storage${default:+ [$default]}: " entry
            entry="${entry:-$default}"
            resolved=""
            for i in "${!names[@]}"; do
                if [ "$entry" = "$((i + 1))" ] || [ "$entry" = "${names[$i]}" ]; then
                    resolved="${names[$i]}"
                    break
                fi
            done
            if [ -n "$resolved" ]; then break; fi
            echo "'$entry' is not in the list: give a number or a name from the list"
        done
        value="$resolved"
    else
        value="$default"
        [ -n "$value" ] || die "$var is required: set it to one of ${names[*]}"
    fi
    printf -v "$var" '%s' "$value"
}

# Names every variable that is required without a terminal, in one message.
check_required() {
    local -a missing=()
    [ -n "$var_ctid" ] || missing+=("var_ctid: the container id")
    [ -n "$TATL_HOSTNAME" ] || missing+=("TATL_HOSTNAME: the public host name")
    [ -n "$TATL_NGINX_IP" ] || missing+=("TATL_NGINX_IP: the nginx IPv4 address")
    [ -z "$var_net" ] || [ "$var_net" = dhcp ] || [ -n "$var_gateway" ] \
        || missing+=("var_gateway: the gateway for the static address $var_net")
    [ -z "$TATL_GH_CLIENT_ID" ] || [ -n "$TATL_GH_CLIENT_SECRET" ] \
        || missing+=("TATL_GH_CLIENT_SECRET: required with TATL_GH_CLIENT_ID")
    [ "$var_backup" != yes ] || [ -n "$var_backup_storage" ] \
        || missing+=("var_backup_storage: required for var_backup=yes")
    if [ "${#missing[@]}" -gt 0 ]; then
        local joined
        joined="$(printf '%s; ' "${missing[@]}")"
        die "these variables are required without a terminal: ${joined%; }. Give them as VAR=value before the command, or run with a terminal"
    fi
}

# Checks every value that the environment set: a bad value stops the install with its reason.
check_values() {
    [ -z "$var_ctid" ] || check_valid var_ctid "$var_ctid" valid_ctid
    [ -z "$var_net" ] || check_valid var_net "$var_net" valid_net
    [ -z "$var_gateway" ] || check_valid var_gateway "$var_gateway" valid_ipv4
    [ -z "$TATL_HOSTNAME" ] || check_valid TATL_HOSTNAME "$TATL_HOSTNAME" valid_host
    [ -z "$TATL_NGINX_IP" ] || check_valid TATL_NGINX_IP "$TATL_NGINX_IP" valid_ipv4
    [ -z "$TATL_PORT" ] || check_valid TATL_PORT "$TATL_PORT" valid_port
    [ -z "$TATL_ALLOWED_USERS" ] || check_valid TATL_ALLOWED_USERS "$TATL_ALLOWED_USERS" valid_users
    if [ -n "$var_backup" ]; then
        case "$var_backup" in
            yes | no) ;;
            *) die "var_backup must be yes or no, not '$var_backup'" ;;
        esac
    fi
}

# Asks the questions the environment did not answer, and fills the defaults without a terminal.
guide_config() {
    msg "Configuration (an environment variable with the same name skips its question, but its value is checked)"
    if [ "$INTERACTIVE" = 0 ]; then
        check_required
    fi
    check_values
    # 1. Container id: the next free id is the default; an id in use (container or VM) is refused.
    if [ -z "$var_ctid" ] && [ "$INTERACTIVE" = 1 ]; then
        local nextid=""
        if [ "$DRY_RUN" = 0 ]; then
            nextid="$(pvesh get /cluster/nextid 2>/dev/null | head -n 1 | tr -cd '0-9')" || nextid=""
        fi
        prompt_valid var_ctid "Container id" "$nextid" valid_ctid
    fi
    # 2. Storage for the root disk.
    choose_storage var_storage rootdir "$var_disk"
    # 3. Network: dhcp or a static address, then the gateway for a static address.
    if [ -z "$var_net" ]; then
        if [ "$INTERACTIVE" = 1 ]; then
            prompt_valid var_net "Network (dhcp or an address such as 192.168.1.50/24)" dhcp valid_net
        else
            var_net=dhcp
        fi
    fi
    if [ "$var_net" != dhcp ] && [ -z "$var_gateway" ] && [ "$INTERACTIVE" = 1 ]; then
        prompt_valid var_gateway "Gateway for $var_net" "" valid_ipv4
    fi
    # 4. Public host name, proxy IP, app port.
    if [ -z "$TATL_HOSTNAME" ] && [ "$INTERACTIVE" = 1 ]; then
        prompt_valid TATL_HOSTNAME "Public host name (for example tatl.example.com)" "" valid_host
    fi
    if [ -z "$TATL_NGINX_IP" ] && [ "$INTERACTIVE" = 1 ]; then
        prompt_valid TATL_NGINX_IP "nginx IP address (the only source the firewall lets in)" "" valid_ipv4
    fi
    if [ -z "$TATL_PORT" ]; then
        if [ "$INTERACTIVE" = 1 ]; then
            prompt_valid TATL_PORT "App port" 8080 valid_port
        else
            TATL_PORT=8080
        fi
    fi
    # 5. GitHub login: first the callback URL to enter at GitHub.
    if [ -z "$TATL_GH_CLIENT_ID" ] && [ "$INTERACTIVE" = 1 ]; then
        echo "The GitHub OAuth app needs this callback URL: https://$TATL_HOSTNAME/signin-github"
        prompt_valid TATL_GH_CLIENT_ID "GitHub client id (empty: no GitHub login)" "" valid_optional
    fi
    if [ -n "$TATL_GH_CLIENT_ID" ] && [ -z "$TATL_GH_CLIENT_SECRET" ] && [ "$INTERACTIVE" = 1 ]; then
        prompt_valid TATL_GH_CLIENT_SECRET "GitHub client secret" "" valid_secret secret
    fi
    # 6. Allowed users: github:<numeric id>, comma-separated.
    if [ -z "$TATL_ALLOWED_USERS" ] && [ "$INTERACTIVE" = 1 ]; then
        echo "Allowed users are immutable GitHub ids: github:<numeric id>, comma-separated."
        echo "Find the numeric id of a user at https://api.github.com/users/<name> (the \"id\" field)."
        prompt_valid TATL_ALLOWED_USERS "Allowed users" "" valid_users
    fi
    if [ -z "$TATL_ALLOWED_USERS" ]; then
        echo "warning: the allow-list is empty: nobody can log in" >&2
    fi
    # 7. Backup job: default no. When yes, the storage comes from the backup storages, without a default.
    # A bad answer is asked again with the reason, so the earlier answers are kept.
    local answer="$var_backup" a
    if [ -z "$answer" ]; then
        if [ "$INTERACTIVE" = 1 ]; then
            while true; do
                read -r -p "Create a daily vzdump backup job ($var_backup_schedule)? [y/N]: " answer
                answer="${answer:-no}"
                a="$(printf '%s' "$answer" | tr '[:upper:]' '[:lower:]')"
                case "$a" in
                    y | yes | n | no) break ;;
                    *) echo "'$answer' is not yes or no: answer y or n, Enter takes the default no" ;;
                esac
            done
        else
            answer=no
        fi
    fi
    a="$(printf '%s' "$answer" | tr '[:upper:]' '[:lower:]')"
    case "$a" in
        y | yes)
            BACKUP_JOB=1
            # A list without a backup storage would stop the guided install and lose every answer:
            # print the reason and go on without the job.
            if ! choose_storage var_backup_storage backup 0 soft; then
                echo "warning: the install goes on without a backup job: add one later in Datacenter > Backup" >&2
                BACKUP_JOB=0
            fi
            ;;
        n | no) BACKUP_JOB=0 ;;
        *) die "var_backup must be yes or no, not '$answer'" ;;
    esac
    # Telemetry is not a question: var_otel_endpoint still sets it.
    TATL_OTLP_ENDPOINT="${TATL_OTLP_ENDPOINT:-$var_otel_endpoint}"
    write_answers
}

# Writes the config to an answers file (0600) for tatl-install.sh.
write_answers() {
    local var
    (
        umask 077
        for var in TATL_HOSTNAME TATL_NGINX_IP TATL_PORT TATL_ALLOWED_USERS TATL_GH_CLIENT_ID TATL_GH_CLIENT_SECRET TATL_OTLP_ENDPOINT TATL_OTLP_HEADERS TATL_CLAUDE_VERSION; do
            printf "%s=%q\n" "$var" "${!var:-}"
        done > "$WORK/answers"
    )
}

# Shows what will change, without secrets, and says that nothing else changes.
summary() {
    local release backup users
    if [ -n "$TAG" ]; then
        release="$TAG, downloaded from GitHub"
    else
        release="local tarball $(basename "$TARBALL")"
    fi
    if [ "$BACKUP_JOB" = 1 ]; then
        backup="daily at $var_backup_schedule to storage $var_backup_storage"
    else
        backup=no
    fi
    users="${TATL_ALLOWED_USERS:-empty: nobody can log in}"
    msg "Summary: only this container changes; no other guest or host setting changes"
    echo "  release:       $release"
    echo "  container id:  $CTID"
    echo "  name:          $var_hostname"
    echo "  CPU:           $var_cpu cores"
    echo "  RAM:           $var_ram MB (swap $var_swap MB)"
    echo "  disk:          $var_disk GB on $var_storage"
    echo "  network:       bridge $var_bridge, $var_net${var_gateway:+, gateway $var_gateway}"
    echo "  host name:     $TATL_HOSTNAME"
    echo "  proxy IP:      $TATL_NGINX_IP (app port $TATL_PORT)"
    echo "  allowed users: $users"
    echo "  backup:        $backup"
    echo "  No secret is shown."
}

# confirm [what-to-run-again]: --yes, or y on the terminal. Anything else ends without a change.
confirm() {
    if [ "$YES" = 1 ]; then return 0; fi
    local answer
    read -r -p "Continue? [y/N]: " answer
    case "$(printf '%s' "$answer" | tr '[:upper:]' '[:lower:]')" in
        y | yes) return 0 ;;
    esac
    echo "Nothing changed. Run the script again to ${1:-install}."
    exit 0
}

# The newest Alpine $var_version template: already on the storage, else downloaded with pveam.
select_template() {
    if [ "$DRY_RUN" = 1 ]; then
        pve pveam update
        pve pveam available --section system
        TEMPLATE="alpine-$var_version-default_<date>_$TEMPLATE_ARCH.tar.xz"
        pve pveam download "$var_template_storage" "$TEMPLATE"
        return
    fi
    # Only names of this architecture in all three lookups: 'pveam available' lists amd64 and arm64 templates,
    # so the last line is not always one that runs on this machine.
    TEMPLATE="$(pveam list "$var_template_storage" | grep -oE "alpine-$var_version-default_[^ ]+" | grep -E "_${TEMPLATE_ARCH}\.tar\.xz$" | sort -V | tail -n 1 || true)"
    if [ -z "$TEMPLATE" ]; then
        pveam update >/dev/null
        TEMPLATE="$(pveam available --section system | awk '{print $2}' | grep -E "^alpine-$var_version-.*_${TEMPLATE_ARCH}\.tar\.xz$" | sort -V | tail -n 1 || true)"
        if [ -z "$TEMPLATE" ]; then
            TEMPLATE="$(pveam available --section system | awk '{print $2}' | grep -E "^alpine-.*_${TEMPLATE_ARCH}\.tar\.xz$" | sort -V | tail -n 1 || true)"
            [ -n "$TEMPLATE" ] || die "no Alpine template available"
            echo "warning: no Alpine $var_version template, using $TEMPLATE" >&2
        fi
        msg "Downloading template $TEMPLATE"
        pveam download "$var_template_storage" "$TEMPLATE"
    fi
}

build_container() {
    local net="name=eth0,bridge=$var_bridge,ip=$var_net" i
    if [ -n "$var_gateway" ]; then net="$net,gw=$var_gateway"; fi
    msg "Creating LXC $CTID ($var_cpu CPU, $var_ram MB RAM, $var_disk GB disk, unprivileged=$var_unprivileged, no nesting)"
    pve pct create "$CTID" "$var_template_storage:vztmpl/$TEMPLATE" \
        --hostname "$var_hostname" --cores "$var_cpu" --memory "$var_ram" --swap "$var_swap" \
        --rootfs "$var_storage:$var_disk" --net0 "$net" --unprivileged "$var_unprivileged" --features nesting=0 \
        --ostype alpine --onboot 1 --timezone host --tags "$var_tags" \
        || die "cannot create LXC $CTID (see above). Look with 'pct config $CTID'; if it shows the half-made container of this run, remove it with 'pct destroy $CTID'"
    pve pct start "$CTID" \
        || die "cannot start LXC $CTID (see above). Look with 'pct start $CTID --debug', or remove it with 'pct destroy $CTID'"
    msg "Waiting for the network"
    for i in $(seq 1 30); do
        if pct_exec "$CTID" sh -c 'nslookup dl-cdn.alpinelinux.org >/dev/null 2>&1'; then break; fi
        [ "$i" = 30 ] && die "LXC $CTID has no network: look inside with 'pct enter $CTID', or remove it with 'pct stop $CTID && pct destroy $CTID'"
        sleep 2
    done
}

# Pushes the tarball, its .sha256 and, when the release has one, its .sigstore.json (since v0.2.3) into a folder
# in the container. A failed push sets the return value: the update path stops on it and removes the folder.
push_tarball() {
    local dir="$1" file rc=0
    for file in "$TARBALL" "$TARBALL.sha256"; do
        pve pct push "$CTID" "$file" "$dir/$(basename "$file")" --perms 0600 || rc=1
    done
    if [ -f "$TARBALL.sigstore.json" ]; then
        pve pct push "$CTID" "$TARBALL.sigstore.json" "$dir/$(basename "$TARBALL.sigstore.json")" --perms 0600 || rc=1
    fi
    return "$rc"
}

# File names go to sh as arguments, never into the command text.
install_in_container() {
    local dir=/root/tatl-setup skip="$SKIP_PROVENANCE"
    # The install script knows --skip-provenance only since the build provenance check: an older script
    # has no check to skip and would refuse the flag, so it runs without it.
    if [ "$SKIP_PROVENANCE" = 1 ] && ! grep -q -- '--skip-provenance' "$WORK/tatl-install.sh"; then
        skip=0
    fi
    pct_exec "$CTID" mkdir -p -m 0700 "$dir"
    pve pct push "$CTID" "$WORK/tatl.sh" "$dir/tatl.sh" --perms 0700
    pve pct push "$CTID" "$WORK/tatl-install.sh" "$dir/tatl-install.sh" --perms 0700
    pve pct push "$CTID" "$WORK/answers" "$dir/answers" --perms 0600
    push_tarball "$dir"
    # shellcheck disable=SC2016 # $1, $2, $3 and $? expand in the container's sh
    if ! pct_exec "$CTID" sh -c 'dir="$1"; tgz="$2"; skip="$3"; apk add -q --no-cache bash && if [ "$skip" = 1 ]; then bash "$dir/tatl-install.sh" --answers "$dir/answers" --from "$dir/$tgz" --skip-provenance; else bash "$dir/tatl-install.sh" --answers "$dir/answers" --from "$dir/$tgz"; fi; rc=$?; rm -rf "$dir"; exit $rc' \
        sh "$dir" "$(basename "$TARBALL")" "$skip"; then
        die "the install in LXC $CTID failed (see above). Look inside with 'pct enter $CTID', or remove it with 'pct stop $CTID && pct destroy $CTID'"
    fi
    pct_exec "$CTID" /usr/local/bin/tatl-status
}

# --- The update ---
# The containers of pct list, one per line: "<ctid> <state> <name>". The header names the VMID and Status
# columns, because the Lock column is empty for most containers and the name is the last field.
pct_rows() {
    pct list 2>/dev/null | awk '
        NR == 1 {
            for (i = 1; i <= NF; i++) {
                if ($i == "VMID") v = i
                else if ($i == "Status") s = i
            }
            if (!v || !s) { print "pct list has no VMID and Status columns" > "/dev/stderr"; exit 1 }
            next
        }
        { print $v, $s, $NF }
    '
}

# True when the container carries the tag tatl. Every container of this script must have it, so the fixed
# tag is the match, not $var_tags. Proxmox prints the tags of a container separated by commas or
# semicolons (for example 'tags: prod;tatl'): split on both, and on spaces.
has_tatl_tag() {
    pct config "$1" 2>/dev/null | awk -F': ' '$1 == "tags" { print $2 }' | tr ',; ' '\n' | grep -qxF tatl
}

# True when the container holds Tatl: /opt/tatl/current is a link to a release. pct_exec reads /dev/null:
# inside the while-read loop of find_tatl the exec would otherwise read the rows that are left and miss the
# next container.
is_tatl() {
    if [ "$DRY_RUN" = 1 ]; then
        pct_exec "$1" test -L /opt/tatl/current
    else
        pct_exec "$1" test -L /opt/tatl/current >/dev/null
    fi
}

# The release a container runs: the VERSION file of /opt/tatl/current.
container_release() {
    local out
    out="$(pct_exec "$1" cat /opt/tatl/current/VERSION)" || out=""
    # The last line: pct_exec merges the warnings of pct, which come first, into the output.
    printf '%s\n' "${out:-unknown}" | tail -n 1
}

# Prints "<ctid> <hostname> <release>" for every running container with the tag tatl that holds Tatl.
find_tatl() {
    local ctid state name
    while read -r ctid state name; do
        [ -n "$ctid" ] || continue
        [ "$state" = running ] || continue
        has_tatl_tag "$ctid" || continue
        is_tatl "$ctid" || continue
        printf '%s %s %s\n' "$ctid" "$name" "$(container_release "$ctid")"
    done < <(pct_rows)
}

# Finds the containers that run Tatl and, on a terminal, offers to update one (the default), to install a new
# one or to cancel; a bad answer is asked again with the reason. A stopped container with the tag is named,
# with the command that starts it. When the owner picks update it sets UPDATE_CTID; the install flow goes on
# otherwise. Without a terminal --update <ctid> stays required for an update (start checks).
offer_existing() {
    local ctid state name line choice which
    local -a ids=() names=() releases=()
    # A stopped container with the tag is named, with the command that starts it.
    while read -r ctid state name; do
        [ -n "$ctid" ] || continue
        if [ "$state" = running ]; then continue; fi
        has_tatl_tag "$ctid" || continue
        echo "LXC $ctid ($name) is $state and tagged tatl: start it with 'pct start $ctid' to update it"
    done < <(pct_rows)
    while read -r ctid name line; do
        [ -n "$ctid" ] || continue
        ids+=("$ctid"); names+=("$name"); releases+=("$line")
    done < <(find_tatl)
    [ "${#ids[@]}" -gt 0 ] || return 0
    echo ""
    echo "Containers that run $APP:"
    for which in "${!ids[@]}"; do
        printf '  %d) %s  %s  release %s\n' "$((which + 1))" "${ids[$which]}" "${names[$which]}" "${releases[$which]}"
    done
    while true; do
        read -r -p "What now? [1] update, [2] new install, [3] cancel: " choice
        choice="${choice:-1}"
        case "$choice" in
            1) break ;;
            2) echo "Installing a new container: the questions go on."; return 0 ;;
            3) echo "Nothing changed."; exit 0 ;;
            *) echo "'$choice' is not 1, 2 or 3: answer 1, 2 or 3, Enter takes the default 1" ;;
        esac
    done
    if [ "${#ids[@]}" -gt 1 ]; then
        while true; do
            read -r -p "Update which container? [1]: " which
            which="${which:-1}"
            case "$which" in
                *[!0-9]*) echo "'$which' is not a number from 1 to ${#ids[@]}"; continue ;;
            esac
            [ "$which" -ge 1 ] && [ "$which" -le "${#ids[@]}" ] && break
            echo "'$which' is not a number from 1 to ${#ids[@]}"
        done
    else
        which=1
    fi
    UPDATE_CTID="${ids[$((which - 1))]}"
}

# The version of the release an update installs: the tag of a download, the VERSION file of a tarball.
new_release_version() {
    if [ -n "$TAG" ]; then
        printf '%s' "${TAG#v}"
    else
        tar -xzf "$TARBALL" -O VERSION 2>/dev/null || die "$TARBALL has no VERSION file"
    fi
}

# The guidance of a release step that did not end healthy: the failed-release path and an interrupt during
# the release step both call it. The snapshot stays: the release command switches back by itself when the
# new release is not healthy, so check the state first and roll back only when the container is still
# broken. A rollback removes everything recorded after the snapshot.
release_guidance() {
    local what="$1"
    echo "warning: $what: the snapshot $UPDATE_SNAPSHOT stays" >&2
    echo "warning: the release command checks the checksum, the version and the provenance before" >&2
    echo "warning: it changes anything, and it switches back by itself when the new release is not" >&2
    echo "warning: healthy: check the state first with" >&2
    echo "    pct exec $CTID -- /usr/local/bin/tatl-status" >&2
    echo "warning: roll back only when the container is still broken: rolling back removes" >&2
    echo "warning: everything recorded after the snapshot. Go back with:" >&2
    echo "    pct rollback $CTID $UPDATE_SNAPSHOT && pct start $CTID" >&2
}

# One quiet wait inside the container: the wait-quiet command of the pushed copy of the new tatl.sh, so a
# container with an older install has it too. safe_update refuses a target release without the command
# before it writes anything. The exit codes: 0 quiet; 1 is the real not-quiet result with the list; any
# other code means the quiet command itself failed, which is not a busy container.
wait_quiet() {
    pct_exec "$CTID" bash /root/tatl-update/tatl.sh wait-quiet "$1"
}

# One quiet wait that stops the update on its failure: exit 1 is the real not-quiet result (the list above
# the message), any other code is the quiet command itself failing.
quiet_wait_or_abort() {
    local seconds="$1" why="$2" rc=0
    wait_quiet "$seconds" || rc=$?
    case "$rc" in
        0) return 0 ;;
        1) abort_update "$why" ;;
        *) abort_update "the quiet check failed in LXC $CTID (exit $rc): no update" ;;
    esac
}

# The directory with the pushed update files in the container: it is set from the push until the release step
# starts, because the release step removes the directory itself. Every exit before it must leave nothing
# behind, because an update that stops before the release changes nothing in the container.
UPDATE_PUSHED=""
# The snapshot of the container: it is set before pct snapshot runs and cleared when the snapshot fails or
# is deleted, so on_signal knows whether a snapshot exists.
UPDATE_SNAPSHOT=""

remove_pushed_update() {
    [ -n "$UPDATE_PUSHED" ] || return 0
    pct_exec "$CTID" rm -rf "$UPDATE_PUSHED" || true
    UPDATE_PUSHED=""
}

# Stops the update before the release step and removes the pushed files from the container.
abort_update() {
    remove_pushed_update
    die "$1"
}

# On INT or TERM: before the release step the pushed files go and nothing was updated, with the snapshot
# name and the delsnapshot command when the signal lands after the snapshot. During the release step the
# container command owns the directory: the snapshot stays and gets the guidance of the failed-release
# path.
on_signal() {
    trap - INT TERM
    if [ -n "$UPDATE_PUSHED" ]; then
        remove_pushed_update
        if [ -n "$UPDATE_SNAPSHOT" ]; then
            echo "interrupted by SIG$1: the pushed update files are removed, no update" >&2
            echo "interrupted by SIG$1: the snapshot $UPDATE_SNAPSHOT is not needed, delete it with:" >&2
            echo "    pct delsnapshot $CTID $UPDATE_SNAPSHOT" >&2
            exit 1
        fi
        die "interrupted by SIG$1: the pushed update files are removed, no update"
    fi
    if [ -n "$UPDATE_SNAPSHOT" ]; then
        echo "interrupted by SIG$1 during the release step" >&2
        release_guidance "the update was interrupted by SIG$1 during the release step"
        exit 1
    fi
    die "interrupted by SIG$1 during the release step: check the state with 'pct exec $CTID -- /usr/local/bin/tatl-status'"
}

# The one update path, and the only caller of the release command:
#   1. wait up to 500 s until no recording, pipeline job or side request runs;
#   2. run tatl-backup, then check again that it is quiet;
#   3. snapshot tatl_<yyyymmddHHMMSS>; a storage that cannot do it only gets a warning, the backup exists;
#   4. run the release of the new tatl.sh; it switches back when the new release is not healthy;
#   5. healthy: delete the snapshot and print the release and tatl-rollback; failed: keep the snapshot, say
#      that the release failed and can fail before it changes anything, print the tatl-status check, and print
#      the pct rollback command for a container that is still broken, with its warning about the data.
safe_update() {
    local new="$1" dir=/root/tatl-update snap="" stamp
    # A target release whose tatl.sh has no wait-quiet command cannot be waited for: stop before
    # anything is written in the container.
    grep -Eq '^[[:space:]]*wait-quiet\)' "$WORK/tatl.sh" \
        || die "release $new is too old for this update: it has no wait-quiet command. Use a newer release"
    # INT and TERM remove the pushed files until the release step starts (on_signal). The flag is set
    # before the mkdir: an interrupt during the mkdir is no release step, because no release started.
    trap 'on_signal INT' INT
    trap 'on_signal TERM' TERM
    UPDATE_PUSHED="$dir"
    pct_exec "$CTID" mkdir -p -m 0700 "$dir" || abort_update "cannot create $dir in LXC $CTID: no update"
    push_tarball "$dir" || abort_update "the push of the release into LXC $CTID failed: no update"
    pve pct push "$CTID" "$WORK/tatl.sh" "$dir/tatl.sh" --perms 0700 || abort_update "the push of the new tatl.sh into LXC $CTID failed: no update"
    msg "Waiting until $APP is quiet (up to 500 s)"
    quiet_wait_or_abort 500 "$APP is not quiet after 500 s: no update (the list above)"
    msg "Backing up"
    pct_exec "$CTID" /usr/local/bin/tatl-backup || abort_update "tatl-backup failed: no update"
    quiet_wait_or_abort 0 "Work started during the backup: no update (the list above)"
    stamp="$(date +%Y%m%d%H%M%S)"
    snap="tatl_$stamp"
    UPDATE_SNAPSHOT="$snap"
    if ! pve pct snapshot "$CTID" "$snap" </dev/null; then
        echo "warning: the storage cannot make the snapshot $snap: the update goes on, the database backup exists" >&2
        snap=""
        UPDATE_SNAPSHOT=""
    fi
    msg "Updating to release $new"
    # The release command removes the directory itself: from here on the container owns it, and a signal
    # must not remove files the release still reads.
    UPDATE_PUSHED=""
    # shellcheck disable=SC2016 # $1, $2, $3 and $? expand in the container's sh
    if ! pct_exec "$CTID" sh -c 'dir="$1"; tgz="$2"; skip="$3"; if [ "$skip" = 1 ]; then bash "$dir/tatl.sh" release "$dir/$tgz" --skip-provenance; else bash "$dir/tatl.sh" release "$dir/$tgz"; fi; rc=$?; rm -rf "$dir"; exit $rc' sh "$dir" "$(basename "$TARBALL")" "$SKIP_PROVENANCE"; then
        if [ -n "$UPDATE_SNAPSHOT" ]; then
            release_guidance "the release $new failed"
        fi
        die "update to $new failed. Logs: pct exec $CTID -- /usr/local/bin/tatl-status, /var/log/tatl/web.log"
    fi
    trap - INT TERM
    if [ -n "$UPDATE_SNAPSHOT" ]; then
        pve pct delsnapshot "$CTID" "$UPDATE_SNAPSHOT" </dev/null \
            || echo "warning: the snapshot $UPDATE_SNAPSHOT stays: delete it with 'pct delsnapshot $CTID $UPDATE_SNAPSHOT'" >&2
    fi
    UPDATE_SNAPSHOT=""
    msg "$APP $new is running in LXC $CTID"
    echo "    Go back to the previous release with: pct exec $CTID -- /usr/local/bin/tatl-rollback"
}

# The update after the release is chosen: refuse a container without Tatl, say so and exit 0 when the release
# is already current, show the old and the new release, ask (a terminal only) and run the safe update.
update_flow() {
    local old new
    msg "Updating $APP in LXC $CTID"
    is_tatl "$CTID" || die "LXC $CTID does not hold $APP: /opt/tatl/current is not a link. Nothing changed."
    old="$(container_release "$CTID")"
    new="$(new_release_version)"
    if [ "$DRY_RUN" = 0 ] && [ "$new" = "$old" ]; then
        msg "Tatl $new is already the current release in LXC $CTID"
        return 0
    fi
    echo "  release: ${old} -> ${new}"
    if [ "$INTERACTIVE" = 1 ]; then
        confirm "update"
    fi
    safe_update "$new"
}

# A Proxmox backup job for the container. The backups hold secrets: keep them on trusted storage.
backup_job() {
    if [ "$BACKUP_JOB" = 0 ]; then
        echo "No backup job. Create one later in Datacenter > Backup."
        return
    fi
    pve pvesh create /cluster/backup --vmid "$CTID" --schedule "$var_backup_schedule" --storage "$var_backup_storage" \
        --mode snapshot --compress zstd --prune-backups "keep-daily=7,keep-weekly=4" --enabled 1 --comment "$APP LXC $CTID"
}

start() {
    local state
    parse_args "$@"
    detect_arch
    if [ "$DRY_RUN" = 0 ]; then
        command -v pct >/dev/null || die "run this on a Proxmox VE host"
        command -v pvesm >/dev/null || die "run this on a Proxmox VE host: pvesm is missing"
        [ "$(id -u)" = 0 ] || die "run as root"
    fi
    if [ -z "$UPDATE_CTID" ] && [ "$YES" = 0 ] && [ ! -t 0 ]; then
        die "no terminal: give --yes and set the required variables (see --help), or run with a terminal"
    fi
    if [ "$YES" = 1 ] || [ ! -t 0 ]; then INTERACTIVE=0; else INTERACTIVE=1; fi
    if [ -n "$UPDATE_CTID" ]; then
        CTID="$UPDATE_CTID"
        # pct exec fails the same way for a stopped container and for a wrong id, and 'does not hold Tatl'
        # would mislead for both: read the state first. --dry-run prints the commands and goes on.
        if [ "$DRY_RUN" = 0 ]; then
            state="$(pct status "$CTID" 2>/dev/null | awk '{print $2}')" || state=""
            case "$state" in
                stopped) die "LXC $CTID is stopped: start it with 'pct start $CTID' and run the update again. Nothing changed." ;;
                running) ;;
                *) die "LXC $CTID does not exist: check the id with 'pct list'. Nothing changed." ;;
            esac
        fi
        # Refuse a container without Tatl before anything is written in it, and before the download.
        is_tatl "$CTID" || die "LXC $CTID does not hold $APP: /opt/tatl/current is not a link. Nothing changed."
    elif [ "$INTERACTIVE" = 1 ] && [ "$DRY_RUN" = 0 ]; then
        # A terminal without --update: offer to update a running Tatl container, or install a new one.
        offer_existing
        if [ -n "$UPDATE_CTID" ]; then CTID="$UPDATE_CTID"; fi
    fi
    if [ -n "$TARBALL" ]; then
        check_tarball
    else
        get_release
    fi
    get_scripts
    if [ -n "$UPDATE_CTID" ]; then
        update_flow
        return
    fi
    guide_config
    CTID="$var_ctid"
    summary
    confirm
    select_template
    build_container
    msg "Installing $APP in LXC $CTID"
    install_in_container
    backup_job
    msg "$APP is installed in LXC $CTID."
    echo "    Shell: pct enter $CTID. Status: pct exec $CTID -- /usr/local/bin/tatl-status"
    if [ "$var_net" = dhcp ]; then
        echo "    Container address: dhcp; find it with 'pct exec $CTID -- ip -4 -o addr show eth0'"
        echo "    Proxy target: nginx on $TATL_NGINX_IP must proxy to the container address, port $TATL_PORT"
    else
        echo "    Container address: ${var_net%%/*}:$TATL_PORT"
        echo "    Proxy target: nginx on $TATL_NGINX_IP must proxy to ${var_net%%/*}:$TATL_PORT"
    fi
    echo "    GitHub callback URL: https://$TATL_HOSTNAME/signin-github"
    echo "    Steps that are left:"
    echo "      1. Point nginx at the container address (see deploy/proxmox/README.md)."
    echo "      2. Sign in to $APP, then save the Speech endpoint and key in Settings."
    echo "      3. Run 'claude setup-token' where you are logged in to Claude, and save the token in Settings."
    if [ "$BACKUP_JOB" = 0 ]; then
        echo "      4. Add a backup job later in Datacenter > Backup, or with:"
        echo "         pvesh create /cluster/backup --vmid $CTID --schedule $var_backup_schedule --storage <storage> --mode snapshot --compress zstd --prune-backups keep-daily=7,keep-weekly=4 --enabled 1"
    fi
}

start "$@"
