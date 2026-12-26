#!/usr/bin/env bash
# Tatl: Proxmox VE host script. Creates an unprivileged Alpine LXC and installs Tatl in it from a GitHub release.
# Run on the Proxmox host as root. It installs Tatl and never changes a container that exists: update Tatl
# inside its container with the command update.
#
#   tatl.sh [--tarball <file> | --version <tag>] [--dry-run] [--yes]         create the container and install
#   tatl.sh --update <ctid>                                                   change nothing, say how to update
#
# On a terminal the script first looks for containers with the tag tatl: the running ones that hold Tatl and the
# stopped ones. It names them, says how to update, and asks: cancel (the default) or install a second Tatl.
#
# With a terminal the install is guided: it asks four questions (container id, storage, network with the gateway
# of a static address, backup job), Enter takes the default, a bad answer is asked again with the reason, and it
# shows a summary and asks "Continue? [y/N]" before it changes anything. An environment variable with the same
# name skips its question, but its value is checked too. Without a terminal the script needs --yes and var_ctid,
# else it stops and names what is missing.
#
# The rest is set up in the browser: the install ends with a link for the home network, valid for 24 hours. With
# TATL_HOSTNAME, TATL_NGINX_IP, TATL_GH_CLIENT_ID, TATL_GH_CLIENT_SECRET and TATL_ALLOWED_USERS the install needs
# no browser. Some of the five without the others stop the script. TATL_PORT (default 8080) works in both.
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

# All of them: an install without a browser. None of them: setup in the browser.
SETUP_VARS=(TATL_HOSTNAME TATL_NGINX_IP TATL_GH_CLIENT_ID TATL_GH_CLIENT_SECRET TATL_ALLOWED_USERS)

BROWSER_SETUP=0
SETUP_LINK=""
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
    echo "With a terminal it asks the questions and shows a summary before it changes anything."
    echo "It only installs. Update Tatl inside its container with the command update."
    echo "The install ends with a link to set up Tatl in the browser. To install without a browser, give all of:"
    echo "    ${SETUP_VARS[*]}"
    echo "--update <ctid> changes nothing and says how to update."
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
# Every valid_* function prints the reason and returns 1 when the value is not valid.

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
    [[ "$1" =~ ^github:[0-9]+(,github:[0-9]+)*$ ]] \
        || { echo "'$1' is not a user list: give github:<numeric id>, comma-separated, for example github:12345678"; return 1; }
    return 0
}

# check_valid NAME VALUE VALIDATOR: dies with the reason of the validator.
check_valid() {
    local reason
    reason="$("$3" "$2")" || die "$1: $reason"
}

# prompt_valid VAR "question" [default] validator: asks on the terminal until the validator passes; Enter
# takes the default. An environment value never comes here: it is checked before.
prompt_valid() {
    local var="$1" question="$2" default="${3:-}" validator="$4" value
    while true; do
        read -r -p "$question${default:+ [$default]}: " value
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

# The values of an install without a browser: all of them, or none. Sets BROWSER_SETUP.
check_setup_values() {
    local var
    local -a given=() missing=()
    for var in "${SETUP_VARS[@]}"; do
        if [ -n "${!var}" ]; then given+=("$var"); else missing+=("$var"); fi
    done
    if [ "${#given[@]}" = 0 ]; then
        BROWSER_SETUP=1
        return 0
    fi
    BROWSER_SETUP=0
    [ "${#missing[@]}" = 0 ] \
        || die "missing: ${missing[*]}. Given: ${given[*]}. Give all of them to install without a browser, or none of them to set Tatl up in the browser"
}

# A browser install needs a release with the setup page and an install script that knows it. An older install
# script would ask its questions in the container, where no terminal is, and fail after the container is made.
check_browser_release() {
    [ "$BROWSER_SETUP" = 1 ] || return 0
    if tar -tzf "$TARBALL" app/web/setup.html >/dev/null 2>&1 && grep -q Setup__Enabled "$WORK/tatl-install.sh"; then
        return 0
    fi
    die "the release ${TAG:-$(basename "$TARBALL")} cannot be set up in the browser. Nothing changed. Give a newer release, or give ${SETUP_VARS[*]}"
}

# Names every variable that is required without a terminal, in one message.
check_required() {
    local -a missing=()
    [ -n "$var_ctid" ] || missing+=("var_ctid: the container id")
    [ -z "$var_net" ] || [ "$var_net" = dhcp ] || [ -n "$var_gateway" ] \
        || missing+=("var_gateway: the gateway for the static address $var_net")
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

# Asks the four questions that the environment did not answer, and fills the defaults without a terminal.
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
    TATL_PORT="${TATL_PORT:-8080}"
    # 4. Backup job: default no. When yes, the storage comes from the backup storages, without a default.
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
    local release backup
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
    msg "Summary: only this container changes; no other guest or host setting changes"
    echo "  release:       $release"
    echo "  container id:  $CTID"
    echo "  name:          $var_hostname"
    echo "  CPU:           $var_cpu cores"
    echo "  RAM:           $var_ram MB (swap $var_swap MB)"
    echo "  disk:          $var_disk GB on $var_storage"
    echo "  network:       bridge $var_bridge, $var_net${var_gateway:+, gateway $var_gateway}"
    if [ "$BROWSER_SETUP" = 1 ]; then
        echo "  app port:      $TATL_PORT"
        echo "  setup:         in the browser, after the install"
    else
        echo "  host name:     $TATL_HOSTNAME"
        echo "  proxy IP:      $TATL_NGINX_IP (app port $TATL_PORT)"
        echo "  allowed users: $TATL_ALLOWED_USERS"
    fi
    echo "  backup:        $backup"
    echo "  No secret is shown."
}

# --yes, or y on the terminal. Anything else ends without a change.
confirm() {
    if [ "$YES" = 1 ]; then return 0; fi
    local answer
    read -r -p "Continue? [y/N]: " answer
    case "$(printf '%s' "$answer" | tr '[:upper:]' '[:lower:]')" in
        y | yes) return 0 ;;
    esac
    echo "Nothing changed. Run the script again to install."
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
# in the container.
push_tarball() {
    local dir="$1" file
    for file in "$TARBALL" "$TARBALL.sha256"; do
        pve pct push "$CTID" "$file" "$dir/$(basename "$file")" --perms 0600
    done
    if [ -f "$TARBALL.sigstore.json" ]; then
        pve pct push "$CTID" "$TARBALL.sigstore.json" "$dir/$(basename "$TARBALL.sigstore.json")" --perms 0600
    fi
}

# File names go to sh as arguments, never into the command text.
install_in_container() {
    local dir=/root/tatl-setup skip="$SKIP_PROVENANCE" log="$WORK/install.log"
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
        sh "$dir" "$(basename "$TARBALL")" "$skip" | tee "$log"; then
        # The installer ends with this error when only the link is missing: finish_browser_setup asks again.
        grep -qF "Tatl is installed, but there is no setup link" "$log" || die "the install in LXC $CTID failed (see above). Look inside with 'pct enter $CTID', or remove it with 'pct stop $CTID && pct destroy $CTID'"
    fi
    SETUP_LINK="$(setup_link "$log")"
    pct_exec "$CTID" /usr/local/bin/tatl-status
}

# --- The end of a browser install ---
# The last setup link in the output of tatl-setup, or nothing.
setup_link() {
    sed -n 's/^[[:space:]]*\(http:\/\/[0-9.]*:[0-9]*\/setup#key=[^[:space:]]*\)[[:space:]]*$/\1/p' "$1" | tail -n 1
}

# Waits until the container has an IPv4 address, at most 60 seconds, also when pct exec does not answer.
wait_for_address() {
    local end=$((SECONDS + 60)) i left
    for i in $(seq 1 30); do
        left=$((end - SECONDS))
        [ "$left" -gt 0 ] || break
        if timeout "$left" pct exec "$CTID" -- ip -4 -o addr show scope global </dev/null 2>/dev/null | grep -q ' inet '; then
            return 0
        fi
        [ "$i" = 30 ] || sleep 2
    done
    return 1
}

# The link is the end of the output. The installer printed it when the container had an address then; else wait
# for the address and ask tatl-setup for a link. The key never goes into an argument.
finish_browser_setup() {
    local again="pct exec $CTID -- /usr/local/bin/tatl-setup" log="$WORK/setup.log"
    if [ "$DRY_RUN" = 1 ]; then
        echo "A real run ends with the setup link."
        return 0
    fi
    if [ -z "$SETUP_LINK" ]; then
        msg "Waiting for the address of the container"
        wait_for_address \
            || die "$APP is installed in LXC $CTID, but it has no IPv4 address after 60 seconds, so there is no setup link. Check its network, then run: $again"
        pct_exec "$CTID" /usr/local/bin/tatl-setup >"$log" \
            || { cat "$log" >&2; die "$APP is installed in LXC $CTID, but there is no setup link (see above). Run: $again"; }
        SETUP_LINK="$(setup_link "$log")"
        [ -n "$SETUP_LINK" ] \
            || { cat "$log" >&2; die "$APP is installed in LXC $CTID, but tatl-setup gave no link (see above). Run: $again"; }
    fi
    echo
    echo "Open this on your home network to finish (the link works for 24 hours):"
    echo
    echo "    $SETUP_LINK"
    echo
}

# --- The containers that exist ---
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
    pct_exec "$1" test -L /opt/tatl/current >/dev/null
}

# The release a container runs: the VERSION file of /opt/tatl/current.
container_release() {
    local out
    out="$(pct_exec "$1" cat /opt/tatl/current/VERSION)" || out=""
    # The last line: pct_exec merges the warnings of pct, which come first, into the output.
    printf '%s\n' "${out:-unknown}" | tail -n 1
}

# How to update the Tatl of a container. The second line is for a container of a release without update.
update_help() {
    echo "Update Tatl inside its container:  pct enter $1   then type: update"
    echo "Command not found? Paste this once in the container: bash -c \"\$(curl -fsSL https://raw.githubusercontent.com/$TATL_REPO/main/deploy/proxmox/install/tatl.sh)\" tatl-update"
}

# Names the containers that hold Tatl, says how to update them, and asks: cancel (the default, also at the end
# of the input) or install a second Tatl. A stopped container with the tag cannot be read, so it counts as one
# and is named with the command that starts it. No such container: the install goes on without a question.
offer_existing() {
    local ctid state name choice
    local -a ids=() lines=()
    while read -r ctid state name; do
        [ -n "$ctid" ] || continue
        has_tatl_tag "$ctid" || continue
        if [ "$state" = running ]; then
            is_tatl "$ctid" || continue
            lines+=("  $ctid  $name  release $(container_release "$ctid")")
        else
            lines+=("  $ctid  $name  release unknown, the container is $state: first start it with 'pct start $ctid'")
        fi
        ids+=("$ctid")
    done < <(pct_rows)
    [ "${#ids[@]}" -gt 0 ] || return 0
    echo ""
    echo "Containers with $APP:"
    printf '%s\n' "${lines[@]}"
    for ctid in "${ids[@]}"; do
        update_help "$ctid"
    done
    while true; do
        read -r -p "What now? [1] cancel, [2] install a second $APP: " choice || choice=""
        case "${choice:-1}" in
            1) echo "Nothing changed."; exit 0 ;;
            2) echo "Installing a second $APP: the questions go on."; return 0 ;;
            *) echo "'$choice' is not 1 or 2: answer 1 or 2, Enter takes the default 1" ;;
        esac
    done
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
    parse_args "$@"
    # Before every check, download and pct call: an old --update command must not start an install.
    if [ -n "$UPDATE_CTID" ]; then
        update_help "$UPDATE_CTID"
        exit 1
    fi
    detect_arch
    if [ "$DRY_RUN" = 0 ]; then
        command -v pct >/dev/null || die "run this on a Proxmox VE host"
        command -v pvesm >/dev/null || die "run this on a Proxmox VE host: pvesm is missing"
        [ "$(id -u)" = 0 ] || die "run as root"
    fi
    if [ "$YES" = 0 ] && [ ! -t 0 ]; then
        die "no terminal: give --yes and set the required variables (see --help), or run with a terminal"
    fi
    if [ "$YES" = 1 ] || [ ! -t 0 ]; then INTERACTIVE=0; else INTERACTIVE=1; fi
    check_setup_values
    if [ "$INTERACTIVE" = 1 ] && [ "$DRY_RUN" = 0 ]; then
        offer_existing
    fi
    if [ -n "$TARBALL" ]; then
        check_tarball
    else
        get_release
    fi
    get_scripts
    check_browser_release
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
    echo "    Later, to update $APP: pct enter $CTID, then type: update"
    if [ "$BROWSER_SETUP" = 0 ]; then
        if [ "$var_net" = dhcp ]; then
            echo "    Container address: dhcp; find it with 'pct exec $CTID -- ip -4 -o addr show eth0'"
            echo "    Proxy target: nginx on $TATL_NGINX_IP must proxy to the container address, port $TATL_PORT"
        else
            echo "    Container address: ${var_net%%/*}:$TATL_PORT"
            echo "    Proxy target: nginx on $TATL_NGINX_IP must proxy to ${var_net%%/*}:$TATL_PORT"
        fi
        echo "    GitHub callback URL: https://$TATL_HOSTNAME/signin-github"
    fi
    echo "    Give the container a fixed address or a DHCP reservation: the proxy needs a stable address."
    if [ "$BROWSER_SETUP" = 1 ]; then finish_browser_setup; fi
}

start "$@"
