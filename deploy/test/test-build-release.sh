#!/usr/bin/env bash
# Tests deploy/build-release.sh. Needs the .NET SDK, no Docker.
set -euo pipefail
cd "$(dirname "$0")/../.."

version=0.0.0-test
case "$(uname -m)" in aarch64 | arm64) rid=linux-musl-arm64 ;; *) rid=linux-musl-x64 ;; esac
tgz="dist/tatl-$version-$rid.tar.gz"
fail() { echo "FAIL: $*" >&2; exit 1; }

out="$(bash deploy/build-release.sh 'a b' 2>&1)" && fail "a version with a space was accepted"
grep -q "has characters other than" <<< "$out" || fail "no version error: $out"
echo "ok: bad version refused"

out="$(ONEDRIVE_CLIENT_ID=not-a-guid bash deploy/build-release.sh "$version" "$rid" 2>&1)" && fail "a client id that is not a GUID was accepted"
grep -qx "error: ONEDRIVE_CLIENT_ID is not a GUID" <<< "$out" || fail "no client id error: $out"
echo "ok: wrong client id refused: $out"

client_id=01234567-89ab-cdef-0123-456789ABCDEF
tools="$(mktemp -d)"
trap 'rm -rf "$tools"' EXIT
ln -s "$(command -v dirname)" "$tools/dirname"
out="$(ONEDRIVE_CLIENT_ID=$client_id PATH="$tools" "$BASH" deploy/build-release.sh "$version" "$rid" 2>&1)" && fail "a client id without jq was accepted"
grep -qx "error: ONEDRIVE_CLIENT_ID is set, which needs jq" <<< "$out" || fail "no jq error: $out"
echo "ok: client id without jq refused: $out"

ONEDRIVE_CLIENT_ID='' bash deploy/build-release.sh "$version" "$rid"
[ -f "$tgz" ] || fail "tarball missing"
[ -f "$tgz.sha256" ] || fail "checksum missing"
(cd dist && sha256sum -c "$(basename "$tgz").sha256")
echo "ok: tarball and checksum"

files="$(tar -tzf "$tgz")"
grep -qx "$version" <<< "$(tar -xzOf "$tgz" VERSION)" || fail "VERSION is not $version"
for f in app/Tatl.Host.dll worker/Tatl.Worker.dll efbundle app/web/index.html app/web/sw.js; do
  grep -qx "$f" <<< "$files" || fail "tarball has no $f"
done
if grep -E '(^|/)(node_modules|e2e|scripts)(/|$)|\.test\.js$|appsettings\.Development\.json$|(^|/)\.env|(^|/)package(-lock)?\.json$' <<< "$files"; then
  fail "tarball has a test, development or secret file"
fi
tar -tvzf "$tgz" | awk '$2 != "root/root" { bad=1 } END { exit bad }' || fail "an entry is not owned by root"
echo "ok: tarball content"

source_settings=src/Tatl.Host/appsettings.json
cmp -s <(tar -xzOf "$tgz" app/appsettings.json) "$source_settings" || fail "the settings without a client id differ from the source"
echo "ok: without a client id the settings are those of the source"

ONEDRIVE_CLIENT_ID=$client_id bash deploy/build-release.sh "$version" "$rid"
settings="$(tar -xzOf "$tgz" app/appsettings.json)"
jq -e . <<< "$settings" >/dev/null || fail "the settings are not valid JSON: $settings"
[ "$(jq -r .OneDrive.ClientId <<< "$settings")" = "$client_id" ] || fail "the settings have no client id: $settings"
[ "$(jq -S 'del(.OneDrive)' <<< "$settings")" = "$(jq -S . "$source_settings")" ] || fail "the settings lost a value: $settings"
echo "ok: with a client id the settings are $(jq -c . <<< "$settings")"
echo "PASS"
