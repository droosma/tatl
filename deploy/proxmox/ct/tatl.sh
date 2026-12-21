#!/usr/bin/env bash
# Tatl: Proxmox VE host script. Creates an unprivileged Alpine LXC and installs Tatl in it from a GitHub release.
# Run on the Proxmox host as root.
#
#   var_ctid=9201 tatl.sh [--tarball <file> | --version <tag>] [--dry-run]     create the container and install
#   tatl.sh --update <ctid> [--tarball <file> | --version <tag>] [--dry-run]   update the release in a container
#
# Without --tarball it downloads the newest release (or --version <tag>) from GitHub: the host needs curl and network
# access, and the release must be an x86_64 one. With --tarball it installs a local release tarball (an offline
# install) and needs no download. The host needs bash, coreutils, tar, pct, pveam and pvesh.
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
var_version="${var_version:-3.23}"
var_unprivileged="${var_unprivileged:-1}"
var_hostname="${var_hostname:-tatl}"
var_ctid="${var_ctid:-}"                          # required: each project has its own id range
var_storage="${var_storage:-local-lvm}"
var_template_storage="${var_template_storage:-local}"
var_bridge="${var_bridge:-vmbr0}"
var_net="${var_net:-dhcp}"                        # or a static address, for example 192.168.1.50/24
var_gateway="${var_gateway:-}"
var_backup="${var_backup:-ask}"                   # yes | no | ask
var_backup_storage="${var_backup_storage:-local}"
var_backup_schedule="${var_backup_schedule:-03:00}"
var_otel_endpoint="${var_otel_endpoint:-}"       # OTLP endpoint, for example http://192.168.1.60:4318. Empty: telemetry off

DRY_RUN=0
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

usage() {
    echo "usage: var_ctid=<id> tatl.sh [--tarball <file> | --version <tag>] [--dry-run]"
    echo "       tatl.sh --update <ctid> [--tarball <file> | --version <tag>] [--dry-run]"
    echo "Without --tarball it downloads the newest release (or --version <tag>) from GitHub with curl."
    echo "--skip-provenance installs without the build provenance check in the container."
    echo "Overrides: var_ctid (required) var_cpu var_ram var_swap var_disk var_version var_storage var_bridge var_net var_gateway var_backup var_otel_endpoint ..."
    exit "${1:-0}"
}

parse_args() {
    while [ $# -gt 0 ]; do
        case "$1" in
            --dry-run) DRY_RUN=1; shift ;;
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
    if [ -z "$UPDATE_CTID" ] && [ -z "$var_ctid" ]; then die "var_ctid is required: set the container id, for example var_ctid=9201"; fi
}

# The release is linux-musl-x64: stop at once on another architecture.
check_arch() {
    local arch
    arch="$(uname -m 2>/dev/null)" || die "cannot read the machine architecture (uname -m)"
    [ "$arch" = x86_64 ] || die "this release is x86_64: the machine is $arch"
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
    local version="${TAG#v}" name base suffix
    name="tatl-$version-linux-musl-x64"
    base="https://github.com/$TATL_REPO/releases/download/$TAG"
    TARBALL="$WORK/$name.tar.gz"
    msg "Downloading release $TAG"
    for suffix in "" ".sha256" ".sigstore.json"; do
        curl -fsSL --retry 3 --max-time 600 -o "$TARBALL$suffix" "$base/$name.tar.gz$suffix" \
            || die "download of $name.tar.gz$suffix failed: the release $TAG has no $name.tar.gz$suffix"
    done
    check_tarball
}

# The checksum is checked on the host before anything is created. The provenance bundle must sit next to the
# tarball, because the container checks it; --skip-provenance is the only way past it.
check_tarball() {
    [ -f "$TARBALL" ] || die "$TARBALL does not exist"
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

# prompt VAR "question" [default] [secret]: env value wins, then the answer, then the default.
prompt() {
    local var="$1" value="${!1:-}"
    if [ -z "$value" ] && [ -t 0 ]; then
        if [ -n "${4:-}" ]; then read -r -s -p "$2: " value; echo; else read -r -p "$2${3:+ [$3]}: " value; fi
    fi
    printf -v "$var" '%s' "${value:-${3:-}}"
}

# Asks for the config on the host and writes it to an answers file (0600) for tatl-install.sh.
ask_config() {
    local var
    msg "Configuration (environment variables with the same names skip the questions)"
    prompt TATL_HOSTNAME "Public host name (for example tatl.example.com)"
    prompt TATL_NGINX_IP "nginx IP address (the only source the firewall lets in)"
    prompt TATL_PORT "App port" 8080
    prompt TATL_ALLOWED_USERS "Allowed users, provider:userId comma-separated (empty: nobody can log in)"
    prompt TATL_GH_CLIENT_ID "GitHub client id (empty: no GitHub login)"
    if [ -n "$TATL_GH_CLIENT_ID" ]; then prompt TATL_GH_CLIENT_SECRET "GitHub client secret" "" secret; fi
    TATL_OTLP_ENDPOINT="${TATL_OTLP_ENDPOINT:-$var_otel_endpoint}"
    prompt TATL_OTLP_ENDPOINT "OTLP endpoint, for example http://192.168.1.60:4318 (empty = off)"
    if [ -n "$TATL_OTLP_ENDPOINT" ]; then prompt TATL_OTLP_HEADERS "OTLP headers, for example Authorization=Bearer ... (empty = none)" "" secret; fi
    if [ -z "$TATL_HOSTNAME" ] || [ -z "$TATL_NGINX_IP" ]; then die "TATL_HOSTNAME and TATL_NGINX_IP are required"; fi
    (
        umask 077
        for var in TATL_HOSTNAME TATL_NGINX_IP TATL_PORT TATL_ALLOWED_USERS TATL_GH_CLIENT_ID TATL_GH_CLIENT_SECRET TATL_OTLP_ENDPOINT TATL_OTLP_HEADERS TATL_CLAUDE_VERSION; do
            printf "%s=%q\n" "$var" "${!var:-}"
        done > "$WORK/answers"
    )
}

# The newest Alpine $var_version template: already on the storage, else downloaded with pveam.
select_template() {
    if [ "$DRY_RUN" = 1 ]; then
        pve pveam update
        pve pveam available --section system
        TEMPLATE="alpine-$var_version-default_<date>_amd64.tar.xz"
        pve pveam download "$var_template_storage" "$TEMPLATE"
        return
    fi
    TEMPLATE="$(pveam list "$var_template_storage" | grep -oE "alpine-$var_version-default_[^ ]+" | sort -V | tail -n 1 || true)"
    if [ -z "$TEMPLATE" ]; then
        pveam update >/dev/null
        TEMPLATE="$(pveam available --section system | awk '{print $2}' | grep -E "^alpine-$var_version-" | sort -V | tail -n 1 || true)"
        if [ -z "$TEMPLATE" ]; then
            TEMPLATE="$(pveam available --section system | awk '{print $2}' | grep -E '^alpine-' | sort -V | tail -n 1 || true)"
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
        --ostype alpine --onboot 1 --timezone host --tags "$var_tags"
    pve pct start "$CTID"
    msg "Waiting for the network"
    for i in $(seq 1 30); do
        if pve pct exec "$CTID" -- sh -c 'nslookup dl-cdn.alpinelinux.org >/dev/null 2>&1'; then break; fi
        [ "$i" = 30 ] && die "LXC $CTID has no network"
        sleep 2
    done
}

# Pushes the tarball, its .sha256 and, when the release has one, its .sigstore.json (since v0.2.3) into a folder in the container.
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
    local dir=/root/tatl-setup
    pve pct exec "$CTID" -- mkdir -p -m 0700 "$dir"
    pve pct push "$CTID" "$WORK/tatl.sh" "$dir/tatl.sh" --perms 0700
    pve pct push "$CTID" "$WORK/tatl-install.sh" "$dir/tatl-install.sh" --perms 0700
    pve pct push "$CTID" "$WORK/answers" "$dir/answers" --perms 0600
    push_tarball "$dir"
    # shellcheck disable=SC2016 # $1, $2, $3 and $? expand in the container's sh
    if ! pve pct exec "$CTID" -- sh -c 'dir="$1"; tgz="$2"; skip="$3"; apk add -q --no-cache bash && if [ "$skip" = 1 ]; then bash "$dir/tatl-install.sh" --answers "$dir/answers" --from "$dir/$tgz" --skip-provenance; else bash "$dir/tatl-install.sh" --answers "$dir/answers" --from "$dir/$tgz"; fi; rc=$?; rm -rf "$dir"; exit $rc' \
        sh "$dir" "$(basename "$TARBALL")" "$SKIP_PROVENANCE"; then
        die "the install in LXC $CTID failed (see above). Look inside with 'pct enter $CTID', or remove it with 'pct stop $CTID && pct destroy $CTID'"
    fi
    pve pct exec "$CTID" -- /usr/local/bin/tatl-status
}

update_container() {
    local dir=/root/tatl-update
    pve pct exec "$CTID" -- mkdir -p -m 0700 "$dir"
    push_tarball "$dir"
    # shellcheck disable=SC2016 # $1, $2, $3 and $? expand in the container's sh
    pve pct exec "$CTID" -- sh -c 'dir="$1"; tgz="$2"; skip="$3"; if [ "$skip" = 1 ]; then /usr/local/bin/tatl-update --from "$dir/$tgz" --skip-provenance; else /usr/local/bin/tatl-update --from "$dir/$tgz"; fi; rc=$?; rm -rf "$dir"; exit $rc' sh "$dir" "$(basename "$TARBALL")" "$SKIP_PROVENANCE"
}

# A downloaded release: push the tatl.sh of the new release and run its release command, so that a container with
# an older tatl-update also gets the provenance check.
update_from_download() {
    local dir=/root/tatl-update
    pve pct exec "$CTID" -- mkdir -p -m 0700 "$dir"
    push_tarball "$dir"
    pve pct push "$CTID" "$WORK/tatl.sh" "$dir/tatl.sh" --perms 0700
    # shellcheck disable=SC2016 # $1, $2, $3 and $? expand in the container's sh
    pve pct exec "$CTID" -- sh -c 'dir="$1"; tgz="$2"; skip="$3"; if [ "$skip" = 1 ]; then bash "$dir/tatl.sh" release "$dir/$tgz" --skip-provenance; else bash "$dir/tatl.sh" release "$dir/$tgz"; fi; rc=$?; rm -rf "$dir"; exit $rc' sh "$dir" "$(basename "$TARBALL")" "$SKIP_PROVENANCE"
}

# A Proxmox backup job for the container. The backups hold secrets: keep them on trusted storage.
backup_job() {
    local answer="$var_backup"
    if [ "$answer" = ask ]; then
        answer=no
        if [ -t 0 ]; then read -r -p "Create a daily vzdump backup job ($var_backup_schedule, storage $var_backup_storage)? [y/N]: " answer; fi
    fi
    case "$answer" in
        y | Y | yes)
            pve pvesh create /cluster/backup --vmid "$CTID" --schedule "$var_backup_schedule" --storage "$var_backup_storage" \
                --mode snapshot --compress zstd --prune-backups "keep-daily=7,keep-weekly=4" --enabled 1 --comment "$APP LXC $CTID" ;;
        *) echo "No backup job. Create one later in Datacenter > Backup." ;;
    esac
}

start() {
    parse_args "$@"
    check_arch
    [ "$DRY_RUN" = 1 ] || { command -v pct >/dev/null || die "run this on a Proxmox VE host"; [ "$(id -u)" = 0 ] || die "run as root"; }
    if [ -n "$TARBALL" ]; then
        check_tarball
    else
        get_release
    fi
    if [ -n "$UPDATE_CTID" ]; then
        CTID="$UPDATE_CTID"
        msg "Updating $APP in LXC $CTID"
        if [ -n "$TAG" ]; then
            get_scripts
            update_from_download
        else
            update_container
        fi
        return
    fi
    CTID="$var_ctid"
    case "$CTID" in '' | *[!0-9]*) die "var_ctid must be a number" ;; esac
    if [ "$DRY_RUN" = 0 ] && grep -qx "$CTID" <<< "$(pct list | awk 'NR>1 {print $1}')"; then die "var_ctid $CTID is in use"; fi
    get_scripts
    ask_config
    select_template
    build_container
    msg "Installing $APP in LXC $CTID"
    install_in_container
    backup_job
    msg "$APP is installed in LXC $CTID. Shell: pct enter $CTID. Status: pct exec $CTID -- /usr/local/bin/tatl-status"
    echo "    Point nginx at the container address, port ${TATL_PORT}. See deploy/proxmox/README.md."
}

start "$@"
