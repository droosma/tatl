#!/usr/bin/env bash
# Builds the release tarball. CI (release.yml) and deploy/test use this script.
# Usage: [ONEDRIVE_CLIENT_ID=<guid>] deploy/build-release.sh <version> [rid]   (rid default linux-musl-x64)
# Output: dist/tatl-<version>-<rid>.tar.gz and dist/tatl-<version>-<rid>.tar.gz.sha256
# Layout: VERSION, app/ (host, framework-dependent, web files in app/web), worker/, efbundle (migration bundle),
# deploy/ (a copy of deploy/proxmox, when that folder exists).
set -euo pipefail

version="${1:?usage: build-release.sh <version> [rid]}"
rid="${2:-linux-musl-x64}"
case "$version" in *[!A-Za-z0-9._+-]*) echo "error: version '$version' has characters other than A-Z a-z 0-9 . _ + -" >&2; exit 1 ;; esac
onedrive_client_id="${ONEDRIVE_CLIENT_ID:-}"
if [ -n "$onedrive_client_id" ]; then
  [[ "$onedrive_client_id" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || { echo "error: ONEDRIVE_CLIENT_ID is not a GUID" >&2; exit 1; }
  command -v jq >/dev/null || { echo "error: ONEDRIVE_CLIENT_ID is set, which needs jq" >&2; exit 1; }
fi

cd "$(dirname "$0")/.."
name="tatl-$version-$rid"
stage="dist/$name"
rm -rf "$stage" "dist/$name.tar.gz" "dist/$name.tar.gz.sha256"
mkdir -p "$stage"

dotnet publish src/Tatl.Host -c Release -r "$rid" --self-contained false -o "$stage/app" -p:DebugType=none
dotnet publish src/Tatl.Worker -c Release -r "$rid" --self-contained false -o "$stage/worker" -p:DebugType=none
# The development settings point Web:Dir at the source tree; a release has no use for them.
rm -f "$stage/app/appsettings.Development.json" "$stage/worker/appsettings.Development.json"
if [ -n "$onedrive_client_id" ]; then
  settings="$stage/app/appsettings.json"
  jq --arg id "$onedrive_client_id" '.OneDrive.ClientId = $id' "$settings" > "$settings.new"
  mv "$settings.new" "$settings"
fi

mkdir -p "$stage/app/web"
tar -C web --exclude=node_modules --exclude=e2e --exclude=scripts --exclude='*.test.js' --exclude=package.json --exclude=package-lock.json -cf - . \
  | tar -C "$stage/app/web" -xf -

dotnet tool restore
dotnet ef migrations bundle --project src/Tatl.Adapters --configuration Release --target-runtime "$rid" --output "$stage/efbundle" --force

entries=(VERSION app worker efbundle)
if [ -d deploy/proxmox ]; then
  mkdir -p "$stage/deploy"
  cp -R deploy/proxmox "$stage/deploy/"
  entries+=(deploy)
fi
printf '%s\n' "$version" > "$stage/VERSION"

tar -C "$stage" --owner=0 --group=0 --mode='u+rwX,go+rX,go-w' -czf "dist/$name.tar.gz" "${entries[@]}"
# Text-mode line ("<hash>  <name>"), so BusyBox sha256sum -c accepts it.
printf '%s  %s\n' "$(sha256sum < "dist/$name.tar.gz" | cut -d ' ' -f 1)" "$name.tar.gz" > "dist/$name.tar.gz.sha256"
rm -rf "$stage"
echo "dist/$name.tar.gz"
